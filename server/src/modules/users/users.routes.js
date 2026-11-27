import { Router } from 'express';
import { z } from 'zod';
import { User, ROLES } from './user.model.js';
import { hashPassword } from '../auth/auth.service.js';
import { validate } from '../../middleware/validate.js';
import { authenticate, authorize } from '../../middleware/auth.js';
import { asyncHandler } from '../../lib/asyncHandler.js';
import { NotFoundError, ConflictError } from '../../lib/errors.js';
import { objectId, pagination } from '../../lib/schemas.js';

/**
 * Internal back-office system: there is no public sign-up. ADMINs create accounts.
 * The module is small, so the "service" logic lives in this file; it would be
 * split out exactly like the other modules as soon as it grows.
 */
const createSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254),
  password: z
    .string()
    .min(8)
    .max(128)
    .regex(/[A-Za-z]/, 'must contain a letter')
    .regex(/[0-9]/, 'must contain a number'),
  role: z.enum(ROLES).default('STAFF'),
});
const updateSchema = z
  .object({ name: z.string().trim().min(2).max(100), role: z.enum(ROLES), isActive: z.boolean() })
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');

export const usersRouter = Router();
usersRouter.use(authenticate, authorize('ADMIN'));

usersRouter.get(
  '/',
  validate({ query: pagination }),
  asyncHandler(async (req, res) => {
    const { page, limit } = req.valid.query;
    const [data, total] = await Promise.all([
      User.find().sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      User.countDocuments(),
    ]);
    res.json({ data, meta: { page, limit, total } });
  }),
);

usersRouter.post(
  '/',
  validate({ body: createSchema }),
  asyncHandler(async (req, res) => {
    const { password, ...rest } = req.valid.body;
    if (await User.exists({ email: rest.email.toLowerCase() })) throw new ConflictError('Email already in use', 'EMAIL_TAKEN');
    const user = await User.create({ ...rest, passwordHash: await hashPassword(password) });
    res.status(201).json({ data: user });
  }),
);

usersRouter.patch(
  '/:id',
  validate({ params: z.object({ id: objectId }), body: updateSchema }),
  asyncHandler(async (req, res) => {
    if (req.valid.params.id === req.user.id && (req.valid.body.isActive === false || req.valid.body.role)) {
      throw new ConflictError('You cannot disable or change the role of your own account', 'SELF_MODIFICATION');
    }
    const user = await User.findByIdAndUpdate(req.valid.params.id, { $set: req.valid.body }, { new: true, runValidators: true });
    if (!user) throw new NotFoundError('User', req.valid.params.id);
    res.json({ data: user });
  }),
);
