# ADR-010: Testing strategy: pure unit tests + real-database integration tests

**Status:** Accepted · **Date:** 2026-11-21

## Decision
- **Unit tests** (`node:test`, zero dependencies) for pure logic: state machine, pricing, request fingerprinting, the KV store/rate-limit window. Milliseconds to run.
- **Integration tests** drive the real Express app with supertest against a **real MongoDB replica set** started in memory (`mongodb-memory-server`). They cover the guarantees that matter:
  - no overselling with 12 concurrent orders for 5 units
  - all-or-nothing rollback when one line fails
  - idempotent replay, key reuse with a different body (422), 5 concurrent duplicates → 1 order
  - stock released exactly once on concurrent cancels; expiry + sweeper re-run
  - refresh rotation + reuse detection, CSRF header, RBAC, error format, injection
  - aggregation results
- Redis and the queue are replaced by **the same-interface in-memory implementations** in tests; jobs are recorded and asserted on.
- Client: Vitest checks that demo mode follows the server's rules.
- CI (GitHub Actions) runs everything on every push/PR.

## Why not mock Mongoose
Transactions, write conflicts, unique indexes and `$expr` filters **are** the behaviour under test. A mock would just echo the assumptions back.

## Why node:test instead of Jest
Built into Node 20+, native ESM, no transform step: one less dependency. Jest's ESM support still needs flags.

## Gaps / next
Load tests (k6) for hot-SKU contention, contract tests generated from `openapi.yaml`, Playwright end-to-end tests for the UI, mutation testing of the state machine.
