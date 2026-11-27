# ADR-007: Money as integer minor units (paise)

**Status:** Accepted · **Date:** 2026-11-21

## Decision
All prices and totals are **integers in paise**. Tax rate is an integer in **basis points** (1800 = 18 %). Tax is computed on the subtotal and **rounded half-up once**. The UI converts ₹ ↔ paise only at the edges (form input, display).

## Why
`0.1 + 0.2 === 0.30000000000000004`. Floating-point totals drift, and invoices must add up exactly. JavaScript integers are exact up to 2^53 (≈ ₹90 trillion), and `computeTotals` asserts `Number.isSafeInteger`.

## Alternatives
`Decimal128` in MongoDB + a decimal library (needed for currencies with sub-minor precision or FX rates); storing strings (awkward to aggregate). Integers aggregate natively in `$sum`.

## Consequences
The client must never send prices. The server reads them from the product at order time and **snapshots** them into the order.
