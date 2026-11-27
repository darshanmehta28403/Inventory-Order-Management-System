import pino from 'pino';
import { config } from '../config/env.js';

/**
 * Structured JSON logs (one object per line) so they can be shipped to any log
 * aggregator and queried by field (requestId, userId, orderId...).
 * Secrets are redacted at the logger level so a careless log call can't leak them.
 */
export const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: process.env.SERVICE_NAME || 'ims-api' },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.token',
      '*.refreshToken',
    ],
    censor: '[REDACTED]',
  },
});
