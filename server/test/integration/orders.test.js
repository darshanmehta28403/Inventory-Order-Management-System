import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext } from '../helpers/context.js';

let ctx;
before(async () => {
  ctx = await createTestContext();
});
after(async () => {
  await ctx?.close();
});

const act = (orderId, action, role = 'STAFF', body = {}) =>
  ctx.request.post(`/api/v1/orders/${orderId}/${action}`).set(ctx.auth(role)).send(body);

describe('order placement', () => {
  test('creates a PENDING order priced from the database and reserves stock', async () => {
    const p = await ctx.createProduct({ unitPrice: 349900, stock: 10 });
    const res = await ctx.placeOrder({ items: [[p, 2]] });

    assert.equal(res.status, 201, JSON.stringify(res.body));
    const order = res.body.data;
    assert.equal(order.status, 'PENDING');
    assert.equal(order.subtotal, 699800);
    assert.equal(order.tax, 125964); // 18 %
    assert.equal(order.total, 825764);
    assert.deepEqual(order.allowedActions, ['pay', 'cancel']);
    assert.ok(order.expiresAt);

    assert.deepEqual(await ctx.stockOf(p), { onHand: 10, reserved: 2 });
    const movements = await ctx.models.StockMovement.find({ refId: order.id, type: 'RESERVATION' });
    assert.equal(movements.length, 1);
    assert.ok(ctx.recordedJobs.some((j) => j.name === 'expire-order' && j.orderId === order.id), 'expiry job scheduled');
  });

  test('rejects missing Idempotency-Key', async () => {
    const p = await ctx.createProduct({ stock: 5 });
    const res = await ctx.request
      .post('/api/v1/orders')
      .set(ctx.auth('STAFF'))
      .send({ warehouseId: String(ctx.warehouse._id), customer: { name: 'X Y', email: 'x@y.io' }, items: [{ productId: String(p._id), quantity: 1 }] });
    assert.equal(res.status, 400);
  });

  test('rejects duplicate product lines and unknown products', async () => {
    const p = await ctx.createProduct({ stock: 5 });
    assert.equal((await ctx.placeOrder({ items: [[p, 1], [p, 1]] })).status, 400);
    const ghost = { _id: '0123456789abcdef01234567' };
    const res = await ctx.placeOrder({ items: [[ghost, 1]] });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'PRODUCT_UNAVAILABLE');
  });
});

describe('idempotency', () => {
  test('retrying with the same key returns the SAME order and reserves only once', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    const key = ctx.newKey();
    const first = await ctx.placeOrder({ items: [[p, 3]], key });
    const retry = await ctx.placeOrder({ items: [[p, 3]], key });

    assert.equal(first.status, 201);
    assert.equal(retry.status, 201);
    assert.equal(retry.headers['idempotent-replayed'], 'true');
    assert.equal(first.headers['idempotent-replayed'], 'false');
    assert.equal(retry.body.data.id, first.body.data.id);
    assert.deepEqual(await ctx.stockOf(p), { onHand: 10, reserved: 3 });
    assert.equal(await ctx.models.Order.countDocuments({ 'items.product': p._id }), 1);
  });

  test('same key with a different body is a client error (422)', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    const key = ctx.newKey();
    await ctx.placeOrder({ items: [[p, 1]], key });
    const res = await ctx.placeOrder({ items: [[p, 2]], key });
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'IDEMPOTENCY_KEY_REUSED');
  });

  test('concurrent duplicates (double click) create exactly one order', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    const key = ctx.newKey();
    const results = await Promise.all(Array.from({ length: 5 }, () => ctx.placeOrder({ items: [[p, 1]], key })));

    const statuses = results.map((r) => r.status);
    assert.ok(statuses.every((s) => s === 201 || s === 409), `unexpected statuses ${statuses}`);
    assert.ok(statuses.includes(201));
    assert.equal(await ctx.models.Order.countDocuments({ 'items.product': p._id }), 1);
    assert.equal((await ctx.stockOf(p)).reserved, 1);
  });

  test('a failed attempt releases the key so an identical retry can succeed later', async () => {
    const p = await ctx.createProduct({ stock: 1 });
    const key = ctx.newKey();
    const fail = await ctx.placeOrder({ items: [[p, 2]], key });
    assert.equal(fail.status, 409);
    assert.equal(await ctx.models.IdempotencyKey.countDocuments({ key }), 0);

    await ctx.services.inventory.receiveStock({ productId: p._id, warehouseId: ctx.warehouse._id, quantity: 5, actorId: ctx.users.ADMIN._id });
    const ok = await ctx.placeOrder({ items: [[p, 2]], key });
    assert.equal(ok.status, 201);
  });
});

describe('stock consistency (transactions + concurrency)', () => {
  test('an order is all-or-nothing: one short line rolls back the other reservations', async () => {
    const plenty = await ctx.createProduct({ stock: 50 }); // created first -> smaller id -> reserved first
    const scarce = await ctx.createProduct({ stock: 1 });

    const res = await ctx.placeOrder({ items: [[plenty, 5], [scarce, 3]] });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INSUFFICIENT_STOCK');
    assert.equal(res.body.error.details[0].sku, scarce.sku);

    assert.deepEqual(await ctx.stockOf(plenty), { onHand: 50, reserved: 0 }, 'first line was rolled back');
    assert.deepEqual(await ctx.stockOf(scarce), { onHand: 1, reserved: 0 });
    assert.equal(await ctx.models.StockMovement.countDocuments({ product: plenty._id, type: 'RESERVATION' }), 0);
  });

  test('never oversells under concurrent load', async () => {
    const p = await ctx.createProduct({ stock: 5 });
    const attempts = 12;
    const results = await Promise.all(Array.from({ length: attempts }, () => ctx.placeOrder({ items: [[p, 1]] })));

    const created = results.filter((r) => r.status === 201).length;
    const rejected = results.filter((r) => r.status === 409 && r.body.error.code === 'INSUFFICIENT_STOCK').length;
    assert.equal(created, 5, `statuses: ${results.map((r) => r.status)}`);
    assert.equal(rejected, attempts - 5);
    assert.deepEqual(await ctx.stockOf(p), { onHand: 5, reserved: 5 });
  });
});

describe('order lifecycle', () => {
  test('pay -> ship -> deliver moves stock from reserved to shipped', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    const { body } = await ctx.placeOrder({ items: [[p, 4]] });
    const id = body.data.id;

    const paid = await act(id, 'pay', 'STAFF', { paymentReference: 'PAY-123' });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.data.status, 'CONFIRMED');
    assert.equal(paid.body.data.expiresAt, undefined, 'no longer expires once paid');

    const again = await act(id, 'pay', 'STAFF', { paymentReference: 'PAY-123' });
    assert.equal(again.status, 200, 'paying twice is an idempotent no-op');

    assert.equal((await act(id, 'ship')).body.data.status, 'SHIPPED');
    assert.deepEqual(await ctx.stockOf(p), { onHand: 6, reserved: 0 });

    assert.equal((await act(id, 'deliver')).body.data.status, 'DELIVERED');
    const late = await act(id, 'cancel', 'ADMIN', { reason: 'too late' });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'INVALID_STATE_TRANSITION');

    const full = await ctx.request.get(`/api/v1/orders/${id}`).set(ctx.auth('STAFF'));
    assert.deepEqual(
      full.body.data.statusHistory.map((h) => h.to),
      ['PENDING', 'CONFIRMED', 'SHIPPED', 'DELIVERED'],
    );
  });

  test('cancelling releases reserved stock exactly once', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    const { body } = await ctx.placeOrder({ items: [[p, 3]] });
    const [a, b] = await Promise.all([
      act(body.data.id, 'cancel', 'STAFF', { reason: 'customer request' }),
      act(body.data.id, 'cancel', 'STAFF', { reason: 'customer request' }),
    ]);
    assert.deepEqual([a.status, b.status], [200, 200]);
    assert.deepEqual(await ctx.stockOf(p), { onHand: 10, reserved: 0 });
    assert.equal(await ctx.models.StockMovement.countDocuments({ refId: body.data.id, type: 'RELEASE' }), 1);
  });

  test('only a manager may cancel a paid order', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    const { body } = await ctx.placeOrder({ items: [[p, 1]] });
    await act(body.data.id, 'pay', 'STAFF', { paymentReference: 'PAY-9' });
    assert.equal((await act(body.data.id, 'cancel', 'STAFF', { reason: 'oops' })).status, 403);
    assert.equal((await act(body.data.id, 'cancel', 'MANAGER', { reason: 'refund' })).status, 200);
    assert.deepEqual(await ctx.stockOf(p), { onHand: 10, reserved: 0 });
  });

  test('unpaid orders expire and release stock; late payment is refused', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    const first = (await ctx.placeOrder({ items: [[p, 2]] })).body.data;
    const second = (await ctx.placeOrder({ items: [[p, 3]] })).body.data;
    const past = new Date(Date.now() - 1000);
    await ctx.models.Order.updateMany({ _id: { $in: [first.id, second.id] } }, { $set: { expiresAt: past } });

    const late = await act(first.id, 'pay', 'STAFF', { paymentReference: 'LATE-1' });
    assert.equal(late.status, 409);
    assert.equal(late.body.error.code, 'ORDER_EXPIRED');

    const result = await ctx.services.orders.expireOverdueOrders();
    assert.ok(result.expired >= 2);
    assert.deepEqual(await ctx.stockOf(p), { onHand: 10, reserved: 0 });

    // Running the sweeper again (at-least-once delivery) changes nothing.
    await ctx.services.orders.expireOverdueOrders();
    assert.equal(await ctx.models.StockMovement.countDocuments({ refId: first.id, type: 'RELEASE' }), 1);
  });

  test('list orders with a status filter', async () => {
    const res = await ctx.request.get('/api/v1/orders?status=CANCELLED&limit=5').set(ctx.auth('STAFF'));
    assert.equal(res.status, 200);
    assert.ok(res.body.data.every((o) => o.status === 'CANCELLED'));
    assert.ok(res.body.meta.total >= 1);
  });
});
