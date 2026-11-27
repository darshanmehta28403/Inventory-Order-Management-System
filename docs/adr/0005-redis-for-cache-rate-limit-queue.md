# ADR-005: Redis for cache, rate limiting and job queues; fail open

**Status:** Accepted · **Date:** 2026-11-21

## Context
Several API instances need shared, fast, ephemeral state. Redis must not become a second source of truth.

## Decision
Redis is used for three things only:
1. **Cache-aside** for catalog and reports, with **namespace versioning** for O(1) invalidation (`INCR cache:ns:products`).
2. **Rate limiting:** fixed-window counter (`MULTI INCR + EXPIRE NX`), shared by all instances.
3. **BullMQ** queues for delayed and retried jobs.

Two connections with different policies: the KV client **fails fast** (no offline queue, 1 retry) so it never stalls a request; BullMQ workers use `maxRetriesPerRequest: null` as BullMQ requires. Cache and rate-limit errors are **swallowed (fail open)**, and enqueue failures are logged and compensated by the sweeper.

Stock levels and idempotency records are **never** stored in Redis.

## Alternatives
- **In-process memory cache:** diverges between instances, so writes on instance A leave B stale. (Used only in tests/dev via the same interface.)
- **Fail closed on rate limiter:** safer against abuse, but a Redis blip would take the whole API down. For an internal tool, availability wins.
- **Sliding-window / token-bucket limiter:** smoother than a fixed window (which allows a 2× burst at window edges); more Redis work. A fixed window is enough for abuse protection.

## Consequences
+ Horizontal scaling without sticky sessions; Redis outage degrades latency, not correctness.
− Cached data may be stale for ≤ TTL (60 s) if an invalidation fails.
