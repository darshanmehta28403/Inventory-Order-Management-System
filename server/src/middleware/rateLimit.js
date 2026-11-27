import { getKv } from '../lib/kv/index.js';
import { TooManyRequestsError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';

/**
 * Fixed-window rate limiter backed by the shared KV store (Redis in prod), so
 * the limit holds across all API instances.
 *
 * Why not express-rate-limit? It would work too; this is ~30 lines, has no
 * extra dependency, and makes the algorithm explicit. Trade-off: a fixed window
 * allows up to 2x burst at a window boundary; a sliding-window log or token
 * bucket fixes that at higher Redis cost. Fine for abuse protection.
 *
 * Fails OPEN: if Redis is down we log and allow the request, choosing
 * availability over strict throttling.
 */
export function rateLimit({ name, windowSeconds, max, key = (req) => req.ip }) {
  return async (req, res, next) => {
    try {
      const kv = await getKv();
      const bucket = `rl:${name}:${key(req)}`;
      const [count, ttl] = await kv.incrWithTtl(bucket, windowSeconds);
      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, max - count)));
      if (count > max) return next(new TooManyRequestsError(ttl > 0 ? ttl : windowSeconds));
    } catch (err) {
      logger.warn({ err: err.message, limiter: name }, 'rate limiter unavailable - failing open');
    }
    return next();
  };
}
