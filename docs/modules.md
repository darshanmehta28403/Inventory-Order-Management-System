# Module design notes

For each module: **purpose → architecture → design decisions → alternatives considered**. Written in the order the modules were built.

---

## Module 1 — Foundation (config, errors, logging, middleware)

**Purpose.** Cross-cutting concerns that every later module relies on, so features never re-invent error handling or validation.

**Architecture.**
- `config/env.js` validates `process.env` with zod **once at startup** and exports a frozen object. Bad config means the process exits immediately with a list of problems.
- `lib/errors.js`: an `AppError` hierarchy (`status`, stable `code`, `details`). Services throw domain errors (`InsufficientStockError`); they never touch `res`.
- `middleware/errorHandler.js` is the **only** place that writes error responses. It also translates library errors (Mongoose validation, CastError, E11000 duplicate key, malformed JSON) into the same shape.
- `middleware/validate.js` parses `params/query/body` with zod into `req.valid`. Controllers read only validated data.
- `requestId` + pino-http give every log line a correlation id that's also returned to the client.

**Decisions.**
- *zod* for both env and request validation: one library, schemas double as documentation, coercion for query strings.
- Error **codes** (`INSUFFICIENT_STOCK`), not just messages, so the frontend can branch reliably.
- Express 4 + a 3-line `asyncHandler` instead of Express 5: the most widely deployed version, and the wrapper makes the async-error path explicit.

**Alternatives.** Joi / express-validator (equivalent; zod has better inference and composition). NestJS (brings structure, but it's a framework decision the team must buy into; plain Express shows the architecture explicitly). Winston (pino is faster and JSON-first).

---

## Module 2 — Auth & RBAC

**Purpose.** Know who is calling and what they're allowed to do.

**Architecture.** Short-lived **JWT access token** (15 min, HS256, issuer/audience pinned) sent as `Authorization: Bearer`. Long-lived **opaque refresh token** in an httpOnly cookie, stored **hashed**, **rotated on every use**, grouped in a `family`. `authorize(...roles)` middleware for coarse RBAC. Fine-grained rules live in services (e.g. STAFF may cancel a PENDING order but not a CONFIRMED one).

**Decisions & trade-offs.**
- Stateless access token: no DB hit per request. Cost: disabling a user takes effect within ≤ 15 min (refresh is refused immediately).
- Refresh **reuse detection**: presenting an already-rotated token revokes the whole family (OAuth 2.0 Security BCP). Concurrent refreshes are handled with an atomic `findOneAndUpdate({revokedAt:null})`, and the client deduplicates refreshes ("single flight").
- No public sign-up: it's a back-office tool; ADMIN creates users.
- bcryptjs (pure JS) instead of native bcrypt: no node-gyp build problems on Windows/Alpine. It's slower, so cost factor 12 in prod and 4 in tests.

**Alternatives.** Server-side sessions in Redis (simple revocation, but every request needs Redis). Auth0/Cognito (right answer for many companies; hides the concepts this project should demonstrate). Storing the JWT in localStorage (readable by any XSS payload, so rejected).

---

## Module 3 — Catalog (products, warehouses)

**Purpose.** Master data: what we sell and where we store it.

**Architecture.** CRUD service + cache-aside in Redis with **namespace versioning** (`cache:products:v7:<query>`). A write increments the version, so every cached page/filter combination is invalidated in O(1) without `KEYS`/`SCAN`.

**Decisions.** Prices are integers in paise. Products are **soft-deleted** (`isActive:false`) because historical orders reference them. SKU is unique and upper-cased. Search is an escaped case-insensitive regex (fine for thousands of SKUs; documented upgrade path to Atlas Search).

**Alternatives.** Cache invalidation by deleting known keys (misses filtered combinations); short TTL only (stale after edits); no cache (perfectly fine at small scale. It's included because catalog reads dominate traffic, and to show correct invalidation).

---

## Module 4 — Inventory

**Purpose.** Know exactly how many units exist, how many are promised, and how they got there.

**Architecture.** One document per (product, warehouse) holding `onHand` and `reserved`; `available = onHand − reserved`. Every change is a **conditional atomic update** whose filter encodes the invariant (`available >= qty`, `reserved >= qty`, `onHand + delta >= reserved`). An append-only **StockMovement** ledger row is written in the same transaction. Order-related functions take the caller's `session`, so they compose into the order transaction.

**Decisions.**
- **Reservation model** (reserve at order, deduct at ship) instead of deducting at order time: shows sellable stock correctly while goods are still physically on the shelf, and cancellation is a clean release ([ADR-003](adr/0003-inventory-reservation-model.md)).
- No read-check-write in JS: the database evaluates the condition and the write under one document lock.
- Lines are processed in **sorted product order** so concurrent orders hit documents in the same sequence, which reduces conflict retries.

**Alternatives.** Optimistic locking with a `version` field (works, but needs a retry loop in app code for every hot SKU); pessimistic locks (MongoDB has none at application level); a Redis counter (`DECR`) as the source of truth (fast, but not transactional with the order in MongoDB, so they can drift).

---

## Module 5 — Orders (core)

**Purpose.** Turn a cart into a reserved, priced, trackable order, and move it safely through its lifecycle.

**Architecture.** `domain/` holds the **pure** state machine and pricing. `order.service.js` orchestrates: idempotency → transaction(validate, price, reserve, insert, store response) → post-commit jobs. Transitions use one endpoint per action (`/pay`, `/ship` …), a transaction, and a compare-and-set on status.

**Decisions.** Server-side pricing only; line items embedded and snapshotted; integer money with tax rounded once on the subtotal; `NOOP` for repeated actions; reusable idempotency module. Full flow and failure table: [order-flow.md](order-flow.md).

**Alternatives.** `PATCH /orders/:id {status}` (generic, but every rule becomes an `if` in one handler, and permissions get muddy); event sourcing (powerful audit trail; heavy for this scope. The stock ledger + `statusHistory` give the needed audit); a saga across services (only needed if inventory and orders were separate services).

---

## Module 6 — Background jobs

**Purpose.** Work that must happen later (payment timeout) or doesn't need to block the request (alerts).

**Architecture.** BullMQ on the existing Redis. API = producer (`jobs/queues.js`, best-effort, time-boxed to 2 s); separate `worker.js` = consumers. Delayed `expire-<orderId>` jobs (job id de-duplicates), a repeatable **sweeper** every minute, and `low-stock-alert` jobs. Processors are idempotent because delivery is at-least-once. Graceful shutdown waits for active jobs.

**Decisions.** Separate process (isolation + independent scaling). Sweeper as a safety net instead of a transactional outbox (simpler, and good enough because expiry is *derived from DB state*). Business errors in jobs are "skipped", not retried; only infrastructure errors retry with exponential backoff.

**Alternatives.** `setTimeout` in the API (lost on restart, duplicated per instance); node-cron only (polling every order every minute; fine at small scale, which is why it's kept as the *backup*); Agenda (Mongo-backed queue, a valid choice); RabbitMQ/Kafka (new infrastructure for two job types).

---

## Module 7 — Reports

**Purpose.** Answer business questions: revenue per day, best sellers, stock value, dashboard KPIs.

**Architecture.** MongoDB **aggregation pipelines**. `$match` comes first so it uses indexes; then `$unwind` line items, `$group`, `$lookup` for joins, and `$facet` to compute several dashboard widgets in one round trip. Day buckets use `$dateToString` with the business timezone (Asia/Kolkata), so "today" means an Indian calendar day, not UTC. Results are cached 60 s and invalidated on order/stock changes.

**Alternatives.** Computing in Node (ships every order over the network); pre-aggregated daily summary collection updated by jobs (the right move at millions of orders per day. The pipeline output shape is already that summary); a separate OLAP store (overkill).

---

## Module 8 — Frontend

**Purpose.** A usable back-office UI that exercises every backend capability.

**Architecture.** React + Vite, React Router (HashRouter for static hosting), plain CSS. An `api` facade with one function per endpoint and two transports: `httpClient` (real API; in-memory access token, single-flight refresh on 401) and `mockApi` (demo mode). The new-order form keeps one **idempotency key per logical attempt**: it's regenerated when the cart changes and reused on resubmit.

**Alternatives.** Redux/RTK Query or TanStack Query (great for big apps; a 30-line `useAsync` hook covers 8 screens); Next.js (SSR not needed for an authenticated back-office tool, and GitHub Pages can't run it); a component library (faster, but heavier; plain CSS keeps the bundle small).

---

## Module 9 — Testing & CI

See [ADR-010](adr/0010-testing-strategy.md). Unit tests for pure logic; integration tests against a **real** in-memory MongoDB replica set (transactions can't be faithfully mocked); GitHub Actions runs both, builds the client, and deploys Pages.
