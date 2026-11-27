import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestContext, PASSWORD } from '../helpers/context.js';

let ctx;
before(async () => {
  ctx = await createTestContext();
});
after(async () => {
  await ctx?.close();
});

const refreshCookie = (res) => (res.headers['set-cookie'] || []).find((c) => c.startsWith('ims_rt='));
const cookieValue = (setCookie) => setCookie.split(';')[0]; // "ims_rt=..."

describe('authentication', () => {
  test('login returns an access token and an httpOnly refresh cookie (not in the body)', async () => {
    const res = await ctx.request.post('/api/v1/auth/login').send({ email: 'staff@test.local', password: PASSWORD });
    assert.equal(res.status, 200);
    assert.ok(res.body.accessToken);
    assert.equal(res.body.user.role, 'STAFF');
    assert.equal(res.body.user.passwordHash, undefined);
    assert.equal(res.body.refreshToken, undefined);
    const cookie = refreshCookie(res);
    assert.ok(cookie, 'refresh cookie set');
    assert.match(cookie, /HttpOnly/i);
  });

  test('wrong password and unknown email give the same generic error', async () => {
    const a = await ctx.request.post('/api/v1/auth/login').send({ email: 'staff@test.local', password: 'nope-nope' });
    const b = await ctx.request.post('/api/v1/auth/login').send({ email: 'ghost@test.local', password: 'nope-nope' });
    assert.equal(a.status, 401);
    assert.equal(b.status, 401);
    assert.equal(a.body.error.code, 'INVALID_CREDENTIALS');
    assert.equal(a.body.error.message, b.body.error.message);
  });

  test('refresh rotates the token and detects reuse of an old one', async () => {
    const login = await ctx.request.post('/api/v1/auth/login').send({ email: 'manager@test.local', password: PASSWORD });
    const first = cookieValue(refreshCookie(login));

    const r1 = await ctx.request.post('/api/v1/auth/refresh').set('Cookie', first).set('X-Requested-With', 'ims-client');
    assert.equal(r1.status, 200);
    const second = cookieValue(refreshCookie(r1));
    assert.notEqual(first, second, 'token rotated');

    // Replaying the first (already rotated) token = theft signal
    const replay = await ctx.request.post('/api/v1/auth/refresh').set('Cookie', first).set('X-Requested-With', 'ims-client');
    assert.equal(replay.status, 401);

    // ...and the whole family is revoked, so even the newest token is dead now
    const r2 = await ctx.request.post('/api/v1/auth/refresh').set('Cookie', second).set('X-Requested-With', 'ims-client');
    assert.equal(r2.status, 401);
  });

  test('refresh requires the anti-CSRF header', async () => {
    const res = await ctx.request.post('/api/v1/auth/refresh');
    assert.equal(res.status, 403);
  });

  test('logout revokes the refresh token', async () => {
    const login = await ctx.request.post('/api/v1/auth/login').send({ email: 'admin@test.local', password: PASSWORD });
    const cookie = cookieValue(refreshCookie(login));
    const out = await ctx.request.post('/api/v1/auth/logout').set('Cookie', cookie).set('X-Requested-With', 'ims-client');
    assert.equal(out.status, 204);
    const r = await ctx.request.post('/api/v1/auth/refresh').set('Cookie', cookie).set('X-Requested-With', 'ims-client');
    assert.equal(r.status, 401);
  });

  test('protected routes need a valid token', async () => {
    assert.equal((await ctx.request.get('/api/v1/products')).status, 401);
    const bad = await ctx.request.get('/api/v1/products').set('Authorization', 'Bearer not-a-jwt');
    assert.equal(bad.status, 401);
    assert.equal(bad.body.error.code, 'INVALID_TOKEN');
  });
});

describe('authorization (RBAC)', () => {
  const product = { sku: 'RBAC-1', name: 'RBAC product', unitPrice: 1000 };

  test('STAFF cannot create products', async () => {
    const res = await ctx.request.post('/api/v1/products').set(ctx.auth('STAFF')).send(product);
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'FORBIDDEN');
  });

  test('MANAGER can create products', async () => {
    const res = await ctx.request.post('/api/v1/products').set(ctx.auth('MANAGER')).send(product);
    assert.equal(res.status, 201);
    assert.equal(res.body.data.sku, 'RBAC-1');
  });

  test('only ADMIN manages users', async () => {
    assert.equal((await ctx.request.get('/api/v1/users').set(ctx.auth('MANAGER'))).status, 403);
    assert.equal((await ctx.request.get('/api/v1/users').set(ctx.auth('ADMIN'))).status, 200);
  });
});

describe('validation & error format', () => {
  test('invalid body -> 400 with field details and a request id', async () => {
    const res = await ctx.request
      .post('/api/v1/products')
      .set(ctx.auth('ADMIN'))
      .send({ sku: 'x', name: '', unitPrice: 12.5 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.ok(res.body.error.details.some((d) => d.path === 'unitPrice'));
    assert.ok(res.body.error.requestId);
    assert.equal(res.headers['x-request-id'], res.body.error.requestId);
  });

  test('operator injection is rejected by schema validation', async () => {
    const res = await ctx.request.post('/api/v1/auth/login').send({ email: { $ne: null }, password: { $ne: null } });
    assert.equal(res.status, 400);
  });

  test('duplicate unique value -> 409', async () => {
    const body = { sku: 'DUP-1', name: 'Dup', unitPrice: 1 };
    await ctx.request.post('/api/v1/products').set(ctx.auth('ADMIN')).send(body);
    const res = await ctx.request.post('/api/v1/products').set(ctx.auth('ADMIN')).send(body);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'DUPLICATE');
  });

  test('unknown route -> 404 in the same error shape', async () => {
    const res = await ctx.request.get('/api/v1/nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });
});
