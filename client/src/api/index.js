import { createHttpClient } from './httpClient.js';
import { createMockApi } from './mockApi.js';

/**
 * The UI depends on this small interface only:
 *   request(method, path, { query, body, headers }), login, restoreSession, logout
 * Two implementations: the real HTTP API, and an in-browser mock for the
 * static GitHub Pages demo. Chosen at BUILD time by VITE_API_URL.
 */
// - `npm run dev`        -> real API through the Vite proxy (/api/v1)
// - `npm run dev:demo`   -> mock (mode "demo")
// - production build     -> VITE_API_URL if provided at build time, otherwise demo mode (GitHub Pages)
const env = import.meta.env;
const baseUrl = env.VITE_API_URL || (env.DEV && env.MODE !== 'demo' ? '/api/v1' : '');

const sessionListeners = new Set();
export const onSessionExpired = (fn) => {
  sessionListeners.add(fn);
  return () => sessionListeners.delete(fn);
};

export const client = baseUrl
  ? createHttpClient(baseUrl, { onSessionExpired: () => sessionListeners.forEach((fn) => fn()) })
  : createMockApi();

export const isDemo = client.mode === 'demo';

const get = (path, query) => client.request('GET', path, { query });
const post = (path, body, headers) => client.request('POST', path, { body, headers });
const patch = (path, body) => client.request('PATCH', path, { body });

/** One function per endpoint: pages never build URLs themselves. */
export const api = {
  products: {
    list: (q) => get('/products', q),
    create: (body) => post('/products', body),
    update: (id, body) => patch(`/products/${id}`, body),
  },
  warehouses: { list: () => get('/warehouses') },
  inventory: {
    list: (q) => get('/inventory', q),
    movements: (q) => get('/inventory/movements', q),
    receive: (body) => post('/inventory/receive', body),
    adjust: (body) => post('/inventory/adjust', body),
  },
  orders: {
    list: (q) => get('/orders', q),
    get: (id) => get(`/orders/${id}`),
    create: (body, idempotencyKey) => post('/orders', body, { 'Idempotency-Key': idempotencyKey }),
    act: (id, action, body = {}) => post(`/orders/${id}/${action}`, body),
  },
  reports: {
    dashboard: () => get('/reports/dashboard'),
    alerts: () => get('/reports/alerts'),
    salesByDay: (q) => get('/reports/sales-by-day', q),
    topProducts: (q) => get('/reports/top-products', q),
    valuation: () => get('/reports/inventory-valuation'),
  },
  users: {
    list: (q) => get('/users', q),
    create: (body) => post('/users', body),
    update: (id, body) => patch(`/users/${id}`, body),
  },
};
