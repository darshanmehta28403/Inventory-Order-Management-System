import mongoose from 'mongoose';
import { AppError, NotFoundError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { config } from '../config/env.js';

export function notFound(req, res, next) {
  next(new NotFoundError(`Route ${req.method} ${req.originalUrl}`));
}

/** Translate known library errors into AppErrors so the client always sees one shape. */
function normalise(err) {
  if (err instanceof AppError) return err;
  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({ location: 'body', path: e.path, message: e.message }));
    return new AppError('Validation failed', { status: 400, code: 'VALIDATION_ERROR', details });
  }
  if (err instanceof mongoose.Error.CastError) {
    return new AppError(`Invalid value for ${err.path}`, { status: 400, code: 'INVALID_ID' });
  }
  if (err?.code === 11000) {
    return new AppError('A record with the same unique value already exists', {
      status: 409,
      code: 'DUPLICATE',
      details: { fields: Object.keys(err.keyValue || {}) },
    });
  }
  if (err?.type === 'entity.parse.failed') {
    return new AppError('Malformed JSON body', { status: 400, code: 'MALFORMED_JSON' });
  }
  if (err?.type === 'entity.too.large') {
    return new AppError('Request body too large', { status: 413, code: 'PAYLOAD_TOO_LARGE' });
  }
  return null;
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  const known = normalise(err);
  const status = known?.status ?? 500;
  const log = req.log ?? logger;

  if (status >= 500) log.error({ err, requestId: req.id }, 'Unhandled error');
  else log.info({ code: known.code, status, requestId: req.id }, known.message);

  if (known?.code === 'RATE_LIMITED' && known.details?.retryAfterSeconds) {
    res.setHeader('Retry-After', String(known.details.retryAfterSeconds));
  }

  res.status(status).json({
    error: {
      code: known?.code ?? 'INTERNAL_ERROR',
      // Never leak internal messages/stack traces of unexpected errors in production.
      message: known?.message ?? (config.isProduction ? 'Something went wrong' : err.message),
      details: known?.details,
      requestId: req.id,
    },
  });
}
