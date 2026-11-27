/**
 * In-process key/value store with TTL. Same interface as the Redis store.
 * Used in tests and in local development when REDIS_URL is not set.
 * NOT suitable for production: state is per process, so with 2+ API instances
 * rate limits and cache invalidation would diverge (env validation forbids it).
 */
export function createMemoryStore({ now = () => Date.now() } = {}) {
  const data = new Map(); // key -> { value, expiresAt }

  const alive = (key) => {
    const entry = data.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt !== null && entry.expiresAt <= now()) {
      data.delete(key);
      return undefined;
    }
    return entry;
  };

  return {
    kind: 'memory',
    async get(key) {
      return alive(key)?.value ?? null;
    },
    async set(key, value, ttlSeconds) {
      data.set(key, { value: String(value), expiresAt: ttlSeconds ? now() + ttlSeconds * 1000 : null });
    },
    async del(...keys) {
      keys.flat().forEach((k) => data.delete(k));
    },
    async incr(key) {
      const entry = alive(key);
      const next = (entry ? Number(entry.value) : 0) + 1;
      data.set(key, { value: String(next), expiresAt: entry?.expiresAt ?? null });
      return next;
    },
    /** Atomically increments a counter and starts its TTL on first increment. Returns [count, ttlSecondsLeft]. */
    async incrWithTtl(key, ttlSeconds) {
      const entry = alive(key);
      if (!entry) {
        data.set(key, { value: '1', expiresAt: now() + ttlSeconds * 1000 });
        return [1, ttlSeconds];
      }
      entry.value = String(Number(entry.value) + 1);
      return [Number(entry.value), Math.ceil((entry.expiresAt - now()) / 1000)];
    },
    async ping() {
      return 'PONG';
    },
    async quit() {
      data.clear();
    },
  };
}
