import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalJson, fingerprint } from '../../src/lib/hash.js';

describe('request fingerprinting for idempotency', () => {
  test('key order does not change the fingerprint', () => {
    const a = { warehouseId: 'w1', items: [{ productId: 'p1', quantity: 2 }], customer: { name: 'A', email: 'a@x.io' } };
    const b = { customer: { email: 'a@x.io', name: 'A' }, items: [{ quantity: 2, productId: 'p1' }], warehouseId: 'w1' };
    assert.equal(canonicalJson(a), canonicalJson(b));
    assert.equal(fingerprint(a), fingerprint(b));
  });

  test('any value change changes the fingerprint', () => {
    const a = { items: [{ productId: 'p1', quantity: 2 }] };
    const b = { items: [{ productId: 'p1', quantity: 3 }] };
    assert.notEqual(fingerprint(a), fingerprint(b));
  });

  test('array order is significant', () => {
    assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
  });

  test('undefined properties are ignored like JSON.stringify', () => {
    assert.equal(canonicalJson({ a: 1, b: undefined }), canonicalJson({ a: 1 }));
  });
});
