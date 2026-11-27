import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import mongoose from 'mongoose';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';

import { config } from './config/env.js';
import { logger } from './lib/logger.js';
import { getKv } from './lib/kv/index.js';
import { requestId } from './middleware/requestId.js';
import { rateLimit } from './middleware/rateLimit.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { usersRouter } from './modules/users/users.routes.js';
import { catalogRouter } from './modules/catalog/catalog.routes.js';
import { inventoryRouter } from './modules/inventory/inventory.routes.js';
import { orderRouter } from './modules/orders/order.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Builds the Express app WITHOUT listening on a port, so tests can drive it
 * in-process with supertest and server.js owns the process lifecycle.
 */
export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  // Behind a load balancer / Render / Nginx, trust N hops so req.ip is the real client IP
  // (rate limiting depends on it). 0 = trust nothing (direct exposure).
  app.set('trust proxy', config.TRUST_PROXY);

  // --- Cross-cutting middleware (order matters) ---
  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      customLogLevel: (req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );
  app.use(helmet());
  app.use(
    cors({
      origin(origin, cb) {
        // No Origin header = same-origin, curl, server-to-server: allowed (auth still applies).
        if (!origin || config.CORS_ORIGINS.includes(origin)) return cb(null, true);
        return cb(null, false);
      },
      credentials: true, // allow the httpOnly refresh cookie
      exposedHeaders: ['X-Request-Id', 'Idempotent-Replayed', 'Retry-After'],
    }),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // --- Operational endpoints ---
  app.get('/health', (req, res) => res.json({ status: 'ok' })); // liveness: process is up
  app.get('/ready', async (req, res) => {
    // readiness: dependencies reachable -> load balancer may send traffic
    const mongoOk = mongoose.connection.readyState === 1;
    let redisOk = false;
    try {
      redisOk = (await (await getKv()).ping()) === 'PONG';
    } catch {
      redisOk = false;
    }
    res.status(mongoOk ? 200 : 503).json({ mongo: mongoOk, redis: redisOk });
  });

  const openapiPath = path.join(here, '..', 'openapi.yaml');
  if (fs.existsSync(openapiPath)) {
    const spec = YAML.parse(fs.readFileSync(openapiPath, 'utf8'));
    app.get('/api/openapi.json', (req, res) => res.json(spec));
    app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec));
  }

  // --- API v1 ---
  const api = express.Router();
  api.use(rateLimit({ name: 'api', windowSeconds: 60, max: config.isTest ? 100_000 : 300 }));
  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/', catalogRouter); // /products, /warehouses
  api.use('/inventory', inventoryRouter);
  api.use('/orders', orderRouter);
  api.use('/reports', reportsRouter);
  app.use('/api/v1', api);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
