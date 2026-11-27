import IORedis from 'ioredis';
import { describeError } from '../errors.js';

/**
 * Redis-backed key/value store used for caching and rate limiting.
 *
 * The connection is configured to FAIL FAST (no offline queue, 1 retry):
 * cache and rate-limit calls are on the request path and must never make a
 * request hang just because Redis is slow or down. Callers fail open.
 * (BullMQ uses its own, separate connection with different settings.)
 */
export function createRedisStore(url, logger) {
  const client = new IORedis(url, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 5000,
    lazyConnect: false,
  });
  client.on('error', (err) => logger.warn({ err: describeError(err) }, 'Redis (kv) error'));

  return {
    kind: 'redis',
    client,
    get: (key) => client.get(key),
    async set(key, value, ttlSeconds) {
      if (ttlSeconds) await client.set(key, String(value), 'EX', ttlSeconds);
      else await client.set(key, String(value));
    },
    async del(...keys) {
      const flat = keys.flat();
      if (flat.length) await client.del(...flat);
    },
    incr: (key) => client.incr(key),
    /** MULTI makes INCR + EXPIRE(NX) atomic: the window starts on the first hit only. */
    async incrWithTtl(key, ttlSeconds) {
      const results = await client.multi().incr(key).expire(key, ttlSeconds, 'NX').ttl(key).exec();
      return [Number(results[0][1]), Number(results[2][1])];
    },
    ping: () => client.ping(),
    quit: () => client.quit(),
  };
}
