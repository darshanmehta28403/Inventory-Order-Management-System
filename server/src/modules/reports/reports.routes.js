import { Router } from 'express';
import { z } from 'zod';
import * as service from './reports.service.js';
import { validate } from '../../middleware/validate.js';
import { authenticate, authorize } from '../../middleware/auth.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { dateRange } from '../../lib/schemas.js';

export const reportsRouter = Router();
reportsRouter.use(authenticate);

// Dashboard + alerts are useful for everyone on the floor.
reportsRouter.get('/dashboard', asyncHandler(async (req, res) => res.json({ data: await service.dashboard() })));
reportsRouter.get(
  '/alerts',
  validate({ query: z.object({ includeResolved: z.enum(['true', 'false']).optional().transform((v) => v === 'true') }) }),
  asyncHandler(async (req, res) => res.json({ data: await service.listAlerts(req.valid.query) })),
);

// Financial reports: managers and admins only.
reportsRouter.get(
  '/sales-by-day',
  authorize('ADMIN', 'MANAGER'),
  validate({ query: dateRange }),
  asyncHandler(async (req, res) => res.json({ data: await service.salesByDay(req.valid.query) })),
);
reportsRouter.get(
  '/top-products',
  authorize('ADMIN', 'MANAGER'),
  validate({ query: z.object({ limit: z.coerce.number().int().min(1).max(50).default(10) }).and(dateRange) }),
  asyncHandler(async (req, res) => res.json({ data: await service.topProducts(req.valid.query) })),
);
reportsRouter.get(
  '/inventory-valuation',
  authorize('ADMIN', 'MANAGER'),
  asyncHandler(async (req, res) => res.json({ data: await service.inventoryValuation() })),
);
