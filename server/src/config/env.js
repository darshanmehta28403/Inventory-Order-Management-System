import 'dotenv/config';
import { z } from 'zod';

/**
 * Configuration is parsed and validated ONCE at startup.
 * A misconfigured process should crash immediately ("fail fast"), not at 3 a.m.
 * when the first request touches a missing variable.
 */
const isTest = process.env.NODE_ENV === 'test';

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default(isTest ? 'silent' : 'info'),
    MONGO_URI: z.string().min(1, 'MONGO_URI is required'),
    REDIS_URL: z.string().url().optional(),
    JWT_ACCESS_SECRET: isTest
      ? z.string().default('test-secret-test-secret-test-secret-123')
      : z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
    ACCESS_TOKEN_TTL: z.string().default('15m'),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5173')
      .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),
    COOKIE_SAMESITE: z.enum(['lax', 'strict', 'none']).default('lax'),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    ORDER_PAYMENT_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(15),
    TAX_RATE_BPS: z.coerce.number().int().min(0).max(10000).default(1800),
    CURRENCY: z.string().length(3).default('INR'),
    REPORT_TIMEZONE: z.string().default('Asia/Kolkata'),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.NODE_ENV === 'production' && !cfg.REDIS_URL) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['REDIS_URL'], message: 'REDIS_URL is required in production' });
    }
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  const problems = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
  // The logger depends on config, so plain console is used here on purpose.
  console.error(`Invalid environment configuration:\n${problems}`);
  process.exit(1);
}

export const config = Object.freeze({
  ...parsed.data,
  // Tests stay quiet even if a developer's .env sets LOG_LEVEL (override with TEST_LOG_LEVEL=debug).
  ...(parsed.data.NODE_ENV === 'test' ? { LOG_LEVEL: process.env.TEST_LOG_LEVEL || 'silent' } : {}),
  isProduction: parsed.data.NODE_ENV === 'production',
  isTest: parsed.data.NODE_ENV === 'test',
});
