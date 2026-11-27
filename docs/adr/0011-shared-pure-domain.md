# ADR-011: Share pure domain modules between backend and frontend

**Status:** Accepted · **Date:** 2026-11-21

## Decision
`server/src/modules/orders/domain/{orderStateMachine,pricing}.js` have **no imports**. The client imports them through a Vite alias (`@domain`) to show allowed actions, preview totals, and power demo mode.

## Why
One definition of "which actions are allowed" and "how totals are computed". The UI can't drift from the server. This is a direct payoff of keeping the domain layer free of framework code.

## Guardrails
The server stays authoritative: it re-prices and re-validates everything. The client copy is only for UX. A monorepo package (`packages/domain`) would be the next step if more code were shared.
