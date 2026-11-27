import { config } from '../config/env.js';
import { logger } from '../lib/logger.js';
import { describeError } from '../lib/errors.js';

/**
 * Producer side of background jobs, used by the API process.
 *
 * Why a queue at all? Two jobs must NOT run in the request:
 *  - "cancel this order if unpaid in 15 min" -> needs a durable DELAYED job
 *  - "raise a low-stock alert"               -> not needed for the response; keep requests fast
 *
 * Why BullMQ? Redis is already in the stack, and BullMQ gives delayed jobs,
 * retries with backoff, and job-id de-duplication. Kafka/RabbitMQ would add a
 * whole new piece of infrastructure for two job types. Agenda (Mongo-based)
 * was the other credible option.
 *
 * Every function here is BEST-EFFORT: it is called after the DB transaction
 * committed, so it must never throw into the request. Lost jobs are recovered
 * by the periodic sweeper in the worker.
 */
export const QUEUE_NAMES = Object.freeze({ ORDERS: 'orders', ALERTS: 'alerts' });
export const JOB_NAMES = Object.freeze({
  EXPIRE_ORDER: 'expire-order',
  SWEEP_EXPIRED: 'sweep-expired-orders',
  LOW_STOCK: 'low-stock-alert',
});

const DEFAULT_JOB_OPTS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
};

// BullMQ custom job ids may not contain ':'.
export const expireJobId = (orderId) => `expire-${orderId}`;

let queues;
const ENQUEUE_TIMEOUT_MS = 2000;

async function getQueues() {
  if (queues !== undefined) return queues;
  if (!config.REDIS_URL || config.isTest) {
    queues = null;
    return queues;
  }
  const { Queue } = await import('bullmq');
  const { default: IORedis } = await import('ioredis');
  // PRODUCER connection: fail fast. (Only Workers need maxRetriesPerRequest:null.)
  // If Redis is down, add() must fail quickly instead of hanging the HTTP response.
  const connection = new IORedis(config.REDIS_URL, { maxRetriesPerRequest: 1, connectTimeout: 5000 });
  connection.on('error', (err) => logger.warn({ err: describeError(err) }, 'Redis (queue producer) error'));
  queues = {
    orders: new Queue(QUEUE_NAMES.ORDERS, { connection, defaultJobOptions: DEFAULT_JOB_OPTS }),
    alerts: new Queue(QUEUE_NAMES.ALERTS, { connection, defaultJobOptions: DEFAULT_JOB_OPTS }),
    connection,
  };
  return queues;
}

/** In tests / without Redis, jobs are recorded here instead (inspectable from tests). */
export const recordedJobs = [];

async function safely(description, fn) {
  try {
    const q = await getQueues();
    if (!q) {
      recordedJobs.push(description);
      return;
    }
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('enqueue timed out')), ENQUEUE_TIMEOUT_MS);
    });
    await Promise.race([fn(q), timeout]).finally(() => clearTimeout(timer));
  } catch (err) {
    logger.error({ err: err.message, job: description }, 'failed to enqueue job (sweeper will compensate)');
  }
}

export const jobs = {
  scheduleOrderExpiry(orderId, delayMs) {
    return safely({ name: JOB_NAMES.EXPIRE_ORDER, orderId, delayMs }, (q) =>
      // jobId de-duplicates: scheduling twice for one order is harmless.
      q.orders.add(JOB_NAMES.EXPIRE_ORDER, { orderId }, { delay: delayMs, jobId: expireJobId(orderId) }),
    );
  },

  cancelOrderExpiry(orderId) {
    // Optional optimisation: the job would be a no-op anyway because the processor re-checks the status.
    return safely({ name: 'cancel-expiry', orderId }, async (q) => {
      const job = await q.orders.getJob(expireJobId(orderId));
      if (job) await job.remove().catch(() => {}); // may already be running/locked - fine
    });
  },

  enqueueLowStockAlerts(alerts = []) {
    if (!alerts.length) return Promise.resolve();
    return safely({ name: JOB_NAMES.LOW_STOCK, count: alerts.length }, (q) =>
      q.alerts.addBulk(alerts.map((data) => ({ name: JOB_NAMES.LOW_STOCK, data }))),
    );
  },
};

export async function closeQueues() {
  if (queues) {
    await Promise.all([queues.orders.close(), queues.alerts.close()]);
    await queues.connection.quit().catch(() => {});
  }
  queues = undefined;
}
