import { Order } from '../orders/order.model.js';
import { Inventory } from '../inventory/inventory.model.js';
import { Product, Warehouse } from '../catalog/product.model.js';
import { Alert } from '../alerts/alert.model.js';
import { ORDER_STATUS } from '../orders/domain/orderStateMachine.js';
import { cached, CacheNamespaces } from '../../lib/cache.js';
import { config } from '../../config/env.js';

/**
 * Reporting runs as MongoDB AGGREGATION PIPELINES: the database groups and sums
 * millions of rows next to the data instead of shipping them to Node.
 * Results are cached for a short TTL and invalidated whenever orders/stock change.
 */
const REVENUE_STATUSES = [ORDER_STATUS.CONFIRMED, ORDER_STATUS.SHIPPED, ORDER_STATUS.DELIVERED];
const TTL = 60;

function defaultRange({ from, to }) {
  const end = to ?? new Date();
  const start = from ?? new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
  return { from: start, to: end };
}

/** Revenue & order count per calendar day in the business time zone. */
export function salesByDay(params) {
  const { from, to } = defaultRange(params);
  return cached(CacheNamespaces.REPORTS, `salesByDay:${from.toISOString()}:${to.toISOString()}`, TTL, () =>
    Order.aggregate([
      // $match first so the { status, createdAt } index is used and fewer docs flow down the pipeline.
      { $match: { status: { $in: REVENUE_STATUSES }, createdAt: { $gte: from, $lte: to } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: config.REPORT_TIMEZONE } },
          revenue: { $sum: '$total' },
          orders: { $sum: 1 },
          units: { $sum: { $sum: '$items.quantity' } },
        },
      },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, date: '$_id', revenue: 1, orders: 1, units: 1, avgOrderValue: { $round: [{ $divide: ['$revenue', '$orders'] }, 0] } } },
    ]),
  );
}

/** Best sellers: $unwind line items, group per product. Uses the snapshot sku/name stored in the order. */
export function topProducts({ limit = 10, ...range }) {
  const { from, to } = defaultRange(range);
  return cached(CacheNamespaces.REPORTS, `topProducts:${limit}:${from.toISOString()}:${to.toISOString()}`, TTL, () =>
    Order.aggregate([
      { $match: { status: { $in: REVENUE_STATUSES }, createdAt: { $gte: from, $lte: to } } },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.product',
          sku: { $last: '$items.sku' },
          name: { $last: '$items.name' },
          unitsSold: { $sum: '$items.quantity' },
          revenue: { $sum: '$items.lineTotal' },
          orders: { $sum: 1 },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: limit },
      { $project: { _id: 0, productId: { $toString: '$_id' }, sku: 1, name: 1, unitsSold: 1, revenue: 1, orders: 1 } },
    ]),
  );
}

/** Stock value per warehouse: join inventory -> product price, multiply, group. */
export function inventoryValuation() {
  return cached(CacheNamespaces.REPORTS, 'inventoryValuation', TTL, () =>
    Inventory.aggregate([
      {
        $lookup: {
          from: Product.collection.name,
          localField: 'product',
          foreignField: '_id',
          as: 'p',
          pipeline: [{ $project: { unitPrice: 1, reorderLevel: 1 } }],
        },
      },
      { $unwind: '$p' },
      {
        $group: {
          _id: '$warehouse',
          skus: { $sum: 1 },
          unitsOnHand: { $sum: '$onHand' },
          unitsReserved: { $sum: '$reserved' },
          stockValue: { $sum: { $multiply: ['$onHand', '$p.unitPrice'] } },
          lowStockSkus: { $sum: { $cond: [{ $lte: [{ $subtract: ['$onHand', '$reserved'] }, '$p.reorderLevel'] }, 1, 0] } },
        },
      },
      { $lookup: { from: Warehouse.collection.name, localField: '_id', foreignField: '_id', as: 'w' } },
      { $unwind: '$w' },
      { $sort: { stockValue: -1 } },
      {
        $project: {
          _id: 0,
          warehouseId: { $toString: '$_id' },
          code: '$w.code',
          name: '$w.name',
          skus: 1,
          unitsOnHand: 1,
          unitsReserved: 1,
          stockValue: 1,
          lowStockSkus: 1,
        },
      },
    ]),
  );
}

/**
 * Dashboard KPIs in ONE round trip using $facet: several sub-pipelines run over
 * the same matched documents.
 */
export function dashboard(range = {}) {
  const { from, to } = defaultRange(range);
  return cached(CacheNamespaces.REPORTS, `dashboard:${from.toISOString().slice(0, 13)}`, TTL, async () => {
    const [facets] = await Order.aggregate([
      { $match: { createdAt: { $gte: from, $lte: to } } },
      {
        $facet: {
          byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
          revenue: [
            { $match: { status: { $in: REVENUE_STATUSES } } },
            { $group: { _id: null, revenue: { $sum: '$total' }, orders: { $sum: 1 } } },
          ],
          recent: [{ $sort: { createdAt: -1 } }, { $limit: 5 }, { $project: { orderNumber: 1, status: 1, total: 1, createdAt: 1, 'customer.name': 1 } }],
        },
      },
    ]);
    const openAlerts = await Alert.countDocuments({ resolved: false });
    const statusCounts = Object.fromEntries(Object.values(ORDER_STATUS).map((s) => [s, 0]));
    facets.byStatus.forEach(({ _id, count }) => {
      statusCounts[_id] = count;
    });
    return {
      range: { from, to },
      statusCounts,
      revenue: facets.revenue[0]?.revenue ?? 0,
      paidOrders: facets.revenue[0]?.orders ?? 0,
      openLowStockAlerts: openAlerts,
      recentOrders: facets.recent.map(({ _id, ...o }) => ({ id: String(_id), ...o })),
    };
  });
}

export async function listAlerts({ includeResolved = false } = {}) {
  return Alert.find(includeResolved ? {} : { resolved: false })
    .sort({ lastTriggeredAt: -1 })
    .limit(100)
    .populate('product', 'sku name')
    .populate('warehouse', 'code name');
}
