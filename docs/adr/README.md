# Architecture Decision Records

Short documents capturing *why* a decision was made, what else was considered, and the consequences.

| # | Decision |
|---|---|
| [0001](0001-modular-monolith.md) | Modular monolith instead of microservices |
| [0002](0002-mongodb-transactions-replica-set.md) | MongoDB multi-document transactions (replica set required) |
| [0003](0003-inventory-reservation-model.md) | Reserve stock at order time, deduct at shipment |
| [0004](0004-idempotency-keys.md) | Idempotency-Key for order creation, stored in MongoDB |
| [0005](0005-redis-for-cache-rate-limit-queue.md) | Redis for cache, rate limiting and job queues; fail open |
| [0006](0006-order-state-machine.md) | Explicit order state machine, one endpoint per action |
| [0007](0007-money-as-integer-minor-units.md) | Money as integer minor units (paise) |
| [0008](0008-background-jobs-bullmq-with-sweeper.md) | BullMQ delayed jobs + periodic sweeper for payment expiry |
| [0009](0009-github-pages-demo-mode.md) | GitHub Pages hosts the frontend in demo mode |
| [0010](0010-testing-strategy.md) | Testing strategy: pure unit tests + real-database integration tests |
| [0011](0011-shared-pure-domain.md) | Share pure domain modules between backend and frontend |
