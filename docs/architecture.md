# Architecture

## 1. Style: modular monolith

One deployable API + one worker process, organised by **business module** (auth, catalog, inventory, orders, reports), each with its own routes → service → model. Modules talk to each other through **service functions**, never by reaching into another module's collections from a route.

Why not microservices? The core operation, *place order = reserve stock in N rows + create order*, needs **one ACID transaction across inventory and orders**. Split into services, that becomes a distributed saga with compensations, for a team of one. A modular monolith keeps the transaction local, and the clean module boundaries keep a future split possible. ([ADR-001](adr/0001-modular-monolith.md))

## 2. System context

```mermaid
flowchart TB
  subgraph Browser
    SPA[React SPA<br/>access token in memory<br/>refresh token = httpOnly cookie]
  end
  subgraph "API tier (stateless, horizontally scalable)"
    API1[Express API #1]
    API2[Express API #N]
  end
  subgraph "Async tier"
    W[Worker<br/>BullMQ consumers]
  end
  M[(MongoDB replica set<br/>source of truth)]
  R[(Redis<br/>cache · rate-limit counters · job queues)]

  SPA -->|REST /api/v1| API1 & API2
  API1 & API2 -->|reads, ACID transactions| M
  API1 & API2 -->|cache-aside, INCR, enqueue| R
  R -->|deliver delayed/retried jobs| W
  W -->|expire orders, write alerts| M
```

**Statelessness:** the API keeps no session state in memory. Auth is a JWT, and shared counters and caches live in Redis. Any request can hit any instance, so scaling is "add instances".

## 3. Layers inside the API

```mermaid
flowchart LR
  R[Route<br/>HTTP + validation schema + RBAC] --> C[Controller / handler<br/>maps HTTP ⇄ service call]
  C --> S[Service<br/>use case, transaction boundary]
  S --> D[Domain<br/>pure rules: state machine, pricing]
  S --> MDL[Mongoose models<br/>schema, indexes]
  S --> INF[Infrastructure<br/>cache, queue, idempotency]
```

| Layer | Knows about HTTP? | Knows about Mongo? | Tested by |
|---|---|---|---|
| Route / middleware | yes | no | integration tests |
| Service | no | yes | integration tests |
| Domain (`orders/domain`) | no | no | unit tests (no DB, ~ms) |

The **domain** folder has zero imports. That's why the frontend can import the same state machine and pricing code ([ADR-011](adr/0011-shared-pure-domain.md)).

Repository pattern: deliberately **not** added on top of Mongoose. Mongoose models already are a data-mapper, and an extra layer would mostly forward calls. Services own the queries. This is the place a repository would appear if the persistence technology had to become swappable.

## 4. Request pipeline

```
requestId → pino-http logger → helmet → CORS allowlist → JSON body (100 kB limit) → cookies
  → /api/v1 rate limit (Redis) → router → authenticate (JWT) → authorize(roles) → validate(zod)
  → asyncHandler(controller) → service
  → errors → errorHandler → { error: { code, message, details, requestId } }
```

## 5. Data model

```mermaid
erDiagram
  USER ||--o{ REFRESH_TOKEN : has
  USER ||--o{ ORDER : creates
  WAREHOUSE ||--o{ INVENTORY : holds
  PRODUCT ||--o{ INVENTORY : "stocked as"
  PRODUCT ||--o{ STOCK_MOVEMENT : ""
  WAREHOUSE ||--o{ STOCK_MOVEMENT : ""
  ORDER ||--o{ STOCK_MOVEMENT : "refId"
  ORDER ||--|{ ORDER_LINE : "embeds (snapshot)"
  PRODUCT ||--o{ ALERT : ""
  USER ||--o{ IDEMPOTENCY_KEY : ""

  INVENTORY {
    ObjectId product
    ObjectId warehouse
    int onHand
    int reserved
  }
  ORDER {
    string orderNumber UK
    string status
    int subtotal_tax_total "paise"
    date expiresAt "PENDING only"
    array statusHistory
  }
  STOCK_MOVEMENT {
    string type "RECEIPT|ADJUSTMENT|RESERVATION|RELEASE|SHIPMENT"
    int onHandDelta
    int reservedDelta
  }
  IDEMPOTENCY_KEY {
    string key "unique per user+scope"
    string requestHash
    string status
    object response
    date expiresAt "TTL"
  }
```

Modelling choices:
- **Order lines are embedded** and **snapshot** sku, name and price. They are always read with the order, and they must not change when the product is edited later.
- **Inventory is a separate collection** (not embedded in product). It's written on every order and by many concurrent requests. Embedding it would make every product document a contention hotspot and would bloat catalog reads.
- **Stock movements are append-only.** `inventory` is the current state, and the ledger is the history that explains it.

### Indexes (and the query each one serves)

| Collection | Index | Serves |
|---|---|---|
| inventory | `{product, warehouse}` unique | every reserve/release/ship update; upsert target |
| orders | `{status, createdAt:-1}` | order list filtered by status; revenue reports |
| orders | `{status, expiresAt}` partial (PENDING) | expiry sweeper; tiny index, only pending orders |
| idempotencykeys | `{user, scope, key}` unique | the idempotency lock itself |
| idempotencykeys, refreshtokens | `{expiresAt}` TTL | automatic cleanup |
| alerts | `{product, warehouse, type}` unique **partial** `resolved:false` | at most one open alert per SKU/warehouse |
| stockmovements | `{product, warehouse, createdAt:-1}` | ledger view |

## 6. What Redis is used for, and what it is not

| Use | Why Redis | If Redis is down |
|---|---|---|
| Catalog & report cache | read-heavy, rarely changing, shared across instances | **fail open**: read from Mongo |
| Rate limiting counters | must be shared across API instances, atomic INCR + TTL | **fail open**: allow the request |
| BullMQ queues | delayed jobs, retries, backoff, at-least-once | enqueue fails (logged), and the **sweeper** recovers |
| ❌ idempotency keys | must commit atomically with the order, so it lives in **MongoDB** | n/a |
| ❌ stock levels | source of truth must be durable + transactional, so **MongoDB** | n/a |

See [ADR-005](adr/0005-redis-for-cache-rate-limit-queue.md).

## 7. Observability

- **Structured JSON logs** (pino) with `requestId` and `userId` on every line. Secrets (`authorization`, cookies, passwords, tokens) are redacted at logger level.
- Every error response contains `requestId`, so a user's screenshot leads straight to the log lines.
- `/health` (liveness) and `/ready` (Mongo + Redis reachability) for load balancers / Kubernetes probes.
- Next step: OpenTelemetry traces + Prometheus metrics (request latency, transaction retry count, queue depth).

## 8. Security summary

| Threat | Control |
|---|---|
| Stolen access token | 15-minute lifetime, kept in memory only (not localStorage) |
| Stolen refresh token | httpOnly cookie, hashed at rest, **rotation + reuse detection** revokes the family |
| CSRF on cookie endpoints | `SameSite` + required custom header `X-Requested-With`, which forces a CORS preflight |
| Brute force | Redis rate limit on login (IP + email) and on the whole API |
| User enumeration | same error for unknown email / wrong password + dummy bcrypt compare |
| NoSQL operator injection | zod schemas require primitives; unknown keys stripped |
| Regex DoS on search | user input escaped before building `RegExp` |
| Mass assignment / price tampering | explicit schemas; **price always read from DB**, never from client |
| Privilege escalation | RBAC middleware + service-level rules (e.g. STAFF can't cancel paid orders) |
| Header-based attacks | helmet; `x-powered-by` disabled; 100 kB body limit |
| Leaking internals | 500s return a generic message in production; stack only in logs |
