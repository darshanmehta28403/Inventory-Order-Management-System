import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { computeTotals } from '../../src/modules/orders/domain/pricing.js';

describe('computeTotals', () => {
  test('sums lines and applies tax in basis points', () => {
    const r = computeTotals(
      [
        { unitPrice: 349900, quantity: 2 },
        { unitPrice: 129900, quantity: 1 },
      ],
      1800,
    );
    assert.equal(r.subtotal, 829700);
    assert.equal(r.tax, 149346); // 829700 * 0.18
    assert.equal(r.total, 979046);
    assert.deepEqual(
      r.lines.map((l) => l.lineTotal),
      [699800, 129900],
    );
  });

  test('rounds tax half-up exactly once on the subtotal', () => {
    // 5 * 0.18 = 0.9 -> 1 ; 2 * 0.25 = 0.5 -> 1 ; 1 * 0.18 = 0.18 -> 0
    assert.equal(computeTotals([{ unitPrice: 5, quantity: 1 }], 1800).tax, 1);
    assert.equal(computeTotals([{ unitPrice: 2, quantity: 1 }], 2500).tax, 1);
    assert.equal(computeTotals([{ unitPrice: 1, quantity: 1 }], 1800).tax, 0);
  });

  test('never produces floating point totals', () => {
    const r = computeTotals([{ unitPrice: 10, quantity: 3 }, { unitPrice: 20, quantity: 1 }], 1250);
    assert.ok(Number.isInteger(r.subtotal) && Number.isInteger(r.tax) && Number.isInteger(r.total));
  });

  test('zero tax rate', () => {
    assert.equal(computeTotals([{ unitPrice: 999, quantity: 3 }], 0).total, 2997);
  });

  test('rejects invalid input', () => {
    assert.throws(() => computeTotals([], 1800), TypeError);
    assert.throws(() => computeTotals([{ unitPrice: 10.5, quantity: 1 }], 1800), TypeError);
    assert.throws(() => computeTotals([{ unitPrice: 10, quantity: 0 }], 1800), TypeError);
    assert.throws(() => computeTotals([{ unitPrice: -1, quantity: 1 }], 1800), TypeError);
    assert.throws(() => computeTotals([{ unitPrice: 10, quantity: 1 }], 18.5), TypeError);
  });
});
