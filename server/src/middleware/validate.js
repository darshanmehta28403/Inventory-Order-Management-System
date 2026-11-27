import { ValidationError } from '../lib/errors.js';

/**
 * validate({ body, query, params }) - each a zod schema.
 * Parsed (coerced + stripped of unknown keys) values are placed on `req.valid`.
 * Controllers ONLY read from req.valid, never from raw req.body/req.query.
 * Unknown keys are dropped, which also blocks operator injection such as
 * { "email": { "$ne": null } } because schemas demand primitive types.
 */
export const validate = (schemas) => (req, res, next) => {
  const valid = {};
  const issues = [];

  for (const part of ['params', 'query', 'body']) {
    if (!schemas[part]) continue;
    const result = schemas[part].safeParse(req[part] ?? {});
    if (result.success) {
      valid[part] = result.data;
    } else {
      issues.push(
        ...result.error.issues.map((i) => ({ location: part, path: i.path.join('.'), message: i.message })),
      );
    }
  }

  if (issues.length) return next(new ValidationError('Request validation failed', issues));
  req.valid = valid;
  return next();
};
