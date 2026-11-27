import { Router } from 'express';
import { z } from 'zod';
import * as service from './catalog.service.js';
import { validate } from '../../middleware/validate.js';
import { authenticate, authorize } from '../../middleware/auth.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { idParams, pagination } from '../../lib/schemas.js';

const productBody = z.object({
  sku: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9-_]+$/, 'letters, numbers, - and _ only'),
  name: z.string().trim().min(2).max(200),
  description: z.string().trim().max(2000).optional(),
  category: z.string().trim().min(1).max(80).optional(),
  unitPrice: z.number().int('unitPrice is in minor units (e.g. paise) and must be an integer').min(0).max(1_000_000_000),
  reorderLevel: z.number().int().min(0).max(1_000_000).optional(),
});

const productQuery = pagination.extend({
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(80).optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});

const warehouseBody = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9-]+$/),
  name: z.string().trim().min(2).max(120),
  location: z.string().trim().max(200).optional(),
});

export const catalogRouter = Router();
// Mounted at /api/v1 root, so scope auth to our own paths; unknown routes must still fall through to 404.
catalogRouter.use(['/products', '/warehouses'], authenticate);

// --- Products ---
catalogRouter.get(
  '/products',
  validate({ query: productQuery }),
  asyncHandler(async (req, res) => res.json(await service.listProducts(req.valid.query))),
);
catalogRouter.get(
  '/products/:id',
  validate({ params: idParams }),
  asyncHandler(async (req, res) => res.json({ data: await service.getProduct(req.valid.params.id) })),
);
catalogRouter.post(
  '/products',
  authorize('ADMIN', 'MANAGER'),
  validate({ body: productBody }),
  asyncHandler(async (req, res) => res.status(201).json({ data: await service.createProduct(req.valid.body) })),
);
catalogRouter.patch(
  '/products/:id',
  authorize('ADMIN', 'MANAGER'),
  validate({
    params: idParams,
    body: productBody
      .omit({ sku: true })
      .extend({ isActive: z.boolean() })
      .partial()
      .refine((v) => Object.keys(v).length > 0, 'At least one field is required'),
  }),
  asyncHandler(async (req, res) => res.json({ data: await service.updateProduct(req.valid.params.id, req.valid.body) })),
);
catalogRouter.delete(
  '/products/:id',
  authorize('ADMIN', 'MANAGER'),
  validate({ params: idParams }),
  asyncHandler(async (req, res) => res.json({ data: await service.deactivateProduct(req.valid.params.id) })),
);

// --- Warehouses ---
catalogRouter.get('/warehouses', asyncHandler(async (req, res) => res.json({ data: await service.listWarehouses() })));
catalogRouter.post(
  '/warehouses',
  authorize('ADMIN'),
  validate({ body: warehouseBody }),
  asyncHandler(async (req, res) => res.status(201).json({ data: await service.createWarehouse(req.valid.body) })),
);
