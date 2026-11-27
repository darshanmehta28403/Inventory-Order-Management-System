import { config } from '../../config/env.js';
import { logger } from '../logger.js';
import { createMemoryStore } from './memoryStore.js';

let store;

/** Lazily creates the process-wide KV store (Redis if configured, memory otherwise). */
export async function getKv() {
  if (store) return store;
  if (config.REDIS_URL && !config.isTest) {
    const { createRedisStore } = await import('./redisStore.js');
    store = createRedisStore(config.REDIS_URL, logger);
  } else {
    if (!config.isTest) logger.warn('REDIS_URL not set - using in-memory KV store (single instance only)');
    store = createMemoryStore();
  }
  return store;
}

export async function closeKv() {
  if (store) await store.quit().catch(() => {});
  store = undefined;
}
