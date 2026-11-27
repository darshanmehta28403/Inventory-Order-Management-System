/**
 * Integration test context: a REAL MongoDB (single-node replica set, required
 * for transactions) started in-process by mongodb-memory-server, and the real
 * Express app driven through supertest. No mocks of our own code.
 *
 * NOTE: application modules are imported dynamically AFTER the environment is
 * prepared, because config/env.js validates process.env at import time.
 */
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import supertest from 'supertest';

export const PASSWORD = 'Passw0rd!';

export async function createTestContext() {
  const replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  process.env.NODE_ENV = 'test';
  process.env.MONGO_URI = replSet.getUri();

  const { default: mongoose } = await import('mongoose');
  const { connectDatabase, disconnectDatabase } = await import('../../src/lib/db.js');
  const { createApp } = await import('../../src/app.js');
  const { User } = await import('../../src/modules/users/user.model.js');
  const { Product, Warehouse } = await import('../../src/modules/catalog/product.model.js');
  const { Inventory, StockMovement } = await import('../../src/modules/inventory/inventory.model.js');
  const { Order } = await import('../../src/modules/orders/order.model.js');
  const { Alert } = await import('../../src/modules/alerts/alert.model.js');
  const { IdempotencyKey } = await import('../../src/modules/idempotency/idempotency.model.js');
  const { hashPassword } = await import('../../src/modules/auth/auth.service.js');
  const inventoryService = await import('../../src/modules/inventory/inventory.service.js');
  const orderService = await import('../../src/modules/orders/order.service.js');
  const { recordedJobs } = await import('../../src/jobs/queues.js');
  const { closeKv } = await import('../../src/lib/kv/index.js');

  await connectDatabase(process.env.MONGO_URI);
  // Collections + unique indexes must exist BEFORE concurrent transactions run.
  for (const model of Object.values(mongoose.models)) await model.syncIndexes();

  const app = createApp();
  const request = supertest(app);

  const users = {};
  for (const role of ['ADMIN', 'MANAGER', 'STAFF']) {
    users[role] = await User.create({
      name: `${role} user`,
      email: `${role.toLowerCase()}@test.local`,
      passwordHash: await hashPassword(PASSWORD),
      role,
    });
  }

  const tokens = {};
  for (const role of Object.keys(users)) {
    const res = await request.post('/api/v1/auth/login').send({ email: users[role].email, password: PASSWORD });
    if (res.status !== 200) throw new Error(`login failed for ${role}: ${res.status} ${JSON.stringify(res.body)}`);
    tokens[role] = res.body.accessToken;
  }

  const warehouse = await Warehouse.create({ code: 'TST-01', name: 'Test Warehouse' });

  let skuCounter = 0;
  /** Creates a product and (optionally) receives stock for it. */
  async function createProduct({ unitPrice = 10_000, stock = 0, reorderLevel = 2 } = {}) {
    skuCounter += 1;
    const product = await Product.create({ sku: `SKU-${skuCounter}`, name: `Product ${skuCounter}`, unitPrice, reorderLevel });
    if (stock > 0) {
      await inventoryService.receiveStock({
        productId: product._id,
        warehouseId: warehouse._id,
        quantity: stock,
        actorId: users.ADMIN._id,
      });
    }
    return product;
  }

  async function stockOf(product) {
    const inv = await Inventory.findOne({ product: product._id, warehouse: warehouse._id });
    return { onHand: inv?.onHand ?? 0, reserved: inv?.reserved ?? 0 };
  }

  let keyCounter = 0;
  const newKey = () => `test-key-${Date.now()}-${(keyCounter += 1)}`;

  function placeOrder({ items, key = newKey(), token = tokens.STAFF, customer = { name: 'Test Customer', email: 'c@test.local' } }) {
    return request
      .post('/api/v1/orders')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', key)
      .send({
        warehouseId: String(warehouse._id),
        customer,
        items: items.map(([product, quantity]) => ({ productId: String(product._id), quantity })),
      });
  }

  const auth = (role) => ({ Authorization: `Bearer ${tokens[role]}` });

  async function close() {
    await closeKv();
    await disconnectDatabase();
    await replSet.stop();
  }

  return {
    app,
    request,
    users,
    tokens,
    auth,
    warehouse,
    createProduct,
    stockOf,
    placeOrder,
    newKey,
    recordedJobs,
    models: { User, Product, Warehouse, Inventory, StockMovement, Order, Alert, IdempotencyKey },
    services: { inventory: inventoryService, orders: orderService },
    close,
  };
}
