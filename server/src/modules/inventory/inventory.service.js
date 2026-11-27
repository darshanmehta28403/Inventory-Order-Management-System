import mongoose from 'mongoose';
import { Inventory, StockMovement, MOVEMENT_TYPES } from './inventory.model.js';
import { Product, Warehouse } from '../catalog/product.model.js';
import { Alert } from '../alerts/alert.model.js';
import { runInTransaction } from '../../lib/db.js';
import { AppError, InsufficientStockError, NotFoundError, ValidationError } from '../../lib/errors.js';
import { escapeRegex } from '../../lib/schemas.js';
import { invalidate, CacheNamespaces } from '../../lib/cache.js';
import { jobs } from '../../jobs/queues.js';

const oid = (id) => new mongoose.Types.ObjectId(String(id));

/**
 * CONCURRENCY STRATEGY
 * --------------------
 * Never "read stock, check in JS, then write" - two requests could both read
 * available=1 and both sell it (lost update / race condition).
 * Instead the CHECK and the WRITE are a single atomic MongoDB operation:
 *
 *   updateOne({ _id, <available >= qty> }, { $inc: { reserved: qty } })
 *
 * MongoDB applies it under a document-level lock: if the condition is false
 * nothing is written and matchedCount === 0. Inside a transaction a competing
 * write to the same document causes a WriteConflict, which withTransaction()
 * retries automatically, re-evaluating the condition against fresh data.
 */

const availableAtLeast = (qty) => ({ $expr: { $gte: [{ $subtract: ['$onHand', '$reserved'] }, qty] } });

async function assertActiveProductAndWarehouse(productId, warehouseId, session) {
  // Sequential on purpose: operations inside one transaction/session must not run in parallel.
  const product = await Product.findById(productId).session(session);
  const warehouse = await Warehouse.findById(warehouseId).session(session);
  if (!product || !product.isActive) throw new NotFoundError('Product', productId);
  if (!warehouse || !warehouse.isActive) throw new NotFoundError('Warehouse', warehouseId);
  return { product, warehouse };
}

function movement(type, { productId, warehouseId, onHandDelta = 0, reservedDelta = 0, refType, refId, actorId, reason }) {
  return {
    product: productId,
    warehouse: warehouseId,
    type,
    onHandDelta,
    reservedDelta,
    refType,
    refId,
    actor: actorId,
    reason,
  };
}

/** Builds low-stock alert payloads for documents whose available stock is at/below the reorder level. */
async function detectLowStock(entries, session) {
  if (!entries.length) return [];
  const products = await Product.find({ _id: { $in: entries.map((e) => e.productId) } }, { reorderLevel: 1 }).session(session);
  const levels = new Map(products.map((p) => [p._id.toString(), p.reorderLevel]));
  return entries
    .filter((e) => e.available <= (levels.get(String(e.productId)) ?? 0))
    .map((e) => ({
      productId: String(e.productId),
      warehouseId: String(e.warehouseId),
      available: e.available,
      reorderLevel: levels.get(String(e.productId)),
    }));
}

// ---------------------------------------------------------------------------
// Manual stock operations (each runs in its own transaction)
// ---------------------------------------------------------------------------

export async function receiveStock({ productId, warehouseId, quantity, reason, actorId }) {
  const inventory = await runInTransaction(async (session) => {
    const { product } = await assertActiveProductAndWarehouse(productId, warehouseId, session);

    // Upsert on the unique (product, warehouse) index. MongoDB (4.2+) retries an
    // upsert internally if two concurrent upserts race on the same unique key.
    const inv = await Inventory.findOneAndUpdate(
      { product: productId, warehouse: warehouseId },
      // setDefaultsOnInsert:false - otherwise Mongoose would add $setOnInsert {onHand:0}, conflicting with $inc.
      { $inc: { onHand: quantity }, $setOnInsert: { reserved: 0 } },
      { upsert: true, new: true, session, setDefaultsOnInsert: false },
    );

    await StockMovement.create(
      [movement(MOVEMENT_TYPES.RECEIPT, { productId, warehouseId, onHandDelta: quantity, refType: 'MANUAL', actorId, reason })],
      { session },
    );

    if (inv.available > product.reorderLevel) {
      await Alert.updateMany(
        { product: productId, warehouse: warehouseId, resolved: false },
        { $set: { resolved: true, resolvedAt: new Date() } },
        { session },
      );
    }
    return inv;
  });
  await invalidate(CacheNamespaces.REPORTS);
  return inventory.toJSON();
}

/** Stock-count correction. A negative delta may never push onHand below what is already reserved. */
export async function adjustStock({ productId, warehouseId, delta, reason, actorId }) {
  if (delta === 0) throw new ValidationError('delta must not be 0');

  const { inventory, lowStock } = await runInTransaction(async (session) => {
    await assertActiveProductAndWarehouse(productId, warehouseId, session);

    const inv = await Inventory.findOneAndUpdate(
      {
        product: productId,
        warehouse: warehouseId,
        $expr: { $gte: [{ $add: ['$onHand', delta] }, '$reserved'] },
      },
      { $inc: { onHand: delta } },
      { new: true, session },
    );

    if (!inv) {
      const current = await Inventory.findOne({ product: productId, warehouse: warehouseId }).session(session);
      if (!current) throw new NotFoundError('Inventory record');
      throw new InsufficientStockError([
        { productId, requestedDelta: delta, onHand: current.onHand, reserved: current.reserved },
      ]);
    }

    await StockMovement.create(
      [movement(MOVEMENT_TYPES.ADJUSTMENT, { productId, warehouseId, onHandDelta: delta, refType: 'MANUAL', actorId, reason })],
      { session },
    );

    const low = delta < 0 ? await detectLowStock([{ productId, warehouseId, available: inv.available }], session) : [];
    return { inventory: inv, lowStock: low };
  });

  // Side effects strictly AFTER commit (the transaction callback may be retried).
  await jobs.enqueueLowStockAlerts(lowStock);
  await invalidate(CacheNamespaces.REPORTS);
  return inventory.toJSON();
}

// ---------------------------------------------------------------------------
// Order-driven operations. They take the caller's session and MUST be called
// inside the caller's transaction, so stock + order + ledger commit together.
// ---------------------------------------------------------------------------

/**
 * Reserve every line or none. Lines are processed in a deterministic order
 * (by product id) so concurrent orders touch documents in the same sequence,
 * which reduces write-conflict retries.
 * Returns low-stock alert payloads to be enqueued after commit.
 */
export async function reserveItems({ items, warehouseId, orderId, actorId }, session) {
  const sorted = [...items].sort((a, b) => String(a.productId).localeCompare(String(b.productId)));
  const touched = [];

  for (const { productId, quantity, sku } of sorted) {
    const inv = await Inventory.findOneAndUpdate(
      { product: productId, warehouse: warehouseId, ...availableAtLeast(quantity) },
      { $inc: { reserved: quantity } },
      { new: true, session },
    );

    if (!inv) {
      // Throwing aborts the whole transaction: reservations made for earlier
      // lines in this loop are rolled back too. No partial orders, ever.
      const current = await Inventory.findOne({ product: productId, warehouse: warehouseId }).session(session);
      throw new InsufficientStockError([
        { productId: String(productId), sku, requested: quantity, available: current ? current.onHand - current.reserved : 0 },
      ]);
    }
    touched.push({ productId, warehouseId, available: inv.available });
  }

  await StockMovement.insertMany(
    sorted.map(({ productId, quantity }) =>
      movement(MOVEMENT_TYPES.RESERVATION, { productId, warehouseId, reservedDelta: quantity, refType: 'ORDER', refId: orderId, actorId }),
    ),
    { session },
  );

  return detectLowStock(touched, session);
}

/** Give reserved units back (order cancelled or expired). */
export async function releaseItems({ items, warehouseId, orderId, actorId, reason }, session) {
  for (const { productId, quantity } of items) {
    const res = await Inventory.updateOne(
      { product: productId, warehouse: warehouseId, reserved: { $gte: quantity } },
      { $inc: { reserved: -quantity } },
      { session },
    );
    if (res.matchedCount === 0) {
      // Should be impossible if every path goes through this service; fail loudly, roll back.
      throw new AppError('Inventory invariant violated while releasing reservation', {
        status: 500,
        code: 'INVENTORY_INVARIANT_VIOLATION',
        details: { productId: String(productId), orderId: String(orderId) },
      });
    }
  }
  await StockMovement.insertMany(
    items.map(({ productId, quantity }) =>
      movement(MOVEMENT_TYPES.RELEASE, { productId, warehouseId, reservedDelta: -quantity, refType: 'ORDER', refId: orderId, actorId, reason }),
    ),
    { session },
  );
}

/** Goods leave the building: reserved units become shipped units. */
export async function shipItems({ items, warehouseId, orderId, actorId }, session) {
  for (const { productId, quantity } of items) {
    const res = await Inventory.updateOne(
      { product: productId, warehouse: warehouseId, reserved: { $gte: quantity }, onHand: { $gte: quantity } },
      { $inc: { reserved: -quantity, onHand: -quantity } },
      { session },
    );
    if (res.matchedCount === 0) {
      throw new AppError('Inventory invariant violated while shipping', {
        status: 500,
        code: 'INVENTORY_INVARIANT_VIOLATION',
        details: { productId: String(productId), orderId: String(orderId) },
      });
    }
  }
  await StockMovement.insertMany(
    items.map(({ productId, quantity }) =>
      movement(MOVEMENT_TYPES.SHIPMENT, {
        productId,
        warehouseId,
        onHandDelta: -quantity,
        reservedDelta: -quantity,
        refType: 'ORDER',
        refId: orderId,
        actorId,
      }),
    ),
    { session },
  );
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Stock list joined with product + warehouse, with computed `available` and `isLowStock`. */
export async function listInventory({ page, limit, warehouseId, lowStockOnly, search }) {
  const pipeline = [
    { $match: warehouseId ? { warehouse: oid(warehouseId) } : {} },
    {
      $lookup: {
        from: Product.collection.name,
        localField: 'product',
        foreignField: '_id',
        as: 'product',
        pipeline: [{ $project: { sku: 1, name: 1, category: 1, unitPrice: 1, reorderLevel: 1, isActive: 1 } }],
      },
    },
    { $unwind: '$product' },
    {
      $lookup: {
        from: Warehouse.collection.name,
        localField: 'warehouse',
        foreignField: '_id',
        as: 'warehouse',
        pipeline: [{ $project: { code: 1, name: 1 } }],
      },
    },
    { $unwind: '$warehouse' },
    { $addFields: { available: { $subtract: ['$onHand', '$reserved'] } } },
    { $addFields: { isLowStock: { $lte: ['$available', '$product.reorderLevel'] } } },
  ];

  if (lowStockOnly) pipeline.push({ $match: { isLowStock: true } });
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    pipeline.push({ $match: { $or: [{ 'product.sku': rx }, { 'product.name': rx }] } });
  }

  pipeline.push(
    { $sort: { 'product.sku': 1, 'warehouse.code': 1 } },
    {
      $facet: {
        data: [{ $skip: (page - 1) * limit }, { $limit: limit }],
        total: [{ $count: 'count' }],
      },
    },
  );

  const [result] = await Inventory.aggregate(pipeline);
  const data = result.data.map(({ _id, __v, ...rest }) => ({
    id: String(_id),
    ...rest,
    product: { ...rest.product, id: String(rest.product._id), _id: undefined },
    warehouse: { ...rest.warehouse, id: String(rest.warehouse._id), _id: undefined },
  }));
  return { data, meta: { page, limit, total: result.total[0]?.count ?? 0 } };
}

export async function listMovements({ page, limit, productId, warehouseId, type }) {
  const filter = {};
  if (productId) filter.product = productId;
  if (warehouseId) filter.warehouse = warehouseId;
  if (type) filter.type = type;
  const [data, total] = await Promise.all([
    StockMovement.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('product', 'sku name')
      .populate('warehouse', 'code name')
      .populate('actor', 'name'),
    StockMovement.countDocuments(filter),
  ]);
  return { data, meta: { page, limit, total } };
}
