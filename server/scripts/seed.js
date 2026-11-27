/**
 * Idempotent seed: safe to run many times (upserts by natural keys, stock only
 * received once per product/warehouse).  npm run seed
 */
import { connectDatabase, disconnectDatabase } from '../src/lib/db.js';
import { User } from '../src/modules/users/user.model.js';
import { Product, Warehouse } from '../src/modules/catalog/product.model.js';
import { Inventory } from '../src/modules/inventory/inventory.model.js';
import { hashPassword } from '../src/modules/auth/auth.service.js';
import { receiveStock } from '../src/modules/inventory/inventory.service.js';
import { closeKv } from '../src/lib/kv/index.js';
import { closeQueues } from '../src/jobs/queues.js';

const USERS = [
  { name: 'Asha Admin', email: 'admin@ims.local', password: 'Admin@12345', role: 'ADMIN' },
  { name: 'Manish Manager', email: 'manager@ims.local', password: 'Manager@12345', role: 'MANAGER' },
  { name: 'Sara Staff', email: 'staff@ims.local', password: 'Staff@12345', role: 'STAFF' },
];

const WAREHOUSES = [
  { code: 'BLR-01', name: 'Bengaluru Central', location: 'Bengaluru, KA' },
  { code: 'DEL-01', name: 'Delhi North', location: 'New Delhi, DL' },
];

// unitPrice in paise (₹1 = 100)
const PRODUCTS = [
  { sku: 'KB-MECH-01', name: 'Mechanical Keyboard', category: 'Peripherals', unitPrice: 349900, reorderLevel: 10 },
  { sku: 'MS-WL-02', name: 'Wireless Mouse', category: 'Peripherals', unitPrice: 129900, reorderLevel: 15 },
  { sku: 'MN-27-4K', name: '27" 4K Monitor', category: 'Displays', unitPrice: 2899900, reorderLevel: 5 },
  { sku: 'HD-USB-C', name: 'USB-C Hub 7-in-1', category: 'Accessories', unitPrice: 249900, reorderLevel: 20 },
  { sku: 'LP-STD-AL', name: 'Aluminium Laptop Stand', category: 'Accessories', unitPrice: 189900, reorderLevel: 8 },
  { sku: 'HS-ANC-03', name: 'Noise Cancelling Headset', category: 'Audio', unitPrice: 799900, reorderLevel: 6 },
  { sku: 'CM-1080P', name: '1080p Webcam', category: 'Peripherals', unitPrice: 299900, reorderLevel: 10 },
  { sku: 'SSD-1TB-NV', name: '1TB NVMe SSD', category: 'Storage', unitPrice: 699900, reorderLevel: 12 },
];

await connectDatabase();

const admin = { _id: null };
for (const { password, ...u } of USERS) {
  const doc = await User.findOneAndUpdate(
    { email: u.email },
    { $setOnInsert: { ...u, passwordHash: await hashPassword(password) } },
    { upsert: true, new: true },
  );
  if (u.role === 'ADMIN') admin._id = doc._id;
}

const warehouses = [];
for (const w of WAREHOUSES) warehouses.push(await Warehouse.findOneAndUpdate({ code: w.code }, { $setOnInsert: w }, { upsert: true, new: true }));

const products = [];
for (const p of PRODUCTS) products.push(await Product.findOneAndUpdate({ sku: p.sku }, { $setOnInsert: p }, { upsert: true, new: true }));

let received = 0;
for (const [i, product] of products.entries()) {
  for (const [j, warehouse] of warehouses.entries()) {
    if (await Inventory.exists({ product: product._id, warehouse: warehouse._id })) continue;
    // A few SKUs start close to their reorder level so the low-stock flow is visible.
    const quantity = (i + j) % 4 === 0 ? product.reorderLevel + 2 : 40 + i * 7 + j * 5;
    await receiveStock({ productId: product._id, warehouseId: warehouse._id, quantity, reason: 'initial stock', actorId: admin._id });
    received += 1;
  }
}

console.log(`Seed complete: ${USERS.length} users, ${warehouses.length} warehouses, ${products.length} products, ${received} stock receipts`);
console.log('Logins:', USERS.map((u) => `${u.email} / ${u.password}`).join('  |  '));

await closeQueues();
await closeKv();
await disconnectDatabase();
