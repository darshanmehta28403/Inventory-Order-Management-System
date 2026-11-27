import { Router } from 'express';
import { z } from 'zod';
import * as controller from './auth.controller.js';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { rateLimit } from '../../middleware/rateLimit.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { ForbiddenError } from '../../lib/errors.js';
import { config } from '../../config/env.js';

const loginSchema = z.object({
  email: z.string().trim().email().max(254),
  password: z.string().min(1).max(128),
});
const refreshSchema = z.object({ refreshToken: z.string().max(200).optional() }).default({});

/**
 * Cookie-authenticated endpoints need CSRF protection. Requiring a custom
 * header forces a CORS preflight, which a malicious cross-site form/page cannot
 * pass because its origin is not in the CORS allowlist.
 */
function requireClientHeader(req, res, next) {
  if (req.get('x-requested-with') !== 'ims-client') return next(new ForbiddenError('Missing X-Requested-With header'));
  return next();
}

const loginLimiter = rateLimit({
  name: 'login',
  windowSeconds: 15 * 60,
  max: config.isTest ? 1000 : 10,
  key: (req) => `${req.ip}:${String(req.body?.email || '').toLowerCase()}`,
});

export const authRouter = Router();

authRouter.post('/login', loginLimiter, validate({ body: loginSchema }), asyncHandler(controller.login));
authRouter.post('/refresh', requireClientHeader, validate({ body: refreshSchema }), asyncHandler(controller.refresh));
authRouter.post('/logout', requireClientHeader, validate({ body: refreshSchema }), asyncHandler(controller.logout));
authRouter.get('/me', authenticate, asyncHandler(controller.me));
