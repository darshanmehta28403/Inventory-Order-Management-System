import { transitionOrder, expireOverdueOrders, SYSTEM_ACTOR } from '../modules/orders/order.service.js';
import { Alert } from '../modules/alerts/alert.model.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/**
 * Job processors. Every processor is IDEMPOTENT, because BullMQ guarantees
 * at-least-once delivery: a job can run twice (worker crash after doing the
 * work but before acking, stalled-job recovery, retries).
 */

/** Cancels an unpaid order and releases its stock. Running it twice is a NOOP. */
export async function expireOrder(job) {
  const { orderId } = job.data;
  try {
    const order = await transitionOrder({ orderId, action: 'expire', user: SYSTEM_ACTOR, reason: 'payment timeout' });
    return { orderId, status: order.status };
  } catch (err) {
    // Business "errors" (already shipped, deleted...) mean there is nothing to do: don't retry.
    if (err instanceof AppError && err.status < 500) {
      logger.info({ orderId, code: err.code }, 'expire job skipped');
      return { orderId, skipped: err.code };
    }
    throw err; // infrastructure error -> BullMQ retries with exponential backoff
  }
}

export async function sweepExpiredOrders() {
  const result = await expireOverdueOrders({ limit: 200 });
  if (result.expired) logger.info(result, 'sweeper expired overdue orders');
  return result;
}

/**
 * Upsert guarded by a partial unique index -> one open alert per product/warehouse.
 * Here is where an email / Slack notification would be sent.
 */
export async function lowStockAlert(job) {
  const { productId, warehouseId, available, reorderLevel } = job.data;
  try {
    await Alert.updateOne(
      { product: productId, warehouse: warehouseId, type: 'LOW_STOCK', resolved: false },
      { $set: { available, reorderLevel, lastTriggeredAt: new Date() } },
      { upsert: true },
    );
  } catch (err) {
    // Two concurrent upserts can both miss and race on the unique index: the loser just updates.
    if (err?.code !== 11000) throw err;
    await Alert.updateOne(
      { product: productId, warehouse: warehouseId, type: 'LOW_STOCK', resolved: false },
      { $set: { available, reorderLevel, lastTriggeredAt: new Date() } },
    );
  }
  logger.warn({ productId, warehouseId, available, reorderLevel }, 'LOW STOCK');
  return { productId, warehouseId };
}
