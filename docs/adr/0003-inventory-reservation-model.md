# ADR-003: Reserve stock at order time, deduct at shipment

**Status:** Accepted · **Date:** 2026-11-21

## Context
Between order placement and shipping, goods are still on the shelf but already promised. Payment may never arrive.

## Decision
Each (product, warehouse) has `onHand` and `reserved`; `available = onHand − reserved`.

| Event | onHand | reserved |
|---|---|---|
| receive / adjust | ± | |
| order placed | | + |
| cancel / expire | | − |
| ship | − | − |

Every update is a **conditional atomic update** that encodes the invariant in its filter, e.g. reserve:
`updateOne({product, warehouse, $expr: {$gte: [{$subtract: ['$onHand','$reserved']}, qty]}}, {$inc: {reserved: qty}})`.
`matchedCount === 0` means insufficient stock. No read-then-write in application code.

## Alternatives
- **Deduct onHand at order time:** simpler, but physical stock counts no longer match the shelf, and a cancellation has to "un-sell".
- **Read stock, check in JS, then save:** classic race condition (two requests read `available = 1`, both sell).
- **Optimistic locking (`__v` version check):** correct, but every conflict needs an app-level retry loop. The conditional update gets the same safety without the loop, because the condition *is* the check.

## Consequences
+ Overselling is impossible by construction (proved by a 12-concurrent-request test).
+ Accurate "available to sell" figures and clean cancellations.
− Unpaid orders lock stock, which is why payment expiry exists (ADR-008).
