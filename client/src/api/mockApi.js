import { ApiError } from './errors.js';
import { planTransition, allowedActions } from '@domain/orderStateMachine.js';
import { computeTotals } from '@domain/pricing.js';

/**
 * DEMO MODE backend that runs entirely in the browser (used on GitHub Pages,
 * which can only host static files). It mirrors the real API's routes, response
 * shapes, error codes and business rules (reservation, idempotency, state
 * machine, RBAC) closely enough for the UI to be identical.
 * It reuses the backend's PURE domain modules, so rules cannot drift.
 * It is NOT the source of truth - the Node API + MongoDB is.
 */

const STORAGE_KEY = 'stockflow-demo-v1';
const SESSION_KEY = 'stockflow-demo-session';
const PAYMENT_TIMEOUT_MS = 15 * 60 * 1000;
const TAX_RATE_BPS = 1800;

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};

let idSeq = 0;
const newId = () => {
  idSeq += 1;
  return (Date.now().toString(16) + idSeq.toString(16).padStart(6, '0') + Math.random().toString(16).slice(2)).slice(0, 24).padEnd(24, '0');
};
const now = () => new Date().toISOString();
const err = (status, code, message, details) => new ApiError(status, { code, message, details, requestId: 'demo' });

function seed() {
  const users = [
    { id: newId(), name: 'Asha Admin', email: 'admin@ims.local', password: 'Admin@12345', role: 'ADMIN', isActive: true },
    { id: newId(), name: 'Manish Manager', email: 'manager@ims.local', password: 'Manager@12345', role: 'MANAGER', isActive: true },
    { id: newId(), name: 'Sara Staff', email: 'staff@ims.local', password: 'Staff@12345', role: 'STAFF', isActive: true },
  ];
  const warehouses = [
    { id: newId(), code: 'BLR-01', name: 'Bengaluru Central', location: 'Bengaluru, KA', isActive: true },
    { id: newId(), code: 'DEL-01', name: 'Delhi North', location: 'New Delhi, DL', isActive: true },
  ];
  const catalog = [
    ['KB-MECH-01', 'Mechanical Keyboard', 'Peripherals', 349900, 10],
    ['MS-WL-02', 'Wireless Mouse', 'Peripherals', 129900, 15],
    ['MN-27-4K', '27" 4K Monitor', 'Displays', 2899900, 5],
    ['HD-USB-C', 'USB-C Hub 7-in-1', 'Accessories', 249900, 20],
    ['LP-STD-AL', 'Aluminium Laptop Stand', 'Accessories', 189900, 8],
    ['HS-ANC-03', 'Noise Cancelling Headset', 'Audio', 799900, 6],
    ['CM-1080P', '1080p Webcam', 'Peripherals', 299900, 10],
    ['SSD-1TB-NV', '1TB NVMe SSD', 'Storage', 699900, 12],
  ];
  const products = catalog.map(([sku, name, category, unitPrice, reorderLevel]) => ({
    id: newId(), sku, name, category, unitPrice, reorderLevel, description: '', isActive: true, createdAt: now(),
  }));
  const inventory = [];
  const movements = [];
  products.forEach((p, i) =>
    warehouses.forEach((w, j) => {
      const onHand = (i + j) % 4 === 0 ? p.reorderLevel + 2 : 40 + i * 7 + j * 5;
      inventory.push({ id: newId(), product: p.id, warehouse: w.id, onHand, reserved: 0 });
      movements.push({ id: newId(), product: p.id, warehouse: w.id, type: 'RECEIPT', onHandDelta: onHand, reservedDelta: 0, reason: 'initial stock', refType: 'MANUAL', createdAt: now() });
    }),
  );
  return { users, warehouses, products, inventory, movements, orders: [], alerts: [], idempotency: {} };
}

export function createMockApi({ storage = globalThis.localStorage ?? memoryStorage(), session = globalThis.sessionStorage ?? memoryStorage(), latencyMs = 150 } = {}) {
  let db;
  try {
    db = JSON.parse(storage.getItem(STORAGE_KEY)) || seed();
  } catch {
    db = seed();
  }
  const save = () => storage.setItem(STORAGE_KEY, JSON.stringify(db));
  save();

  let currentUser = null;
  try {
    currentUser = JSON.parse(session.getItem(SESSION_KEY));
  } catch {
    currentUser = null;
  }

  // ---------- helpers ----------
  const publicUser = ({ password, ...u }) => u;
  const byId = (list, id) => list.find((x) => x.id === id);
  const requireRole = (...roles) => {
    if (!currentUser) throw err(401, 'UNAUTHORIZED', 'Authentication required');
    if (roles.length && !roles.includes(currentUser.role)) throw err(403, 'FORBIDDEN', 'You do not have permission to perform this action');
  };
  const paginate = (rows, q) => {
    const page = Number(q.page || 1);
    const limit = Math.min(Number(q.limit || 20), 100);
    return { data: rows.slice((page - 1) * limit, page * limit), meta: { page, limit, total: rows.length } };
  };
  const invRow = (productId, warehouseId) => db.inventory.find((r) => r.product === productId && r.warehouse === warehouseId);
  const move = (m) => db.movements.unshift({ id: newId(), createdAt: now(), actor: currentUser?.id, ...m });
  const orderView = (o) => ({ ...o, warehouse: byId(db.warehouses, o.warehouse), allowedActions: allowedActions(o.status) });

  function raiseLowStock(productId, warehouseId) {
    const row = invRow(productId, warehouseId);
    const p = byId(db.products, productId);
    const available = row.onHand - row.reserved;
    const open = db.alerts.find((a) => a.product === productId && a.warehouse === warehouseId && !a.resolved);
    if (available <= p.reorderLevel) {
      if (open) Object.assign(open, { available, lastTriggeredAt: now() });
      else db.alerts.unshift({ id: newId(), type: 'LOW_STOCK', product: productId, warehouse: warehouseId, available, reorderLevel: p.reorderLevel, resolved: false, lastTriggeredAt: now() });
    } else if (open) {
      Object.assign(open, { resolved: true, resolvedAt: now() });
    }
  }

  /** Simulates the background worker: expire unpaid orders whose window has passed. */
  function runSweeper() {
    const t = Date.now();
    db.orders
      .filter((o) => o.status === 'PENDING' && new Date(o.expiresAt).getTime() <= t)
      .forEach((o) => applyTransition(o, 'expire', 'payment timeout', { system: true }));
  }

  function applyTransition(order, action, reason, { system = false, paymentReference } = {}) {
    const plan = planTransition(order.status, action);
    if (plan.type === 'INVALID') throw err(409, 'INVALID_STATE_TRANSITION', `Cannot '${action}' an order in status ${order.status}`);
    if (plan.type === 'NOOP') return order;
    if (action === 'pay' && order.expiresAt && new Date(order.expiresAt) <= new Date()) throw err(409, 'ORDER_EXPIRED', 'Payment window has expired for this order');
    if (action === 'cancel' && order.status === 'CONFIRMED' && currentUser?.role === 'STAFF' && !system) throw err(403, 'FORBIDDEN', 'Only a manager can cancel a paid order');

    order.items.forEach((it) => {
      const row = invRow(it.product, order.warehouse);
      if (plan.effect === 'RELEASE') {
        row.reserved -= it.quantity;
        move({ product: it.product, warehouse: order.warehouse, type: 'RELEASE', onHandDelta: 0, reservedDelta: -it.quantity, refType: 'ORDER', refId: order.id, reason: reason || action });
      }
      if (plan.effect === 'SHIP') {
        row.reserved -= it.quantity;
        row.onHand -= it.quantity;
        move({ product: it.product, warehouse: order.warehouse, type: 'SHIPMENT', onHandDelta: -it.quantity, reservedDelta: -it.quantity, refType: 'ORDER', refId: order.id });
      }
    });
    order.statusHistory.push({ from: order.status, to: plan.to, action, at: now(), by: system ? null : { name: currentUser.name }, reason });
    if (order.status === 'PENDING') delete order.expiresAt;
    if (action === 'pay') order.payment = { reference: paymentReference, paidAt: now() };
    order.status = plan.to;
    order.updatedAt = now();
    return order;
  }

  // ---------- routes ----------
  const routes = [
    ['GET', '/auth/me', () => (requireRole(), { user: currentUser })],

    ['GET', '/products', (_, q) => {
      requireRole();
      const s = (q.search || '').toLowerCase();
      const rows = db.products.filter((p) => (q.includeInactive === 'true' || p.isActive) && (!s || p.sku.toLowerCase().includes(s) || p.name.toLowerCase().includes(s)));
      return paginate(rows, q);
    }],
    ['POST', '/products', (_, __, b) => {
      requireRole('ADMIN', 'MANAGER');
      if (!b.sku || !b.name || !Number.isInteger(b.unitPrice)) throw err(400, 'VALIDATION_ERROR', 'sku, name and an integer unitPrice are required');
      if (db.products.some((p) => p.sku === b.sku.toUpperCase())) throw err(409, 'DUPLICATE', 'A record with the same unique value already exists');
      const p = { id: newId(), description: '', category: 'General', reorderLevel: 10, ...b, sku: b.sku.toUpperCase(), isActive: true, createdAt: now() };
      db.products.unshift(p);
      return { data: p };
    }],
    ['PATCH', '/products/:id', ([id], _, b) => {
      requireRole('ADMIN', 'MANAGER');
      const p = byId(db.products, id);
      if (!p) throw err(404, 'NOT_FOUND', 'Product not found');
      Object.assign(p, b);
      return { data: p };
    }],
    ['GET', '/warehouses', () => (requireRole(), { data: db.warehouses })],

    ['GET', '/inventory', (_, q) => {
      requireRole();
      const s = (q.search || '').toLowerCase();
      const rows = db.inventory
        .filter((r) => !q.warehouseId || r.warehouse === q.warehouseId)
        .map((r) => {
          const product = byId(db.products, r.product);
          const available = r.onHand - r.reserved;
          return { ...r, product, warehouse: byId(db.warehouses, r.warehouse), available, isLowStock: available <= product.reorderLevel };
        })
        .filter((r) => (q.lowStockOnly !== 'true' || r.isLowStock) && (!s || r.product.sku.toLowerCase().includes(s) || r.product.name.toLowerCase().includes(s)))
        .sort((a, b) => a.product.sku.localeCompare(b.product.sku) || a.warehouse.code.localeCompare(b.warehouse.code));
      return paginate(rows, q);
    }],
    ['GET', '/inventory/movements', (_, q) => {
      requireRole();
      const rows = db.movements
        .filter((m) => (!q.productId || m.product === q.productId) && (!q.type || m.type === q.type))
        .map((m) => ({ ...m, product: byId(db.products, m.product), warehouse: byId(db.warehouses, m.warehouse), actor: m.actor ? publicUser(byId(db.users, m.actor) || {}) : null }));
      return paginate(rows, q);
    }],
    ['POST', '/inventory/receive', (_, __, b) => {
      requireRole();
      if (!Number.isInteger(b.quantity) || b.quantity < 1) throw err(400, 'VALIDATION_ERROR', 'quantity must be a positive integer');
      let row = invRow(b.productId, b.warehouseId);
      if (!row) db.inventory.push((row = { id: newId(), product: b.productId, warehouse: b.warehouseId, onHand: 0, reserved: 0 }));
      row.onHand += b.quantity;
      move({ product: b.productId, warehouse: b.warehouseId, type: 'RECEIPT', onHandDelta: b.quantity, reservedDelta: 0, refType: 'MANUAL', reason: b.reason });
      raiseLowStock(b.productId, b.warehouseId);
      return { data: row };
    }],
    ['POST', '/inventory/adjust', (_, __, b) => {
      requireRole('ADMIN', 'MANAGER');
      const row = invRow(b.productId, b.warehouseId);
      if (!row) throw err(404, 'NOT_FOUND', 'Inventory record not found');
      if (row.onHand + b.delta < row.reserved) throw err(409, 'INSUFFICIENT_STOCK', 'Insufficient stock for one or more items', [{ requestedDelta: b.delta, onHand: row.onHand, reserved: row.reserved }]);
      row.onHand += b.delta;
      move({ product: b.productId, warehouse: b.warehouseId, type: 'ADJUSTMENT', onHandDelta: b.delta, reservedDelta: 0, refType: 'MANUAL', reason: b.reason });
      raiseLowStock(b.productId, b.warehouseId);
      return { data: row };
    }],

    ['GET', '/orders', (_, q) => {
      requireRole();
      const s = (q.search || '').toLowerCase();
      const rows = db.orders
        .filter((o) => (!q.status || o.status === q.status) && (!s || o.orderNumber.toLowerCase().includes(s) || o.customer.email.includes(s) || o.customer.name.toLowerCase().includes(s)))
        .map(orderView);
      return paginate(rows, q);
    }],
    ['GET', '/orders/:id', ([id]) => {
      requireRole();
      const o = byId(db.orders, id);
      if (!o) throw err(404, 'NOT_FOUND', 'Order not found');
      return { data: orderView(o) };
    }],
    ['POST', '/orders', (_, __, b, headers) => {
      requireRole();
      const key = headers['Idempotency-Key'];
      if (!key) throw err(400, 'VALIDATION_ERROR', 'Idempotency-Key header is required');
      const scoped = `${currentUser.id}:${key}`;
      const hash = JSON.stringify(b);
      const previous = db.idempotency[scoped];
      if (previous) {
        if (previous.hash !== hash) throw err(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request body');
        return { data: orderView(byId(db.orders, previous.orderId)), replayed: true };
      }
      if (!b.items?.length) throw err(400, 'VALIDATION_ERROR', 'at least one item is required');

      // "Transaction": validate everything first, then mutate - all or nothing.
      const lines = b.items.map(({ productId, quantity }) => {
        const p = byId(db.products, productId);
        if (!p || !p.isActive) throw err(422, 'PRODUCT_UNAVAILABLE', 'Some products do not exist or are inactive', { productIds: [productId] });
        const row = invRow(productId, b.warehouseId);
        const available = row ? row.onHand - row.reserved : 0;
        if (available < quantity) throw err(409, 'INSUFFICIENT_STOCK', 'Insufficient stock for one or more items', [{ productId, sku: p.sku, requested: quantity, available }]);
        return { product: p.id, sku: p.sku, name: p.name, unitPrice: p.unitPrice, quantity };
      });
      const totals = computeTotals(lines, TAX_RATE_BPS);
      const order = {
        id: newId(),
        orderNumber: `ORD-${now().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(16).slice(2, 10).toUpperCase()}`,
        customer: b.customer,
        warehouse: b.warehouseId,
        items: totals.lines,
        currency: 'INR',
        subtotal: totals.subtotal,
        tax: totals.tax,
        total: totals.total,
        status: 'PENDING',
        statusHistory: [{ from: null, to: 'PENDING', action: 'create', at: now(), by: { name: currentUser.name } }],
        expiresAt: new Date(Date.now() + PAYMENT_TIMEOUT_MS).toISOString(),
        notes: b.notes,
        createdBy: { name: currentUser.name },
        createdAt: now(),
      };
      lines.forEach((l) => {
        invRow(l.product, b.warehouseId).reserved += l.quantity;
        move({ product: l.product, warehouse: b.warehouseId, type: 'RESERVATION', onHandDelta: 0, reservedDelta: l.quantity, refType: 'ORDER', refId: order.id });
        raiseLowStock(l.product, b.warehouseId);
      });
      db.orders.unshift(order);
      db.idempotency[scoped] = { hash, orderId: order.id };
      return { data: orderView(order), replayed: false };
    }],
    ['POST', '/orders/:id/:action', ([id, action], _, b) => {
      requireRole();
      if (!['pay', 'ship', 'deliver', 'cancel'].includes(action)) throw err(404, 'NOT_FOUND', 'Unknown action');
      const o = byId(db.orders, id);
      if (!o) throw err(404, 'NOT_FOUND', 'Order not found');
      applyTransition(o, action, b.reason, { paymentReference: b.paymentReference });
      return { data: orderView(o) };
    }],

    ['GET', '/reports/dashboard', () => {
      requireRole();
      const statusCounts = { PENDING: 0, CONFIRMED: 0, SHIPPED: 0, DELIVERED: 0, CANCELLED: 0 };
      db.orders.forEach((o) => {
        statusCounts[o.status] += 1;
      });
      const paid = db.orders.filter((o) => ['CONFIRMED', 'SHIPPED', 'DELIVERED'].includes(o.status));
      return {
        data: {
          statusCounts,
          revenue: paid.reduce((s, o) => s + o.total, 0),
          paidOrders: paid.length,
          openLowStockAlerts: db.alerts.filter((a) => !a.resolved).length,
          recentOrders: db.orders.slice(0, 5),
        },
      };
    }],
    ['GET', '/reports/alerts', () => {
      requireRole();
      return { data: db.alerts.filter((a) => !a.resolved).map((a) => ({ ...a, product: byId(db.products, a.product), warehouse: byId(db.warehouses, a.warehouse) })) };
    }],
    ['GET', '/reports/sales-by-day', () => {
      requireRole('ADMIN', 'MANAGER');
      const days = {};
      db.orders
        .filter((o) => ['CONFIRMED', 'SHIPPED', 'DELIVERED'].includes(o.status))
        .forEach((o) => {
          const d = o.createdAt.slice(0, 10);
          days[d] ??= { date: d, revenue: 0, orders: 0, units: 0 };
          days[d].revenue += o.total;
          days[d].orders += 1;
          days[d].units += o.items.reduce((s, i) => s + i.quantity, 0);
        });
      return { data: Object.values(days).sort((a, b) => a.date.localeCompare(b.date)) };
    }],
    ['GET', '/reports/top-products', () => {
      requireRole('ADMIN', 'MANAGER');
      const agg = {};
      db.orders
        .filter((o) => ['CONFIRMED', 'SHIPPED', 'DELIVERED'].includes(o.status))
        .flatMap((o) => o.items)
        .forEach((i) => {
          agg[i.product] ??= { productId: i.product, sku: i.sku, name: i.name, unitsSold: 0, revenue: 0, orders: 0 };
          agg[i.product].unitsSold += i.quantity;
          agg[i.product].revenue += i.lineTotal;
          agg[i.product].orders += 1;
        });
      return { data: Object.values(agg).sort((a, b) => b.revenue - a.revenue).slice(0, 10) };
    }],
    ['GET', '/reports/inventory-valuation', () => {
      requireRole('ADMIN', 'MANAGER');
      return {
        data: db.warehouses.map((w) => {
          const rows = db.inventory.filter((r) => r.warehouse === w.id);
          return {
            warehouseId: w.id, code: w.code, name: w.name, skus: rows.length,
            unitsOnHand: rows.reduce((s, r) => s + r.onHand, 0),
            unitsReserved: rows.reduce((s, r) => s + r.reserved, 0),
            stockValue: rows.reduce((s, r) => s + r.onHand * byId(db.products, r.product).unitPrice, 0),
            lowStockSkus: rows.filter((r) => r.onHand - r.reserved <= byId(db.products, r.product).reorderLevel).length,
          };
        }),
      };
    }],

    ['GET', '/users', (_, q) => (requireRole('ADMIN'), paginate(db.users.map(publicUser), q))],
    ['POST', '/users', (_, __, b) => {
      requireRole('ADMIN');
      if (db.users.some((u) => u.email === b.email?.toLowerCase())) throw err(409, 'EMAIL_TAKEN', 'Email already in use');
      const u = { id: newId(), isActive: true, role: 'STAFF', ...b, email: b.email.toLowerCase(), createdAt: now() };
      db.users.push(u);
      return { data: publicUser(u) };
    }],
    ['PATCH', '/users/:id', ([id], _, b) => {
      requireRole('ADMIN');
      const u = byId(db.users, id);
      if (!u) throw err(404, 'NOT_FOUND', 'User not found');
      if (u.id === currentUser.id && (b.isActive === false || b.role)) throw err(409, 'SELF_MODIFICATION', 'You cannot disable or change the role of your own account');
      Object.assign(u, b);
      return { data: publicUser(u) };
    }],
  ].map(([method, pattern, handler]) => ({
    method,
    handler,
    regex: new RegExp(`^${pattern.replace(/:[a-z]+/g, '([^/]+)')}$`),
  }));

  const delay = () => new Promise((r) => setTimeout(r, latencyMs));

  return {
    mode: 'demo',
    async request(method, path, { query = {}, body = {}, headers = {} } = {}) {
      await delay();
      runSweeper();
      for (const r of routes) {
        const m = r.method === method && path.match(r.regex);
        if (m) {
          // Work on a copy; commit only if the handler succeeds (all-or-nothing like a transaction).
          const snapshot = JSON.stringify(db);
          try {
            const result = r.handler(m.slice(1), query, body, headers);
            save();
            return structuredClone(result);
          } catch (e) {
            db = JSON.parse(snapshot);
            throw e;
          }
        }
      }
      throw err(404, 'NOT_FOUND', `Route ${method} ${path} not found`);
    },
    async login(email, password) {
      await delay();
      const u = db.users.find((x) => x.email === String(email).toLowerCase());
      if (!u || u.password !== password || !u.isActive) throw err(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      currentUser = publicUser(u);
      session.setItem(SESSION_KEY, JSON.stringify(currentUser));
      return { accessToken: 'demo-token', user: currentUser };
    },
    async restoreSession() {
      if (!currentUser) throw err(401, 'INVALID_REFRESH_TOKEN', 'No session');
      return { accessToken: 'demo-token', user: currentUser };
    },
    async logout() {
      currentUser = null;
      session.removeItem(SESSION_KEY);
    },
    reset() {
      db = seed();
      save();
    },
  };
}
