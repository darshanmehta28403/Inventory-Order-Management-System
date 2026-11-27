import { getKv } from './kv/index.js';
import { logger } from './logger.js';

/**
 * Cache-aside helper with NAMESPACE VERSIONING for invalidation.
 *
 * Problem: a product list can be cached under many keys (page=1, page=2,
 * search=..., category=...). Deleting them all needs SCAN/KEYS (slow, O(n)).
 * Solution: every key embeds a namespace version, e.g. `cache:products:v7:...`.
 * Invalidation = INCR the version. Old keys are never read again and expire by TTL.
 *
 * Every Redis failure is swallowed ("fail open"): the cache is an optimisation,
 * so a Redis outage degrades latency, never correctness or availability.
 */
async function namespaceVersion(kv, namespace) {
  return (await kv.get(`cache:ns:${namespace}`)) ?? '0';
}

export async function cached(namespace, keyParts, ttlSeconds, loader) {
  let kv;
  let key;
  try {
    kv = await getKv();
    const version = await namespaceVersion(kv, namespace);
    key = `cache:${namespace}:v${version}:${keyParts}`;
    const hit = await kv.get(key);
    if (hit !== null) return JSON.parse(hit);
  } catch (err) {
    logger.warn({ err: err.message, namespace }, 'cache read failed - falling back to source');
  }

  const value = await loader();

  if (kv && key) {
    kv.set(key, JSON.stringify(value), ttlSeconds).catch((err) =>
      logger.warn({ err: err.message, namespace }, 'cache write failed'),
    );
  }
  return value;
}

export async function invalidate(...namespaces) {
  try {
    const kv = await getKv();
    await Promise.all(namespaces.map((ns) => kv.incr(`cache:ns:${ns}`)));
  } catch (err) {
    // Stale data for at most one TTL - acceptable for catalog/report data.
    logger.warn({ err: err.message, namespaces }, 'cache invalidation failed');
  }
}

export const CacheNamespaces = Object.freeze({
  PRODUCTS: 'products',
  WAREHOUSES: 'warehouses',
  REPORTS: 'reports',
});
