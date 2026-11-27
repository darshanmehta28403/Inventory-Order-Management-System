import { verifyAccessToken } from '../modules/auth/tokens.js';
import { ForbiddenError, UnauthorizedError } from '../lib/errors.js';

/**
 * Verifies the short-lived access token (Authorization: Bearer <jwt>).
 * Stateless: no DB lookup per request. The trade-off is that a disabled user
 * keeps access until their token expires (max ACCESS_TOKEN_TTL, 15 min);
 * refresh is refused immediately because refresh DOES check the DB.
 */
export function authenticate(req, res, next) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(new UnauthorizedError());
  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, role: payload.role, name: payload.name };
    req.log = req.log?.child({ userId: payload.sub });
    return next();
  } catch (err) {
    const code = err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
    return next(new UnauthorizedError('Invalid or expired access token', code));
  }
}

/** Role-based access control. Usage: authorize('ADMIN', 'MANAGER') */
export const authorize =
  (...roles) =>
  (req, res, next) => {
    if (!req.user) return next(new UnauthorizedError());
    if (!roles.includes(req.user.role)) return next(new ForbiddenError());
    return next();
  };
