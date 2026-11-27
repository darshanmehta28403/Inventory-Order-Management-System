# StockFlow — Inventory & Order Management Platform

A production-style back-office system for a multi-warehouse business: product catalog, stock per warehouse, orders that **reserve stock atomically**, automatic cancellation of unpaid orders, low-stock alerts and sales reports.

**Stack:** React (Vite) · Node.js · Express · MongoDB (replica set) · Redis · BullMQ · Docker · GitHub Actions

> 🔗 **Live demo (GitHub Pages):** `https://<your-username>.github.io/<repo-name>/`. It runs in *demo mode*: GitHub Pages only hosts static files, so the UI talks to an in-browser mock of the API. Run the real stack locally with Docker (below). See [ADR-009](docs/adr/0009-github-pages-demo-mode.md).

---

## What makes this more than CRUD

| Problem | How it is solved | Where |
|---|---|---|
| Two customers buy the last unit at the same time | Check-and-reserve is **one atomic conditional update** (`available >= qty`), inside a **MongoDB transaction** | [`inventory.service.js`](server/src/modules/inventory/inventory.service.js) |
| An order with 3 lines where line 3 is out of stock | All reservations + order + ledger rows commit **in one transaction**, so it's all or nothing | [`order.service.js`](server/src/modules/orders/order.service.js) |
| User double-clicks "Place order" / network retry | **`Idempotency-Key`** header; the stored result commits in the **same transaction** as the order | [`idempotency.service.js`](server/src/modules/idempotency/idempotency.service.js) |
| Customer never pays, stock stays locked | **Delayed BullMQ job** cancels after 15 min and releases stock, plus a **sweeper** that catches lost jobs | [`jobs/`](server/src/jobs) |
| "Why is stock 37?" | Append-only **stock movement ledger** written in the same transaction as every change | [`inventory.model.js`](server/src/modules/inventory/inventory.model.js) |
| Order state changes racing (pay vs. expire) | Explicit **state machine** + compare-and-set update + transaction retry | [`orderStateMachine.js`](server/src/modules/orders/domain/orderStateMachine.js) |
| Reports over many orders | **Aggregation pipelines** (`$group`, `$unwind`, `$lookup`, `$facet`) + Redis cache | [`reports.service.js`](server/src/modules/reports/reports.service.js) |
| Money rounding errors | All amounts are **integers in paise** | [ADR-007](docs/adr/0007-money-as-integer-minor-units.md) |

## Architecture at a glance

```mermaid
flowchart LR
  UI[React SPA] -->|HTTPS JSON + JWT| API[Express API<br/>stateless, N instances]
  API -->|transactions| M[(MongoDB<br/>replica set)]
  API -->|cache · rate limit · enqueue| R[(Redis)]
  R -->|delayed / retried jobs| W[Worker process<br/>BullMQ]
  W --> M
```

More: [docs/architecture.md](docs/architecture.md) · [order flow & failure scenarios](docs/order-flow.md) · [module design notes](docs/modules.md) · [API reference](docs/api.md) · [decision records](docs/adr) · [interview guide](docs/interview-guide.md)

## Quick start

### Option A — Docker (everything)

```bash
docker compose up --build -d          # mongo (replica set) + redis + api + worker
docker compose exec api npm run seed  # demo users, warehouses, products, stock
cd client && npm install && npm run dev
```

Open http://localhost:5173 · API docs (Swagger) at http://localhost:4000/api/docs

### Option B — Node on your machine, databases in Docker

```bash
docker compose up -d mongo redis
cd server && cp example.env .env && npm install && npm run seed   # Windows: copy example.env .env
npm run dev            # API on :4000
npm run dev:worker     # background jobs (second terminal)
cd ../client && npm install && npm run dev
```

### Option C — Frontend only (no backend at all)

```bash
cd client && npm install && npm run dev:demo
```

### Demo logins

| Role | Email | Password | Can |
|---|---|---|---|
| ADMIN | admin@ims.local | Admin@12345 | everything + users + warehouses |
| MANAGER | manager@ims.local | Manager@12345 | products, stock adjustments, cancel paid orders, financial reports |
| STAFF | staff@ims.local | Staff@12345 | create/pay/ship orders, receive stock, dashboard |

## Tests

```bash
cd server
npm run test:unit         # pure domain logic, no database (runs in ~0.5 s)
npm run test:integration  # real MongoDB replica set in memory + real Express app
cd ../client && npm test  # demo-mode API mirrors server rules
```

Integration tests prove the important guarantees against a real database: **no overselling under 12 concurrent orders**, **all-or-nothing rollback**, **idempotent replay & concurrent duplicate keys**, **stock released exactly once** on concurrent cancels, refresh-token **reuse detection**, RBAC. See [ADR-010](docs/adr/0010-testing-strategy.md).

## Project structure

```
server/
  src/
    config/env.js            # validated configuration (fail fast)
    lib/                     # db + transaction helper, logger, errors, cache, kv store
    middleware/              # auth/RBAC, validation, rate limit, request id, error handler
    modules/
      auth/  users/          # JWT + rotating refresh tokens, user admin
      catalog/               # products, warehouses (cached)
      inventory/             # stock levels, reservations, movement ledger
      orders/                # order service, routes, domain/ (pure state machine + pricing)
      idempotency/           # reusable Idempotency-Key protocol
      reports/  alerts/      # aggregation pipelines, low-stock alerts
    jobs/                    # queue producer + idempotent job processors
    app.js  server.js  worker.js
  test/unit  test/integration
  openapi.yaml
client/                      # React + Vite SPA (HashRouter, demo-mode mock API)
docs/                        # architecture, flows, ADRs, interview guide
.github/workflows/           # CI + GitHub Pages deployment (move from deploy/github-workflows/ first — see docs/deployment.md)
```

## Deployment

See [docs/deployment.md](docs/deployment.md): push to GitHub, enable Pages, and optionally deploy the API to Render with MongoDB Atlas and Upstash Redis.

## Known limitations / next steps

- Payments are recorded manually (`paymentReference`). A real gateway would call a **webhook**, and that webhook would use the same idempotency mechanism.
- Post-commit jobs are best-effort with a sweeper as the safety net. A **transactional outbox** would make every event (e.g. emails) guaranteed ([ADR-008](docs/adr/0008-background-jobs-bullmq-with-sweeper.md)).
- Single region, single MongoDB replica set. Sharding would use `warehouse` as part of the shard key.
- No partial shipments / backorders / returns yet. The state machine is the place to add them.
