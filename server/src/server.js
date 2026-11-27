import { createApp } from './app.js';
import { config } from './config/env.js';
import { logger } from './lib/logger.js';
import { connectDatabase, disconnectDatabase } from './lib/db.js';
import { closeKv } from './lib/kv/index.js';
import { closeQueues } from './jobs/queues.js';

await connectDatabase();
const server = createApp().listen(config.PORT, () => logger.info({ port: config.PORT }, 'API listening'));

/**
 * Graceful shutdown (Kubernetes / Render send SIGTERM before killing a container):
 * stop accepting connections, let in-flight requests finish, then close pools.
 * A hard timeout guarantees the process exits even if something hangs.
 */
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'Shutting down');
  const force = setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 15_000);
  force.unref();

  server.close(async () => {
    await Promise.allSettled([disconnectDatabase(), closeKv(), closeQueues()]);
    logger.info('Shutdown complete');
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection');
  shutdown('unhandledRejection');
});
