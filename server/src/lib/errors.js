/**
 * Every error the API intentionally returns is an AppError subclass.
 * - `status`  -> HTTP status code
 * - `code`    -> stable machine-readable code the frontend can switch on
 * - `details` -> optional structured info (validation issues, sku that is out of stock...)
 * Anything that is NOT an AppError is treated as a bug: logged with stack, returned as 500.
 */
export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', details } = {}) {
    super(message);
    this.name = this.constructor.name;
    this.status = status;
    this.code = code;
    this.details = details;
    this.isOperational = true;
  }
}

export class ValidationError extends AppError {
  constructor(message = 'Request validation failed', details) {
    super(message, { status: 400, code: 'VALIDATION_ERROR', details });
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required', code = 'UNAUTHORIZED') {
    super(message, { status: 401, code });
  }
}

export class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action') {
    super(message, { status: 403, code: 'FORBIDDEN' });
  }
}

export class NotFoundError extends AppError {
  constructor(resource = 'Resource', id) {
    super(`${resource} not found`, { status: 404, code: 'NOT_FOUND', details: id ? { id: String(id) } : undefined });
  }
}

export class ConflictError extends AppError {
  constructor(message, code = 'CONFLICT', details) {
    super(message, { status: 409, code, details });
  }
}

export class InsufficientStockError extends ConflictError {
  constructor(details) {
    super('Insufficient stock for one or more items', 'INSUFFICIENT_STOCK', details);
  }
}

export class InvalidStateTransitionError extends ConflictError {
  constructor(from, action) {
    super(`Cannot '${action}' an order in status ${from}`, 'INVALID_STATE_TRANSITION', { from, action });
  }
}

export class UnprocessableError extends AppError {
  constructor(message, code = 'UNPROCESSABLE', details) {
    super(message, { status: 422, code, details });
  }
}

export class TooManyRequestsError extends AppError {
  constructor(retryAfterSeconds) {
    super('Too many requests, please slow down', { status: 429, code: 'RATE_LIMITED', details: { retryAfterSeconds } });
  }
}

/**
 * Human-readable one-liner for infrastructure errors.
 * Node's dual-stack connect (localhost -> ::1 and 127.0.0.1) throws an
 * AggregateError whose own message is EMPTY; the real reasons are in err.errors.
 */
export function describeError(err) {
  if (!err) return 'unknown error';
  if (Array.isArray(err.errors) && err.errors.length) {
    return err.errors.map((e) => e.message || e.code).join(' | ');
  }
  return err.message || err.code || String(err);
}
