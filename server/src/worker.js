process.env.SERVICE_NAME ??= 'ims-worker';

const { Worker, Queue } = await import('bullmq');
const { default: IORedis } = await import('ioredis');
const { config } = await import('./config/env.js');
const { logger } = await import('./lib/logger.js');
const { connectDatabase, disconnectDatabase } = await import('./lib/db.js');
const { QUEUE_NAMES, JOB_NAMES } = await import('./jobs/queues.js');
const processors = await import('./jobs/processors.js');
const { describeError } = await import('./lib/errors.js');

/**
 * Separate process from the API so that:
 *  - slow/failing jobs never steal CPU or event-loop time from HTTP requests
 *  - API and workers scale independently (e.g. 4 API pods, 1 worker pod)
 */
if (!config.REDIS_URL) {
  logger.fatal('REDIS_URL is required to run the worker');
  process.exit(1);
}

/**
 * Fail fast with a clear message if Redis is unreachable. Without this check the
 * BullMQ connection (maxRetriesPerRequest: null) would retry forever and spam errors.
 */
async function assertRedisReachable(url) {
  const probe = new IORedis(url, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null, connectTimeout: 5000 });
  probe.on('error', () => {}); // reported below instead
  try {
    await probe.connect();
    await probe.ping();
  } catch (err) {
    logger.fatal(
      { redisUrl: url, err: describeError(err) },
      'Cannot reach Redis. Is it running? Try: docker compose up -d redis   (and use redis://127.0.0.1:6379 in server/.env)',
    );
    process.exit(1);
  } finally {
    probe.disconnect();
  }
}

await assertRedisReachable(config.REDIS_URL);
await connectDatabase();
// Workers use blocking Redis commands, so BullMQ requires maxRetriesPerRequest: null.
const connection = new IORedis(config.REDIS_URL, { maxRetriesPerRequest: null });
connection.on('error', (err) => logger.warn({ err: describeError(err) }, 'Redis (worker) connection error - retrying'));

const handlers = {
  [JOB_NAMES.EXPIRE_ORDER]: processors.expireOrder,
  [JOB_NAMES.SWEEP_EXPIRED]: processors.sweepExpiredOrders,
  [JOB_NAMES.LOW_STOCK]: processors.lowStockAlert,
};

const dispatch = async (job) => {
  const handler = handlers[job.name];
  if (!handler) throw new Error(`No handler for job ${job.name}`);
  return handler(job);
};

const workers = [
  new Worker(QUEUE_NAMES.ORDERS, dispatch, { connection, concurrency: 5 }),
  new Worker(QUEUE_NAMES.ALERTS, dispatch, { connection, concurrency: 10 }),
];

for (const w of workers) {
  w.on('completed', (job, result) => logger.debug({ queue: w.name, job: job.name, id: job.id, result }, 'job completed'));
  w.on('failed', (job, err) =>
    logger.error({ queue: w.name, job: job?.name, id: job?.id, attempts: job?.attemptsMade, err: describeError(err) }, 'job failed'),
  );
  w.on('error', (err) => logger.error({ err: describeError(err) }, 'worker error'));
}

// Repeatable safety-net job. upsertJobScheduler is idempotent: N worker
// replicas starting at once still produce exactly one schedule.
const ordersQueue = new Queue(QUEUE_NAMES.ORDERS, { connection });
await ordersQueue.upsertJobScheduler('sweep-expired-orders-every-minute', { every: 60_000 }, { name: JOB_NAMES.SWEEP_EXPIRED });

logger.info('Worker started');

async function shutdown(signal) {
  logger.info({ signal }, 'Worker shutting down - finishing active jobs');
  // close() waits for in-flight jobs to finish, so no job is cut in half.
  await Promise.allSettled(workers.map((w) => w.close()));
  await ordersQueue.close();
  await disconnectDatabase();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
