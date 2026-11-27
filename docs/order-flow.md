# Order flows: complete execution paths and failure scenarios

This is the most complex business logic in the system. Each flow lists **every step** and **what happens when each step fails**.

---

## 1. Place order — `POST /api/v1/orders`

```mermaid
sequenceDiagram
  autonumber
  participant C as Client
  participant API as Express API
  participant IK as idempotencykeys (Mongo)
  participant TX as Mongo transaction
  participant Q as Redis / BullMQ

  C->>API: POST /orders + Idempotency-Key + JWT
  API->>API: authenticate, validate body (zod)
  API->>IK: insert {key, user, hash, IN_PROGRESS} (unique index)
  alt duplicate key
    IK-->>API: E11000
    API->>IK: read existing
    alt different body hash
      API-->>C: 422 IDEMPOTENCY_KEY_REUSED
    else COMPLETED
      API-->>C: 201 stored response (Idempotent-Replayed: true)
    else IN_PROGRESS (fresh)
      API-->>C: 409 IDEMPOTENCY_IN_PROGRESS
    end
  end
  API->>TX: startTransaction (snapshot, w:majority)
  TX->>TX: load warehouse + products (active?)
  TX->>TX: price lines from DB, computeTotals()
  loop each line, sorted by productId
    TX->>TX: updateOne({available >= qty}) $inc reserved
    alt matched 0
      TX-->>API: throw INSUFFICIENT_STOCK → abort
    end
  end
  TX->>TX: insert stock movements (RESERVATION)
  TX->>TX: insert order (PENDING, expiresAt = now+15m)
  TX->>IK: set COMPLETED + response (same tx, lock token checked)
  TX-->>API: commit
  API->>Q: add delayed job expire-<orderId> (15 min)
  API->>Q: add low-stock alert jobs
  API-->>C: 201 order
```

### Failure table

| # | Failure | What the system does | Resulting state |
|---|---|---|---|
| F1 | Invalid body / missing key | 400 before touching the DB | nothing |
| F2 | Same key, different body | 422, client bug | nothing new |
| F3 | Same key while first request still running (double click) | 409 `IDEMPOTENCY_IN_PROGRESS`; client retries and gets the stored result | exactly one order |
| F4 | Product inactive / unknown | 422 `PRODUCT_UNAVAILABLE`, transaction aborted, **key deleted** | nothing; identical retry allowed |
| F5 | Line *k* out of stock | 409 `INSUFFICIENT_STOCK` with sku + available; abort **rolls back lines 1..k-1** | nothing reserved |
| F6 | Two orders race for the last unit | Both conditional updates target the same inventory document. One commits; the other gets a **WriteConflict** (TransientTransactionError), `withTransaction` **retries the whole callback**, the condition is re-evaluated, and it fails with F5 | never oversold |
| F7 | Mongo primary steps down mid-transaction | transient error → automatic retry; `UnknownTransactionCommitResult` → commit retried | exactly once |
| F8 | API process crashes **before commit** | transaction never commits (server aborts it); key stays `IN_PROGRESS` | after 60 s lock timeout an identical retry **takes over** the key and runs again |
| F9 | API crashes **after commit, before responding** | order + COMPLETED key are both durable | client retry → **replayed 201**, no duplicate |
| F10 | Takeover race: slow original request finally reaches commit after another request took over its key | `complete()` checks the lock token (`lockedAt`); it no longer matches, so it throws and the original transaction **aborts** | still exactly one order |
| F11 | Redis down when enqueuing expiry job | logged, request still succeeds (the order **is** placed) | the **sweeper** (every minute) expires the order on time |
| F12 | Redis down for cache invalidation | logged | stale report for ≤ 60 s (TTL) |
| F13 | Unexpected bug (500) | transaction aborted, key deleted, generic error + requestId | nothing |

**Why side effects come after commit:** `withTransaction` may run the callback **several times** (F6/F7). Enqueuing inside it could schedule jobs for an order that was then rolled back. So the callback only touches the database.

---

## 2. State transitions — `POST /orders/:id/{pay|ship|deliver|cancel}`

```mermaid
stateDiagram-v2
  [*] --> PENDING: create (reserve stock)
  PENDING --> CONFIRMED: pay
  PENDING --> CANCELLED: cancel / expire (release stock)
  CONFIRMED --> SHIPPED: ship (onHand -= qty, reserved -= qty)
  CONFIRMED --> CANCELLED: cancel [MANAGER+] (release stock)
  SHIPPED --> DELIVERED: deliver
  DELIVERED --> [*]
  CANCELLED --> [*]
```

Execution (inside one transaction):

1. Read the order (session).
2. `planTransition(status, action)` (pure function) → `TRANSITION | NOOP | INVALID`.
   - `NOOP`: the order is already where this action leads (e.g. "pay" retried after a timeout). Return 200 with no change. **This makes every action idempotent.**
   - `INVALID` → 409 `INVALID_STATE_TRANSITION`.
3. Business rules: payment window not expired; STAFF can't cancel a paid order; "expire" only when actually due.
4. Inventory effect in the same transaction: `RELEASE` or `SHIP` (conditional updates, plus ledger rows).
5. **Compare-and-set** update: `findOneAndUpdate({_id, status: <status read in step 1>}, …)`.
6. Commit. After commit: remove the pending expiry job (best-effort), invalidate report cache.

### Race: customer pays at 14:59:59, expiry fires at 15:00:00

| Order of events | Outcome |
|---|---|
| pay commits first | expire transaction gets WriteConflict → retry → reads CONFIRMED → `expire` from CONFIRMED is INVALID → job logs "skipped". Stock stays reserved for the paid order. ✅ |
| expire commits first | pay transaction retries → reads CANCELLED → `pay` is INVALID → 409. Stock released exactly once. ✅ |
| pay arrives after deadline, but sweeper hasn't run yet | pay checks `expiresAt <= now` → 409 `ORDER_EXPIRED`. Expired orders can't be revived. ✅ |

### Race: two "cancel" clicks
The first commits the release. The second retries after the write conflict, sees CANCELLED → `NOOP` → 200. **One** RELEASE movement (covered by an integration test).

---

## 3. Payment expiry (background)

```mermaid
sequenceDiagram
  participant API
  participant Redis as Redis (BullMQ)
  participant W as Worker
  participant DB as MongoDB

  API->>Redis: add expire-<id>, delay 15m, jobId de-duplicates
  Note over Redis: job sleeps in a sorted set (durable with AOF)
  Redis->>W: deliver job at T+15m
  W->>DB: transitionOrder(expire) in a transaction
  alt still PENDING & due
    DB-->>W: CANCELLED, stock released
  else already paid / cancelled
    DB-->>W: NOOP / INVALID → job completes as "skipped" (no retry)
  end
  Note over W: infrastructure error → retry, exponential backoff (5 attempts)

  loop every 60 s (job scheduler)
    W->>DB: find PENDING with expiresAt <= now (partial index)
    W->>DB: expire each (same idempotent code path)
  end
```

| Failure | Handling |
|---|---|
| Job never enqueued (Redis was down) | sweeper picks the order up within a minute |
| Worker crashes mid-job | BullMQ marks the job **stalled** and redelivers it. The processor is idempotent, so a second run is a NOOP |
| Job runs twice concurrently | both run in transactions; the second gets a conflict → retry → NOOP. Stock released once |
| Redis data lost (no persistence) | sweeper still finds every overdue order from MongoDB, the source of truth |
| Worker down for an hour | orders stay PENDING past their deadline, but **payment is refused** after `expiresAt` (checked in the API), and they are released as soon as the worker is back |

---

## 4. Low-stock alerts

Detected **inside** the reservation transaction (we already have the new `available` value). Enqueued **after** commit. The worker upserts into `alerts` with a **partial unique index** (`resolved: false`), so a burst of 100 orders creates **one** open alert, not 100. Receiving stock above the reorder level resolves it, in the same transaction as the receipt.
