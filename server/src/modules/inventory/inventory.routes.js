import { Router } from 'express';
import { z } from 'zod';
import * as service from './inventory.service.js';
import { MOVEMENT_TYPES } from './inventory.model.js';
import { validate } from '../../middleware/validate.js';
import { authenticate, authorize } from '../../middleware/auth.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { objectId, pagination } from '../../lib/schemas.js';

const receiveBody = z.object({
  productId: objectId,
  warehouseId: objectId,
  quantity: z.number().int().min(1).max(1_000_000),
  reason: z.string().trim().max(300).optional(),
});

const adjustBody = z.object({
  productId: objectId,
  warehouseId: objectId,
  delta: z.number().int().min(-1_000_000).max(1_000_000).refine((v) => v !== 0, 'delta must not be 0'),
  reason: z.string().trim().min(3, 'a reason is required for adjustments').max(300),
});

const listQuery = pagination.extend({
  warehouseId: objectId.optional(),
  search: z.string().trim().max(100).optional(),
  lowStockOnly: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

const movementQuery = pagination.extend({
  productId: objectId.optional(),
  warehouseId: objectId.optional(),
  type: z.enum(Object.values(MOVEMENT_TYPES)).optional(),
});

export const inventoryRouter = Router();
inventoryRouter.use(authenticate);

inventoryRouter.get(
  '/',
  validate({ query: listQuery }),
  asyncHandler(async (req, res) => res.json(await service.listInventory(req.valid.query))),
);

inventoryRouter.get(
  '/movements',
  validate({ query: movementQuery }),
  asyncHandler(async (req, res) => res.json(await service.listMovements(req.valid.query))),
);

// Receiving goods is day-to-day warehouse work: any role.
inventoryRouter.post(
  '/receive',
  validate({ body: receiveBody }),
  asyncHandler(async (req, res) =>
    res.status(201).json({ data: await service.receiveStock({ ...req.valid.body, actorId: req.user.id }) }),
  ),
);

// Adjustments can hide shrinkage/theft, so they are restricted and need a reason.
inventoryRouter.post(
  '/adjust',
  authorize('ADMIN', 'MANAGER'),
  validate({ body: adjustBody }),
  asyncHandler(async (req, res) =>
    res.status(201).json({ data: await service.adjustStock({ ...req.valid.body, actorId: req.user.id }) }),
  ),
);
