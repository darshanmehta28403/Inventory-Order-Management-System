export class ApiError extends Error {
  constructor(status, error = {}) {
    super(error.message || `Request failed (${status})`);
    this.status = status;
    this.code = error.code || 'UNKNOWN';
    this.details = error.details;
    this.requestId = error.requestId;
  }
}

/** Turn an API error into a sentence a warehouse clerk understands. */
export function describeError(err) {
  if (!err) return '';
  if (err.code === 'INSUFFICIENT_STOCK' && Array.isArray(err.details)) {
    return err.details
      .map((d) => (d.sku ? `${d.sku}: only ${d.available} available (requested ${d.requested})` : err.message))
      .join('; ');
  }
  if (err.code === 'VALIDATION_ERROR' && Array.isArray(err.details)) {
    return err.details.map((d) => `${d.path || d.location}: ${d.message}`).join('; ');
  }
  return err.message;
}
