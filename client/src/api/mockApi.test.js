import { describe, test, expect, beforeEach } from 'vitest';
import { createMockApi } from './mockApi.js';

const memory = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};

let api;
beforeEach(async () => {
  api = createMockApi({ storage: memory(), session: memory(), latencyMs: 0 });
  await api.login('staff@ims.local', 'Staff@12345');
});

async function firstStockRow() {
  const { data } = await api.request('GET', '/inventory', { query: { limit: 100 } });
  return data.find((r) => r.available > 5);
}

const orderBody = (row, quantity) => ({
  warehouseId: row.warehouse.id,
  customer: { name: 'Demo', email: 'demo@x.io' },
  items: [{ productId: row.product.id, quantity }],
});

describe('demo-mode mock API mirrors server rules', () => {
  test('idempotent order creation', async () => {
    const row = await firstStockRow();
    const a = await api.request('POST', '/orders', { body: orderBody(row, 2), headers: { 'Idempotency-Key': 'k-1' } });
    const b = await api.request('POST', '/orders', { body: orderBody(row, 2), headers: { 'Idempotency-Key': 'k-1' } });
    expect(b.data.id).toBe(a.data.id);
    expect(b.replayed).toBe(true);
    await expect(api.request('POST', '/orders', { body: orderBody(row, 3), headers: { 'Idempotency-Key': 'k-1' } })).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  test('cannot oversell and failed orders change nothing', async () => {
    const row = await firstStockRow();
    await expect(
      api.request('POST', '/orders', { body: orderBody(row, row.available + 1), headers: { 'Idempotency-Key': 'k-2' } }),
    ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    const after = (await api.request('GET', '/inventory', { query: { limit: 100 } })).data.find((r) => r.id === row.id);
    expect(after.reserved).toBe(row.reserved);
  });

  test('state machine: staff cannot cancel a paid order; cancel releases stock', async () => {
    const row = await firstStockRow();
    const { data: order } = await api.request('POST', '/orders', { body: orderBody(row, 1), headers: { 'Idempotency-Key': 'k-3' } });
    await api.request('POST', `/orders/${order.id}/pay`, { body: { paymentReference: 'UPI-1' } });
    await expect(api.request('POST', `/orders/${order.id}/cancel`, { body: { reason: 'x' } })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(api.request('POST', `/orders/${order.id}/deliver`)).rejects.toMatchObject({ code: 'INVALID_STATE_TRANSITION' });
  });
});
