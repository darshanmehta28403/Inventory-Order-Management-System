import jwt from 'jsonwebtoken';
import { config } from '../../config/env.js';

const ISSUER = 'ims-api';
const AUDIENCE = 'ims-client';

export function signAccessToken(user) {
  return jwt.sign({ role: user.role, name: user.name }, config.JWT_ACCESS_SECRET, {
    subject: String(user._id ?? user.id),
    expiresIn: config.ACCESS_TOKEN_TTL,
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithm: 'HS256',
  });
}

export function verifyAccessToken(token) {
  // Pinning the algorithm prevents "alg: none" / algorithm-confusion attacks.
  return jwt.verify(token, config.JWT_ACCESS_SECRET, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'] });
}
