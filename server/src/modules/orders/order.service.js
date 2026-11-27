import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { Order } from './order.model.js';
import { Product, Warehouse } from '../catalog/product.model.js';
import * as inventory from '../inventory/inventory.service.js';
import * as idempotency from '../idempotency/idempotency.service.js';
import { computeTotals } from './domain/pricing.js';
import { planTransition, allowedActions, ORDER_STATUS, INVENTORY_EFFECT } from './domain/orderStateMachine.js';
import { runInTransaction } from '../../lib/db.js';
import { fingerprint } from '../../lib/hash.js';
import {
  ConflictError,
  ForbiddenError,
  InvalidStateTransitionError,
  NotFoundError,
  UnprocessableError,
} from '../../lib/errors.js';
import { escapeRegex } from '../../lib/schemas.js';
import { invalidate, CacheNamespaces } from '../../lib/cache.js';
import { jobs } from '../../jobs/queues.js';
import { config } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

export const SYSTEM_ACTOR = Object.freeze({ id: null, role: 'SYSTEM', name: 'system' });

function newOrderNumber(now = new Date()) {
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `ORD-${ymd}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

const withActions = (orderJson) => ({ ...orderJson, allowedActions: allowedActions(orderJson.status) });

// ---------------------------------------------------------------------------
// CREATE
// ---------------------------------------------------------------------------

/**
 * Business work for a new order. Runs INSIDE a transaction; every read and write
 * uses `session`, and it performs no external side effects (it may be retried).
 */
async function placeOrder(input, user, session) {
  const warehouse = await Warehouse.findOne({ _id: input.warehouseId, isActive: true }).session(session);
  if (!warehouse) throw new NotFoundError('Warehouse', input.warehouseId);

  const ids = input.items.map((i) => i.productId);
  const products = await Product.find({ _id: { $in: ids }, isActive: true }).session(session);
  const byId = new Map(products.map((p) => [p._id.toString(), p]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) {
    throw new UnprocessableError('Some products do not exist or are inactive', 'PRODUCT_UNAVAILABLE', { productIds: missing });
  }

  // Price comes from the DATABASE, never from the client.
  const { lines, subtotal, tax, total } = computeTotals(
    input.items.map(({ productId, quantity }) => {
      const p = byId.get(productId);
      return { product: p._id, sku: p.sku, name: p.name, unitPrice: p.unitPrice, quantity };
    }),
    config.TAX_RATE_BPS,
  );

  const orderId = new mongoose.Types.ObjectId();
  const lowStock = await inventory.reserveItems(
    {
      items: lines.map((l) => ({ productId: l.product, quantity: l.quantity, sku: l.sku })),
      warehouseId: warehouse._id,
      orderId,
      actorId: user.id,
    },
    session,
  );

  const [order] = await Order.create(
    [
      {
        _id: orderId,
        orderNumber: newOrderNumber(),
        customer: input.customer,
        warehouse: warehouse._id,
        items: lines,
        currency: config.CURRENCY,
        subtotal,
        tax,
        total,
        status: ORDER_STATUS.PENDING,
        statusHistory: [{ from: null, to: ORDER_STATUS.PENDING, action: 'create', by: user.id }],
        expiresAt: new Date(Date.now() + config.ORDER_PAYMENT_TIMEOUT_MINUTES * 60 * 1000),
        notes: input.notes,
        createdBy: user.id,
      },
    ],
    { session },
  );

  return { order, lowStock };
}

/**
 * Full create flow (see docs/order-flow.md for the diagram and failure table):
 *   1. acquire idempotency key (or replay a previous result)
 *   2. ONE transaction: validate -> price -> reserve stock -> insert order -> store response
 *   3. after commit: schedule payment-expiry job, low-stock alerts, cache invalidation
 */
export async function createOrder({ input, user, idempotencyKey }) {
  const lock = await idempotency.begin({
    key: idempotencyKey,
    userId: user.id,
    scope: 'POST /orders',
    requestHash: fingerprint(input),
  });

  if (lock.state === 'REPLAY') {
    return { statusCode: lock.response.statusCode, body: lock.response.body, replayed: true };
  }

  let result;
  try {
    result = await runInTransaction(async (session) => {
      const { order, lowStock } = await placeOrder(input, user, session);
      // Round-trip through JSON so the stored body equals what the client receives.
      const body = JSON.parse(JSON.stringify({ data: withActions(order.toJSON()) }));
      const response = { statusCode: 201, body };
      await idempotency.complete(lock, response, session);
      return { response, orderId: order._id.toString(), lowStock };
    });
  } catch (err) {
    // The transaction rolled back -> nothing was reserved or saved, so it is safe
    // to release the key and let an identical retry execute from scratch.
    await idempotency.abandon(lock).catch((e) => logger.error({ err: e }, 'failed to release idempotency key'));
    throw err;
  }

  // --- Post-commit side effects. Failures here are logged, never surfaced:
  // the order IS placed. The periodic sweeper is the safety net for a lost expiry job.
  await jobs.scheduleOrderExpiry(result.orderId, config.ORDER_PAYMENT_TIMEOUT_MINUTES * 60 * 1000);
  await jobs.enqueueLowStockAlerts(result.lowStock);
  await invalidate(CacheNamespaces.REPORTS);

  return { ...result.response, replayed: false };
}

// ---------------------------------------------------------------------------
// STATE TRANSITIONS
// ---------------------------------------------------------------------------

/**
 * Applies pay / ship / deliver / cancel / expire.
 *
 * Concurrency: the order is read and updated inside a transaction, and the final
 * update is a compare-and-set on the status we read ({_id, status: <old>}).
 * If "pay" and "expire" race, MongoDB detects the write conflict; one commits,
 * the other is retried by withTransaction, re-reads the new status, and either
 * becomes a NOOP or a clean INVALID_STATE_TRANSITION. Stock is released at most once.
 */
export async function transitionOrder({ orderId, action, user, reason, paymentReference }) {
  const outcome = await runInTransaction(async (session) => {
    const order = await Order.findById(orderId).session(session);
    if (!order) throw new NotFoundError('Order', orderId);

    const plan = planTransition(order.status, action);
    if (plan.type === 'INVALID') throw new InvalidStateTransitionError(order.status, action);
    if (plan.type === 'NOOP') return { order, changed: false };

    // --- Business rules that depend on more than the state machine ---
    if (action === 'expire' && (!order.expiresAt || order.expiresAt > new Date())) {
      return { order, changed: false }; // not due yet (e.g. job fired early) -> nothing to do
    }
    if (action === 'pay' && order.expiresAt && order.expiresAt <= new Date()) {
      throw new ConflictError('Payment window has expired for this order', 'ORDER_EXPIRED');
    }
    if (action === 'cancel' && order.status === ORDER_STATUS.CONFIRMED && user.role === 'STAFF') {
      throw new ForbiddenError('Only a manager can cancel a paid order');
    }

    const items = order.items.map((i) => ({ productId: i.product, quantity: i.quantity }));
    const effectArgs = { items, warehouseId: order.warehouse, orderId: order._id, actorId: user.id, reason: reason ?? action };
    if (plan.effect === INVENTORY_EFFECT.RELEASE) await inventory.releaseItems(effectArgs, session);
    if (plan.effect === INVENTORY_EFFECT.SHIP) await inventory.shipItems(effectArgs, session);

    const update = {
      $set: { status: plan.to },
      $push: { statusHistory: { from: order.status, to: plan.to, action, by: user.id, reason } },
    };
    if (action === 'pay') update.$set.payment = { reference: paymentReference, paidAt: new Date() };
    if (order.status === ORDER_STATUS.PENDING) update.$unset = { expiresAt: '' };

    const updated = await Order.findOneAndUpdate({ _id: order._id, status: order.status }, update, { new: true, session });
    if (!updated) throw new ConflictError('Order was modified concurrently, please retry', 'CONCURRENT_MODIFICATION');
    return { order: updated, changed: true, from: order.status };
  });

  if (outcome.changed) {
    if (outcome.from === ORDER_STATUS.PENDING) await jobs.cancelOrderExpiry(orderId);
    await invalidate(CacheNamespaces.REPORTS);
  }
  return withActions(outcome.order.toJSON());
}

/**
 * Safety net run periodically by the worker: finds PENDING orders past their
 * deadline whose delayed job was lost (Redis flush, enqueue failure...).
 */
export async function expireOverdueOrders({ limit = 100 } = {}) {
  const overdue = await Order.find({ status: ORDER_STATUS.PENDING, expiresAt: { $lte: new Date() } }, { _id: 1 })
    .sort({ expiresAt: 1 })
    .limit(limit);

  let expired = 0;
  for (const { _id } of overdue) {
    try {
      const order = await transitionOrder({ orderId: _id, action: 'expire', user: SYSTEM_ACTOR, reason: 'payment timeout' });
      if (order.status === ORDER_STATUS.CANCELLED) expired += 1;
    } catch (err) {
      // One bad order must not stop the sweep of the others.
      logger.error({ err, orderId: String(_id) }, 'failed to expire order');
    }
  }
  return { scanned: overdue.length, expired };
}

// ---------------------------------------------------------------------------
// QUERIES
// ---------------------------------------------------------------------------

export async function listOrders({ page, limit, status, search, from, to }) {
  const filter = {};
  if (status) filter.status = status;
  if (from || to) filter.createdAt = { ...(from && { $gte: from }), ...(to && { $lte: to }) };
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ orderNumber: rx }, { 'customer.email': rx }, { 'customer.name': rx }];
  }
  const [docs, total] = await Promise.all([
    Order.find(filter, { statusHistory: 0 })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('warehouse', 'code name'),
    Order.countDocuments(filter),
  ]);
  return { data: docs.map((d) => withActions(d.toJSON())), meta: { page, limit, total } };
}

export async function getOrder(id) {
  const order = await Order.findById(id)
    .populate('warehouse', 'code name')
    .populate('createdBy', 'name email')
    .populate('statusHistory.by', 'name');
  if (!order) throw new NotFoundError('Order', id);
  return withActions(order.toJSON());
}
