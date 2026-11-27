import { Router } from 'express';
import { z } from 'zod';
import * as service from './order.service.js';
import { ORDER_STATUS } from './domain/orderStateMachine.js';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/auth.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { ValidationError } from '../../lib/errors.js';
import { dateRange, idParams, objectId, pagination } from '../../lib/schemas.js';

const createBody = z.object({
  warehouseId: objectId,
  customer: z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email().max(254),
    phone: z.string().trim().max(30).optional(),
  }),
  items: z
    .array(z.object({ productId: objectId, quantity: z.number().int().min(1).max(10_000) }))
    .min(1)
    .max(50)
    .refine((items) => new Set(items.map((i) => i.productId)).size === items.length, {
      message: 'each product may appear only once; increase its quantity instead',
    }),
  notes: z.string().trim().max(1000).optional(),
});

const listQuery = pagination
  .extend({
    status: z.enum(Object.values(ORDER_STATUS)).optional(),
    search: z.string().trim().max(100).optional(),
  })
  .and(dateRange);

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,128}$/;

function requireIdempotencyKey(req, res, next) {
  const key = req.get('idempotency-key');
  if (!key || !IDEMPOTENCY_KEY.test(key)) {
    return next(
      new ValidationError('Idempotency-Key header is required (8-128 chars: letters, digits, - and _)', [
        { location: 'headers', path: 'Idempotency-Key', message: 'required' },
      ]),
    );
  }
  req.idempotencyKey = key;
  return next();
}

export const orderRouter = Router();
orderRouter.use(authenticate);

orderRouter.get(
  '/',
  validate({ query: listQuery }),
  asyncHandler(async (req, res) => res.json(await service.listOrders(req.valid.query))),
);

orderRouter.get(
  '/:id',
  validate({ params: idParams }),
  asyncHandler(async (req, res) => res.json({ data: await service.getOrder(req.valid.params.id) })),
);

orderRouter.post(
  '/',
  requireIdempotencyKey,
  validate({ body: createBody }),
  asyncHandler(async (req, res) => {
    const { statusCode, body, replayed } = await service.createOrder({
      input: req.valid.body,
      user: req.user,
      idempotencyKey: req.idempotencyKey,
    });
    res.setHeader('Idempotent-Replayed', String(replayed));
    res.status(statusCode).json(body);
  }),
);

// One endpoint per business action (not PATCH {status}) so each can have its own
// rules, payload and permissions, and the API reads like the domain.
const transition = (action, bodySchema = z.object({}).default({})) => [
  validate({ params: idParams, body: bodySchema }),
  asyncHandler(async (req, res) => {
    const order = await service.transitionOrder({
      orderId: req.valid.params.id,
      action,
      user: req.user,
      ...req.valid.body,
    });
    res.json({ data: order });
  }),
];

orderRouter.post('/:id/pay', ...transition('pay', z.object({ paymentReference: z.string().trim().min(3).max(100) })));
orderRouter.post('/:id/ship', ...transition('ship'));
orderRouter.post('/:id/deliver', ...transition('deliver'));
orderRouter.post('/:id/cancel', ...transition('cancel', z.object({ reason: z.string().trim().min(3).max(300) })));
