/**
 * Express 4 does not forward rejected promises to the error middleware.
 * Wrapping every async controller guarantees one consistent error path.
 */
export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};
