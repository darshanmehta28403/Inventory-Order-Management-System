import crypto from 'node:crypto';

/**
 * Deterministic JSON serialisation: object keys are sorted recursively so that
 * {a:1,b:2} and {b:2,a:1} produce the same string. Used to fingerprint request
 * bodies for idempotency (same key + different body = client bug).
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sha256(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function fingerprint(value) {
  return sha256(canonicalJson(value));
}

export function randomToken(bytes = 48) {
  return crypto.randomBytes(bytes).toString('base64url');
}
