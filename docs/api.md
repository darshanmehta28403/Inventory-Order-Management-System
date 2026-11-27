# API reference

Base URL: `http://localhost:4000/api/v1` · Interactive docs: **`/api/docs`** (Swagger UI, generated from [`server/openapi.yaml`](../server/openapi.yaml)) · Raw spec: `/api/openapi.json`

## Conventions

| Topic | Convention |
|---|---|
| Auth | `Authorization: Bearer <accessToken>`; refresh via httpOnly cookie |
| Money | integers in **minor units** (paise): `349900` = ₹3,499.00 |
| Lists | `?page=1&limit=20` (max 100) → `{ data: [...], meta: { page, limit, total } }` |
| Single resource | `{ data: {...} }` |
| Errors | `{ error: { code, message, details?, requestId } }` + matching HTTP status |
| Idempotency | `POST /orders` requires `Idempotency-Key`; response header `Idempotent-Replayed: true|false` |
| Rate limits | `RateLimit-Limit`, `RateLimit-Remaining`; on 429 a `Retry-After` header |
| Tracing | every response has `X-Request-Id` |

## Endpoints

| Method | Path | Roles | Notes |
|---|---|---|---|
| POST | `/auth/login` | public | rate-limited 10/15 min per IP+email |
| POST | `/auth/refresh` | cookie | requires `X-Requested-With: ims-client`; rotates token |
| POST | `/auth/logout` | cookie | revokes token family |
| GET | `/auth/me` | any | |
| GET/POST | `/users` | ADMIN | |
| PATCH | `/users/:id` | ADMIN | can't demote/disable yourself |
| GET | `/products` | any | `search`, `category`, `includeInactive`; cached |
| POST | `/products` | ADMIN, MANAGER | |
| GET/PATCH/DELETE | `/products/:id` | read: any · write: ADMIN, MANAGER | DELETE = soft delete |
| GET | `/warehouses` | any | |
| POST | `/warehouses` | ADMIN | |
| GET | `/inventory` | any | `warehouseId`, `search`, `lowStockOnly`; aggregation with computed `available`, `isLowStock` |
| GET | `/inventory/movements` | any | ledger; `productId`, `warehouseId`, `type` |
| POST | `/inventory/receive` | any | `{productId, warehouseId, quantity, reason?}` |
| POST | `/inventory/adjust` | ADMIN, MANAGER | `{…, delta, reason}`; can't go below reserved |
| GET | `/orders` | any | `status`, `search`, `from`, `to` |
| POST | `/orders` | any | idempotent, transactional |
| GET | `/orders/:id` | any | includes `statusHistory`, `allowedActions` |
| POST | `/orders/:id/pay` | any | `{paymentReference}` |
| POST | `/orders/:id/ship` | any | |
| POST | `/orders/:id/deliver` | any | |
| POST | `/orders/:id/cancel` | any (CONFIRMED: MANAGER+) | `{reason}` |
| GET | `/reports/dashboard` | any | `$facet` KPIs |
| GET | `/reports/alerts` | any | open low-stock alerts |
| GET | `/reports/sales-by-day` | ADMIN, MANAGER | `from`, `to` |
| GET | `/reports/top-products` | ADMIN, MANAGER | `limit` |
| GET | `/reports/inventory-valuation` | ADMIN, MANAGER | |
| GET | `/health`, `/ready` | public | liveness / readiness (not under /api/v1) |

## Error codes

| HTTP | code | Meaning |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `details: [{location, path, message}]` |
| 400 | `MALFORMED_JSON`, `INVALID_ID` | |
| 401 | `UNAUTHORIZED`, `INVALID_TOKEN`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS`, `INVALID_REFRESH_TOKEN` | |
| 403 | `FORBIDDEN` | role not allowed |
| 404 | `NOT_FOUND` | |
| 409 | `INSUFFICIENT_STOCK` | `details: [{productId, sku, requested, available}]` |
| 409 | `INVALID_STATE_TRANSITION` | `details: {from, action}` |
| 409 | `ORDER_EXPIRED` | paying after the payment window |
| 409 | `IDEMPOTENCY_IN_PROGRESS` | same key still executing; retry shortly |
| 409 | `DUPLICATE`, `EMAIL_TAKEN`, `CONCURRENT_MODIFICATION`, `SELF_MODIFICATION` | |
| 413 | `PAYLOAD_TOO_LARGE` | > 100 kB |
| 422 | `IDEMPOTENCY_KEY_REUSED` | same key, different body |
| 422 | `PRODUCT_UNAVAILABLE` | inactive or unknown product |
| 429 | `RATE_LIMITED` | `Retry-After` header |
| 500 | `INTERNAL_ERROR`, `INVENTORY_INVARIANT_VIOLATION` | bug; see logs by `requestId` |

## Example: place an order

```bash
TOKEN=$(curl -s localhost:4000/api/v1/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"staff@ims.local","password":"Staff@12345"}' | jq -r .accessToken)

curl -i localhost:4000/api/v1/orders \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H 'Content-Type: application/json' \
  -d '{"warehouseId":"<id>","customer":{"name":"Riya","email":"riya@example.com"},
       "items":[{"productId":"<id>","quantity":2}]}'
```

Run the same command again with the **same** key: you get the same order back with `Idempotent-Replayed: true`, and stock is reserved only once.
