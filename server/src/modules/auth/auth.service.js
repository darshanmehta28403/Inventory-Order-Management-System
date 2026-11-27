import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { User } from '../users/user.model.js';
import { RefreshToken } from './refreshToken.model.js';
import { signAccessToken } from './tokens.js';
import { randomToken, sha256 } from '../../lib/hash.js';
import { UnauthorizedError } from '../../lib/errors.js';
import { config } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

const BCRYPT_ROUNDS = config.isTest ? 4 : 12;
// Compared against when the email does not exist, so a login for an unknown
// email takes the same time as a wrong password (no user enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);

export const hashPassword = (plain) => bcrypt.hash(plain, BCRYPT_ROUNDS);

async function issueRefreshToken(userId, family, meta) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  await RefreshToken.create({ tokenHash: sha256(token), user: userId, family, expiresAt, ...meta });
  return { token, expiresAt };
}

function sessionPayload(user, refresh) {
  return {
    accessToken: signAccessToken(user),
    refreshToken: refresh.token,
    refreshExpiresAt: refresh.expiresAt,
    user: user.toJSON(),
  };
}

export async function login({ email, password }, meta = {}) {
  const user = await User.findOne({ email: email.toLowerCase() }).select('+passwordHash');
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  // Same message for "no such user", "wrong password" and "disabled".
  if (!user || !ok || !user.isActive) throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');

  user.lastLoginAt = new Date();
  await user.save();
  const refresh = await issueRefreshToken(user._id, crypto.randomUUID(), meta);
  return sessionPayload(user, refresh);
}

/**
 * Refresh token ROTATION with REUSE DETECTION.
 *
 * 1. Atomically mark the presented token as revoked, but only if it is not
 *    revoked yet (findOneAndUpdate with revokedAt:null). Two concurrent refreshes
 *    with the same token -> only one wins.
 * 2. If no live token matched but the token exists and is revoked, someone is
 *    replaying an old token: revoke the whole family (attacker AND victim must
 *    log in again). This is the OAuth 2.0 Security BCP recommendation.
 */
export async function refresh(presentedToken, meta = {}) {
  if (!presentedToken) throw new UnauthorizedError('Missing refresh token', 'INVALID_REFRESH_TOKEN');
  const tokenHash = sha256(presentedToken);
  const newToken = randomToken();
  const newHash = sha256(newToken);

  const current = await RefreshToken.findOneAndUpdate(
    { tokenHash, revokedAt: null, expiresAt: { $gt: new Date() } },
    { $set: { revokedAt: new Date(), replacedByHash: newHash } },
    { new: true },
  );

  if (!current) {
    const existing = await RefreshToken.findOne({ tokenHash });
    if (existing?.revokedAt) {
      await RefreshToken.updateMany({ family: existing.family, revokedAt: null }, { $set: { revokedAt: new Date() } });
      logger.warn({ userId: existing.user.toString(), family: existing.family }, 'Refresh token reuse detected - family revoked');
    }
    throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
  }

  const user = await User.findById(current.user);
  if (!user || !user.isActive) throw new UnauthorizedError('Account disabled', 'INVALID_REFRESH_TOKEN');

  const expiresAt = new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  await RefreshToken.create({ tokenHash: newHash, user: user._id, family: current.family, expiresAt, ...meta });
  return sessionPayload(user, { token: newToken, expiresAt });
}

export async function logout(presentedToken) {
  if (!presentedToken) return;
  const token = await RefreshToken.findOne({ tokenHash: sha256(presentedToken) });
  if (token) await RefreshToken.updateMany({ family: token.family, revokedAt: null }, { $set: { revokedAt: new Date() } });
}
