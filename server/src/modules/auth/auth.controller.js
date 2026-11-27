import * as authService from './auth.service.js';
import { User } from '../users/user.model.js';
import { config } from '../../config/env.js';
import { NotFoundError } from '../../lib/errors.js';

export const REFRESH_COOKIE = 'ims_rt';

function cookieOptions(expires) {
  return {
    httpOnly: true, // not readable by JavaScript -> not stealable through XSS
    secure: config.isProduction || config.COOKIE_SAMESITE === 'none',
    sameSite: config.COOKIE_SAMESITE,
    path: '/api/v1/auth', // only sent to auth endpoints, not to every API call
    ...(expires ? { expires } : {}),
  };
}

const meta = (req) => ({ ip: req.ip, userAgent: req.get('user-agent')?.slice(0, 200) });

function sendSession(res, session, status = 200) {
  res.cookie(REFRESH_COOKIE, session.refreshToken, cookieOptions(session.refreshExpiresAt));
  // The refresh token is deliberately NOT in the body: browsers only get it as an httpOnly cookie.
  res.status(status).json({ accessToken: session.accessToken, user: session.user });
}

export async function login(req, res) {
  sendSession(res, await authService.login(req.valid.body, meta(req)));
}

export async function refresh(req, res) {
  const token = req.cookies?.[REFRESH_COOKIE] || req.valid.body?.refreshToken;
  sendSession(res, await authService.refresh(token, meta(req)));
}

export async function logout(req, res) {
  await authService.logout(req.cookies?.[REFRESH_COOKIE] || req.valid.body?.refreshToken);
  res.clearCookie(REFRESH_COOKIE, cookieOptions());
  res.status(204).end();
}

export async function me(req, res) {
  const user = await User.findById(req.user.id);
  if (!user) throw new NotFoundError('User');
  res.json({ user });
}
