# ADR-006: Explicit order state machine, one endpoint per action

**Status:** Accepted · **Date:** 2026-11-21

## Context
Order status drives inventory effects (release on cancel, deduct on ship). Ad-hoc `if (status === …)` checks spread across handlers lead to illegal states, e.g. cancelling a shipped order and releasing stock that has already left.

## Decision
A **pure** `planTransition(status, action)` returns `TRANSITION {to, effect} | NOOP | INVALID`. A transition table is the single source of truth, and the inventory effect is part of the table. `NOOP` when the order is already in the action's target state makes every action idempotent. Endpoints are verbs (`/pay`, `/ship`, `/deliver`, `/cancel`), each with its own body schema and permissions. Persistence uses a transaction plus a **compare-and-set** on the status that was read.

## Alternatives
- `PATCH /orders/:id {status}`: generic, but validation, permissions and side effects all pile into one handler.
- A state-machine library (XState): more power than needed for 5 states; a 40-line table is easier to read in review.

## Consequences
+ Illegal transitions are impossible, the rules are unit-tested without a database, and the same module runs in the frontend.
− New states (partial shipment, return) require table changes, which is intended: those are business decisions.
