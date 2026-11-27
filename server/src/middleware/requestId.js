import crypto from 'node:crypto';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

/**
 * Correlation id for every request. Reuses an incoming X-Request-Id (from a
 * load balancer / the frontend) when it looks safe, otherwise generates one.
 * It is logged on every line and returned in error bodies so a user-reported
 * error can be traced to the exact log lines.
 */
export function requestId(req, res, next) {
  const incoming = req.get('x-request-id');
  req.id = incoming && SAFE_ID.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}
