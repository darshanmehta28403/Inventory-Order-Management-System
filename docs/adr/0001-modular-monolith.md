# ADR-001: Modular monolith instead of microservices

**Status:** Accepted · **Date:** 2026-11-21

## Context
The system has clear sub-domains (catalog, inventory, orders, reports), and the most important operation, placing an order, must change **inventory and orders atomically**. The team is one developer, and there is a single deployable.

## Decision
One Express API and one worker process built from the same codebase, organised **by module** (`src/modules/<name>/{routes,service,model}`). Modules call each other only through service functions. Pure business rules live in `domain/` folders with no framework imports.

## Alternatives
- **Microservices (inventory-service, order-service):** order placement becomes a distributed transaction → saga with compensating actions, an outbox, idempotent consumers, and network failure handling between services. Large cost, no benefit at this scale.
- **Layer-first folders** (`controllers/`, `services/`, `models/`): an easy start, but one feature gets scattered across the tree and boundaries blur.

## Consequences
+ Local ACID transactions, simple deployment, simple debugging.
+ Module boundaries make a later extraction possible (e.g. reports → separate read service).
− All modules scale together (mitigated: the worker is already a separate process).
