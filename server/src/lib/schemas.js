import { z } from 'zod';

/** Shared zod building blocks so every module validates the same way. */
export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'must be a valid id');

export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const dateRange = z
  .object({
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: '`from` must be before `to`', path: ['from'] });

export const idParams = z.object({ id: objectId });

/** Escape user input before building a RegExp (prevents ReDoS / regex injection). */
export const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
