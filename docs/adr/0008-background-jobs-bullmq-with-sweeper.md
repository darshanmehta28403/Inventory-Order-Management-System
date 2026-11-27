# ADR-008: BullMQ delayed jobs + periodic sweeper for payment expiry

**Status:** Accepted · **Date:** 2026-11-21

## Context
Unpaid orders lock stock. They must be cancelled ~15 minutes after creation, reliably, even across deploys and crashes, and exactly once in effect.

## Decision
- After commit, enqueue a **delayed** job `expire-<orderId>` (job id de-duplicates).
- A **repeatable sweeper** (every 60 s, created with idempotent `upsertJobScheduler`) expires any PENDING order past `expiresAt`, using a partial index.
- Processors are **idempotent**: they call the same `transitionOrder('expire')`, which is a NOOP if the order was already paid or cancelled.
- The API also refuses payment after `expiresAt`, so correctness doesn't depend on the worker being up.
- The worker is a separate process with graceful shutdown.

## Alternatives
- **Transactional outbox** (write an "event" row in the order transaction; a relay publishes it): guarantees no lost events. More moving parts. The sweeper gives the same guarantee *for this use case* because expiry is derivable from the order itself. An outbox becomes necessary for events that aren't derivable (e.g. "send confirmation email").
- **Cron polling only:** simple and robust; latency up to the interval, and load grows with pending orders. Kept as the backup path.
- **MongoDB TTL index on orders:** deletes documents, can't release stock.
- **Agenda / RabbitMQ / SQS:** valid; Redis was already in the stack.

## Consequences
+ Timely expiry (job) + guaranteed eventual expiry (sweeper) + safe duplicates (idempotency).
− Redis should persist (AOF on in compose) to avoid relying on the sweeper after restarts.
