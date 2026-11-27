# ADR-002: MongoDB multi-document transactions (replica set required)

**Status:** Accepted · **Date:** 2026-11-21

## Context
Placing an order writes to `inventory` (one doc per line), `stockmovements`, `orders` and `idempotencykeys`. A crash or a business error halfway through must not leave reserved stock without an order, or an order without reserved stock.

## Decision
Wrap each use case in `runInTransaction()` (`session.withTransaction`, `readConcern: snapshot`, `writeConcern: majority`). MongoDB only supports transactions on a **replica set** (or sharded cluster), so docker-compose runs a single-node replica set and tests use `MongoMemoryReplSet`.

Rules for code inside the callback:
1. Every operation passes `session`.
2. Operations run **sequentially** (parallel ops in one transaction aren't supported).
3. **No external side effects.** The callback is retried on `TransientTransactionError` (write conflicts, elections), so queue pushes and emails happen after commit.

## Alternatives
- **Single-document atomicity only** (embed inventory inside order or vice versa): impossible here; one order touches many inventory documents that other orders also touch.
- **Two-phase commit / saga by hand:** what you'd do across services, needless here.
- **PostgreSQL:** a perfectly good fit for this domain (it's relational and transactional). MongoDB was a requirement; with transactions and schema validation it handles the domain correctly. In an interview: "I'd be equally happy with Postgres; the concurrency techniques map 1:1 (`UPDATE … WHERE available >= qty`)."

## Consequences
+ All-or-nothing orders, consistent ledger, retry on transient errors for free.
− Transactions cost more than single writes. Hot SKUs generate write conflicts, which are retried automatically, but very hot items would call for sharding or a different allocation strategy (e.g. batching).
− Transactions have a 60 s default lifetime, so keep them short (no network calls inside).
