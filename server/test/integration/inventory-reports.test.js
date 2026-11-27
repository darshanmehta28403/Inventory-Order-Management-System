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

describe('inventory', () => {
  test('receive creates the inventory row and a RECEIPT movement', async () => {
    const p = await ctx.createProduct();
    const res = await ctx.request
      .post('/api/v1/inventory/receive')
      .set(ctx.auth('STAFF'))
      .send({ productId: String(p._id), warehouseId: String(ctx.warehouse._id), quantity: 7, reason: 'PO-1' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.onHand, 7);
    assert.equal(await ctx.models.StockMovement.countDocuments({ product: p._id, type: 'RECEIPT' }), 1);
  });

  test('an adjustment can never push stock below what is reserved', async () => {
    const p = await ctx.createProduct({ stock: 10 });
    await ctx.placeOrder({ items: [[p, 8]] });
    const body = { productId: String(p._id), warehouseId: String(ctx.warehouse._id), delta: -5, reason: 'stock count' };

    const res = await ctx.request.post('/api/v1/inventory/adjust').set(ctx.auth('MANAGER')).send(body);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INSUFFICIENT_STOCK');

    const ok = await ctx.request.post('/api/v1/inventory/adjust').set(ctx.auth('MANAGER')).send({ ...body, delta: -2 });
    assert.equal(ok.status, 201);
    assert.deepEqual(await ctx.stockOf(p), { onHand: 8, reserved: 8 });
  });

  test('STAFF may not adjust stock', async () => {
    const p = await ctx.createProduct({ stock: 1 });
    const res = await ctx.request
      .post('/api/v1/inventory/adjust')
      .set(ctx.auth('STAFF'))
      .send({ productId: String(p._id), warehouseId: String(ctx.warehouse._id), delta: 1, reason: 'found one' });
    assert.equal(res.status, 403);
  });

  test('inventory list computes available and flags low stock', async () => {
    const p = await ctx.createProduct({ stock: 3, reorderLevel: 5 });
    const res = await ctx.request.get('/api/v1/inventory?lowStockOnly=true&limit=100').set(ctx.auth('STAFF'));
    assert.equal(res.status, 200);
    const row = res.body.data.find((r) => r.product.sku === p.sku);
    assert.ok(row, 'low-stock product listed');
    assert.equal(row.available, 3);
    assert.equal(row.isLowStock, true);
    assert.ok(res.body.data.every((r) => r.isLowStock));
  });

  test('an order that drops stock below the reorder level queues a low-stock alert job', async () => {
    const p = await ctx.createProduct({ stock: 6, reorderLevel: 3 });
    const before = ctx.recordedJobs.length;
    await ctx.placeOrder({ items: [[p, 4]] });
    assert.ok(ctx.recordedJobs.slice(before).some((j) => j.name === 'low-stock-alert'));
  });

  test('receiving stock above the reorder level resolves open alerts', async () => {
    const p = await ctx.createProduct({ stock: 1, reorderLevel: 5 });
    await ctx.models.Alert.create({ product: p._id, warehouse: ctx.warehouse._id, available: 1, reorderLevel: 5 });
    await ctx.services.inventory.receiveStock({ productId: p._id, warehouseId: ctx.warehouse._id, quantity: 20, actorId: ctx.users.ADMIN._id });
    assert.equal(await ctx.models.Alert.countDocuments({ product: p._id, resolved: false }), 0);
  });
});

describe('reports (aggregation pipelines)', () => {
  test('sales by day, top products and dashboard reflect paid orders only', async () => {
    const cheap = await ctx.createProduct({ unitPrice: 1_000, stock: 100 });
    const pricey = await ctx.createProduct({ unitPrice: 50_000, stock: 100 });

    const paidA = (await ctx.placeOrder({ items: [[cheap, 10]] })).body.data;
    const paidB = (await ctx.placeOrder({ items: [[pricey, 2], [cheap, 1]] })).body.data;
    await ctx.placeOrder({ items: [[pricey, 50]] }); // stays PENDING -> not revenue
    for (const o of [paidA, paidB]) {
      await ctx.request.post(`/api/v1/orders/${o.id}/pay`).set(ctx.auth('STAFF')).send({ paymentReference: `P-${o.id}` });
    }

    const sales = await ctx.request.get('/api/v1/reports/sales-by-day').set(ctx.auth('MANAGER'));
    assert.equal(sales.status, 200);
    const revenue = sales.body.data.reduce((s, d) => s + d.revenue, 0);
    assert.equal(revenue, paidA.total + paidB.total);

    const top = await ctx.request.get('/api/v1/reports/top-products?limit=5').set(ctx.auth('MANAGER'));
    assert.equal(top.body.data[0].sku, pricey.sku, 'highest revenue first');
    assert.equal(top.body.data[0].unitsSold, 2);
    const cheapRow = top.body.data.find((r) => r.sku === cheap.sku);
    assert.equal(cheapRow.unitsSold, 11);

    const dash = await ctx.request.get('/api/v1/reports/dashboard').set(ctx.auth('STAFF'));
    assert.equal(dash.status, 200);
    assert.ok(dash.body.data.statusCounts.CONFIRMED >= 2);
    assert.ok(dash.body.data.statusCounts.PENDING >= 1);

    const valuation = await ctx.request.get('/api/v1/reports/inventory-valuation').set(ctx.auth('ADMIN'));
    assert.equal(valuation.status, 200);
    assert.equal(valuation.body.data[0].code, 'TST-01');
    assert.ok(valuation.body.data[0].stockValue > 0);
  });

  test('financial reports are restricted to managers', async () => {
    assert.equal((await ctx.request.get('/api/v1/reports/sales-by-day').set(ctx.auth('STAFF'))).status, 403);
  });
});
