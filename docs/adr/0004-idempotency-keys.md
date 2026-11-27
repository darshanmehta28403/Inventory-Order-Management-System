# ADR-004: Idempotency-Key for order creation, stored in MongoDB

**Status:** Accepted · **Date:** 2026-11-21

## Context
Networks fail after the server has done the work. A client that retries `POST /orders` (or a user who double-clicks) must not create two orders and reserve stock twice.

## Decision
Clients send an `Idempotency-Key` (UUID) per logical order. The server:
1. **Inserts** `{user, scope, key, requestHash, IN_PROGRESS, lockedAt}`. The **unique index is the lock**.
2. On duplicate: different hash → `422`; `COMPLETED` → replay the stored response; fresh `IN_PROGRESS` → `409` (retry later); stale (> 60 s) → take over the lock.
3. Inside the order **transaction**, marks the key `COMPLETED` with the response. The update requires the original `lockedAt` token; a request that lost its lock aborts.
4. On any failure the transaction rolled back, so the key is **deleted** and an identical retry may run.

Keys are scoped per user + endpoint and expire after 24 h (TTL index).

## Why MongoDB and not Redis
The record must be **atomic with the order**. With Redis, a crash between "order committed" and "key saved in Redis" (or the reverse) causes either a duplicate order or a lost response. In MongoDB both commit or neither does.

## Alternatives
- **Unique constraint on a business field** (e.g. client order reference): works, but it's less general and can't replay the original response.
- **Store failed (4xx) results too** (Stripe does this): deterministic replays, but a retry after restocking would still fail. We chose "only successes are remembered" because a failed attempt has no side effects.
- **Idempotency middleware for every POST:** possible with this module; applied only where duplicates are harmful. State transitions are already idempotent through `NOOP` (ADR-006).

## Consequences
+ Safe client retries, safe double-clicks, exactly-once order creation even across crashes.
− One extra write per order; clients must generate keys (the UI does: one per cart version).
