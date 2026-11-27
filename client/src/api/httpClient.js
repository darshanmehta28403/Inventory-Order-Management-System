import { ApiError } from './errors.js';

/**
 * Real HTTP transport.
 * - Access token lives in MEMORY only (not localStorage -> not readable by an XSS payload later).
 * - The refresh token is an httpOnly cookie the browser sends to /auth/* automatically.
 * - On 401 the client refreshes ONCE and replays the request. Concurrent 401s
 *   share a single in-flight refresh ("single flight"), otherwise rotation
 *   would make all but one of them fail and trigger reuse detection.
 */
export function createHttpClient(baseUrl, { onSessionExpired } = {}) {
  let accessToken = null;
  let refreshing = null;

  const buildUrl = (path, query) => {
    const url = new URL(baseUrl + path, window.location.origin);
    Object.entries(query || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    });
    return url;
  };

  async function raw(method, path, { query, body, headers } = {}) {
    return fetch(buildUrl(path, query), {
      method,
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'ims-client',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  async function parse(res) {
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error);
    const replayed = res.headers.get('Idempotent-Replayed');
    return replayed === null ? data : { ...data, replayed: replayed === 'true' };
  }

  function refresh() {
    refreshing ??= raw('POST', '/auth/refresh')
      .then(parse)
      .then((session) => {
        accessToken = session.accessToken;
        return session;
      })
      .finally(() => {
        refreshing = null;
      });
    return refreshing;
  }

  async function request(method, path, options = {}) {
    let res;
    try {
      res = await raw(method, path, options);
    } catch {
      throw new ApiError(0, { code: 'NETWORK_ERROR', message: 'Cannot reach the server. Check your connection.' });
    }
    if (res.status === 401 && !path.startsWith('/auth/')) {
      try {
        await refresh();
      } catch (err) {
        accessToken = null;
        onSessionExpired?.();
        throw err;
      }
      res = await raw(method, path, options);
    }
    return parse(res);
  }

  return {
    mode: 'live',
    request,
    async login(email, password) {
      const session = await parse(await raw('POST', '/auth/login', { body: { email, password } }));
      accessToken = session.accessToken;
      return session;
    },
    async restoreSession() {
      return refresh(); // works after a page reload thanks to the cookie
    },
    async logout() {
      await raw('POST', '/auth/logout').catch(() => {});
      accessToken = null;
    },
  };
}
