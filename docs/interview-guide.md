# Interview guide: defending the engineering decisions

Read the code paths named here before the interview. For each decision, know **what**, **why**, **what else you considered**, and **the trade-off**. The answers are short on purpose: say them in your own words.

---

## The 60-second pitch

> "It's an inventory and order platform for a multi-warehouse business. The interesting part is correctness under concurrency. Placing an order reserves stock across several items **inside a MongoDB transaction**. Each reservation is a **conditional atomic update**, so two people can't buy the last unit. Order creation is **idempotent** through an Idempotency-Key whose result commits **in the same transaction** as the order. Unpaid orders are cancelled by **BullMQ delayed jobs**, with a **sweeper** as a safety net, and every processor is idempotent because delivery is at-least-once. Reports are **aggregation pipelines**. Redis is only used for cache, rate limiting and queues, and it **fails open**. It's a modular monolith, and the integration tests run against a real MongoDB replica set."

---

## The 12 decisions to know cold

### 1. How do you prevent overselling?
- The check and the write are **one atomic operation**: `updateOne({ product, warehouse, $expr: { $gte: [ onHand − reserved, qty ] } }, { $inc: { reserved: qty } })`. If `matchedCount` is 0, there isn't enough stock.
- Never "read, check in JS, write": two requests can both read `available = 1`.
- Inside a transaction, a concurrent write to the same document raises a **WriteConflict**. `withTransaction` retries, the condition is re-evaluated on fresh data, and it fails cleanly.
- **Proof:** integration test with 12 concurrent orders for 5 units → exactly 5 succeed, `reserved === 5`.
- *Code:* `inventory.service.js → reserveItems`

### 2. Why a transaction, if each update is already atomic?
Each single update is atomic; an **order** isn't one update. It's N inventory updates + N ledger rows + 1 order + 1 idempotency record. If line 3 fails, lines 1–2 must be undone. The transaction gives **all-or-nothing** across documents and collections. *Test:* "one short line rolls back the other reservations".

### 3. Why does MongoDB need a replica set?
Multi-document transactions need the oplog and majority commit, which exist only on replica sets and sharded clusters. Docker runs a single-node replica set; tests use `MongoMemoryReplSet`; Atlas is a replica set by default.

### 4. What can't you do inside the transaction callback, and why?
`withTransaction` may **run the callback more than once** (transient errors, write conflicts, elections). So: no queue pushes, emails or HTTP calls inside. Those happen after commit. Also, pass `session` to every operation, and run operations sequentially, not in `Promise.all`.

### 5. How does idempotency work? Why store it in MongoDB, not Redis?
- The client sends a UUID per logical order. The server inserts `{key, hash, IN_PROGRESS}`, and the **unique index acts as a lock**.
- Duplicate: different body → 422; completed → **replay** the stored response; in progress → 409.
- The record flips to `COMPLETED` **inside the order transaction**, so the order and "this key is done" commit together. With Redis there's a crash window between the two, giving duplicates or lost responses.
- Crash recovery: a stale lock (> 60 s) can be taken over, and a **lock token** (`lockedAt`) prevents the original slow request from also committing.
- On failure the key is deleted, because nothing was committed and a retry is safe.
- *Code:* `idempotency.service.js` · *Test:* 5 concurrent identical requests → 1 order.

### 6. How are unpaid orders cancelled? What if Redis loses the job?
Delayed BullMQ job at T+15m (job id `expire-<orderId>` de-duplicates). A **sweeper** every minute finds overdue PENDING orders via a partial index. The processor is idempotent: an already-paid order is a NOOP or INVALID → "skipped", no retry. Independently of the worker, the API **refuses payment after `expiresAt`**. *Alternative:* a transactional outbox. It's needed for events that can't be re-derived from DB state (like "send email"); expiry *can* be derived, so the sweeper is enough.

### 7. What happens when "pay" and "expire" race?
Both run in transactions on the same order document. One commits first; the other hits a write conflict, retries, re-reads the status, and becomes NOOP or INVALID. There's also a **compare-and-set** (`{_id, status: <old>}`) as a second guard. Stock is released at most once (test: concurrent cancels → one RELEASE movement).

### 8. Why a reservation model (onHand + reserved)?
Goods are on the shelf until shipped. Shipping decrements both counters, and cancelling releases `reserved`. `available = onHand − reserved` is what you can sell. Deducting at order time would break physical stock counts and complicate cancellations.

### 9. Why integers for money?
Floating point can't represent 0.1 exactly. Everything is in paise, tax is in basis points and rounded once on the subtotal. Prices are **read from the DB** and **snapshotted** into the order; the client never sends prices.

### 10. Auth design?
15-minute JWT access token, kept in memory (not localStorage, because of XSS). Refresh token is opaque, in an **httpOnly** cookie, **hashed** in the DB, **rotated** on every use, with **reuse detection**: replaying an old token revokes the whole family. CSRF on cookie endpoints is prevented by SameSite plus a required custom header (which forces a CORS preflight). Login is rate-limited, with the same error and timing for unknown email vs. wrong password. *Trade-off:* a stateless access token means disabling a user takes ≤ 15 min.

### 11. What is Redis used for, and what if it goes down?
Cache (namespace versioning: invalidation is one `INCR`, no `KEYS`), rate-limit counters, and BullMQ. It's never the source of truth. KV calls **fail open** with a fail-fast connection; enqueue failures are covered by the sweeper. So a Redis outage makes the API slower and unthrottled, but never wrong.

### 12. Why a modular monolith?
The core use case needs an ACID transaction across inventory and orders. Microservices would turn that into a saga with compensations: big cost, no benefit for one team. Modules have clean boundaries (routes → service → model, pure `domain/`), so they can be split later. The worker is already a separate process for isolation and independent scaling.

---

## Likely follow-up questions

**"How would this scale to 100× traffic?"**
API is stateless, so add instances behind a load balancer. Reads: cache, plus secondary reads for reports. Writes: hot SKUs are the bottleneck (write conflicts). Options: split stock into multiple "buckets" per SKU, reserve via a queue per SKU, or shard by warehouse. Reports: switch from live aggregation to pre-aggregated daily summaries built by jobs. Indexes: already match every query (see architecture.md).

**"Why MongoDB and not Postgres?"**
Honest answer: Postgres fits this domain very well. The techniques are identical (`UPDATE … SET reserved = reserved + $1 WHERE onHand - reserved >= $1`, transactions, unique constraints). MongoDB works well here because order lines embed naturally, it has transactions, and aggregation covers reporting. The important thing is knowing *why* each guarantee holds, not the brand.

**"Why not optimistic locking with a version field?"**
That works too, but you retry in app code on every conflict. The conditional update puts the invariant *in the filter*, so the database enforces it and the transaction driver does the retrying.

**"What's at-least-once delivery and how do you handle it?"**
A job may run more than once (a worker crashes after doing the work but before acking, or stalled-job recovery). Every processor is idempotent: it re-reads state and does nothing if the work is done.

**"How do you test concurrency?"**
`Promise.all` of real HTTP requests against a real replica set, then assertions on the final DB state (counts, ledger rows) rather than only on responses.

**"Why node:test and not Jest?"**
Built into Node, native ESM, zero config. One less dependency.

**"Why no repository layer?"**
Mongoose models already map data. A repository would just forward calls. I'd add one if the persistence technology needed to be swappable or the queries got complex enough to deserve a name.

**"How do you deploy it?"**
Frontend: GitHub Actions builds Vite and publishes to Pages (demo mode, because Pages is static). Backend: Docker image, API and worker as separate services, Atlas + Upstash. See `deployment.md`.

**"What would you do next?"**
Payment-gateway webhooks (idempotent by event id), a transactional outbox for emails, OpenTelemetry tracing, k6 load tests on a hot SKU, partial shipments/returns in the state machine, and Playwright E2E tests.

**"What was hardest?"**
Pick one you can tell honestly. Good candidates: making order creation exactly-once across crashes (idempotency record inside the transaction plus the lock token), or keeping side effects out of a retried transaction callback.

---

## Demo script (5 minutes)

1. Log in as **staff** and place an order: show the reserved count in Inventory and the countdown on the order.
2. Click **Place order** twice fast, or replay the curl with the same key: one order, `Idempotent-Replayed: true`.
3. Order more than available: a clean `INSUFFICIENT_STOCK` message, and nothing reserved.
4. Pay → ship: open the **Ledger** for the SKU and show RESERVATION → SHIPMENT.
5. As staff, try to cancel a paid order → 403. As manager → allowed, stock released.
6. Dashboard as manager: revenue by day and top products (aggregation pipelines).
7. Show `npm run test:integration`: the concurrency test.
