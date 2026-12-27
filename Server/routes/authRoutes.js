import express from 'express';
import User from '../models/User.js';
import RefreshSession from '../models/RefreshSession.js';
import { signAccessToken } from '../config/jwt.js';
import { isAllowedClientOrigin } from '../config/clientOrigins.js';
import { createRefreshSession, rotateRefreshSession, revokeRefreshSession, REFRESH_TOKEN_TTL_MS } from '../services/refreshTokens.js';
import { loginRateLimit, registrationRateLimit } from '../middleware/rateLimits.js';
import { writeAuditEvent } from '../services/audit.js';

const router = express.Router();
const refreshCookieName = 'foodieRefreshToken';

function refreshCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: REFRESH_TOKEN_TTL_MS,
  };
}

function readRefreshCookie(req) {
  const cookie = req.get('Cookie')?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${refreshCookieName}=`));
  return cookie ? cookie.slice(refreshCookieName.length + 1) : '';
}

function allowClientOrigin(req, res) {
  if (isAllowedClientOrigin(req.get('Origin'))) return true;
  res.status(403).json({ message: 'This client is not allowed to use this authentication endpoint.' });
  return false;
}

function clearRefreshCookie(res) {
  const { maxAge, ...options } = refreshCookieOptions();
  res.clearCookie(refreshCookieName, options);
}

// POST /api/auth/register
router.post('/register', registrationRateLimit, async (req, res) => {
  try {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
      return res.status(400).json({ message: 'Enter a valid registration request.' });
    }
    const { name, email, password } = body;

    if (name === undefined || email === undefined || password === undefined) {
      await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
      return res.status(400).json({ message: 'Name, email, and password are required.' });
    }

    if (typeof name !== 'string' || typeof email !== 'string' || typeof password !== 'string') {
      await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
      return res.status(400).json({ message: 'Name, email, and password must be text.' });
    }

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanName || cleanName.length > 80) {
      await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
      return res.status(400).json({ message: 'Name must be 1 to 80 characters long.' });
    }
    if (cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
      return res.status(400).json({ message: 'Enter a valid email address of 254 characters or fewer.' });
    }
    if (password.length < 6 || password.length > 128) {
      await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
      return res.status(400).json({ message: 'Password must be 6 to 128 characters long.' });
    }

    const existingUser = await User.findOne({ email: cleanEmail });
    if (existingUser) {
      await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
      return res.status(409).json({ message: 'A user with this email already exists.' });
    }

    const user = await User.create({ name: cleanName, email: cleanEmail, password });
    await writeAuditEvent(req, { action: 'auth.register', outcome: 'success', actorId: user._id, targetId: String(user._id) });
    return res.status(201).json({
      message: 'User registered successfully.',
      user: { id: user._id, name: user.name, email: user.email, role: user.role },
    });
  } catch (error) {
    await writeAuditEvent(req, { action: 'auth.register', outcome: 'failure' });
    if (error?.code === 11000) return res.status(409).json({ message: 'A user with this email already exists.' });
    return res.status(500).json({ message: 'Unable to register user.' });
  }
});

// POST /api/auth/login
router.post('/login', loginRateLimit, async (req, res) => {
  let actorId = null;
  try {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure' });
      return res.status(400).json({ message: 'Enter a valid login request.' });
    }
    const { email, password } = body;

    if (email === undefined || password === undefined) {
      await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure' });
      return res.status(400).json({ message: 'Email and password are required.' });
    }
    if (typeof email !== 'string' || typeof password !== 'string') {
      await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure' });
      return res.status(400).json({ message: 'Email and password must be text.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure' });
      return res.status(400).json({ message: 'Enter a valid email address of 254 characters or fewer.' });
    }
    if (!password.length || password.length > 1024) {
      await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure' });
      return res.status(400).json({ message: 'Password must be 1 to 1024 characters long.' });
    }

    const user = await User.findOne({ email: cleanEmail });
    actorId = user?._id || null;
    if (!user || !(await user.comparePassword(password))) {
      await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure', actorId });
      return res.status(401).json({ message: 'Invalid email or password.' });
    }

    if (!process.env.JWT_SECRET) {
      await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure', actorId });
      return res.status(500).json({ message: 'Server authentication is not configured.' });
    }

    const token = signAccessToken(user._id.toString());
    const refresh = await createRefreshSession(RefreshSession, user._id);
    res.cookie(refreshCookieName, refresh.token, refreshCookieOptions());
    await writeAuditEvent(req, { action: 'auth.login', outcome: 'success', actorId: user._id });

    return res.json({
      message: 'Login successful.',
      token,
      user: { id: user._id, name: user.name, email: user.email, role: user.role },
    });
  } catch (error) {
    await writeAuditEvent(req, { action: 'auth.login', outcome: 'failure', actorId });
    return res.status(500).json({ message: 'Unable to log in.' });
  }
});

// POST /api/auth/refresh. Refresh credentials are opaque, single-use, and only
// sent in an HttpOnly, same-site cookie.
router.post('/refresh', async (req, res) => {
  if (!allowClientOrigin(req, res)) return;
  try {
    const rotated = await rotateRefreshSession(RefreshSession, readRefreshCookie(req));
    if (!rotated.ok) {
      if (rotated.reason === 'reuse') {
        await writeAuditEvent(req, { action: 'auth.refresh.reuse', outcome: 'failure', actorId: rotated.userId });
      }
      clearRefreshCookie(res);
      return res.status(401).json({ message: 'Refresh session is invalid or expired. Please log in again.' });
    }

    const user = await User.findById(rotated.userId).select('_id role');
    if (!user) {
      await revokeRefreshSession(RefreshSession, rotated.token);
      clearRefreshCookie(res);
      return res.status(401).json({ message: 'Account no longer exists.' });
    }

    res.cookie(refreshCookieName, rotated.token, refreshCookieOptions());
    return res.json({ token: signAccessToken(user._id.toString()) });
  } catch {
    clearRefreshCookie(res);
    return res.status(500).json({ message: 'Unable to refresh the authentication session.' });
  }
});

// POST /api/auth/logout. Revocation is idempotent and scoped to this login's
// refresh-token family.
router.post('/logout', async (req, res) => {
  if (!allowClientOrigin(req, res)) return;
  try {
    const actorId = await revokeRefreshSession(RefreshSession, readRefreshCookie(req));
    await writeAuditEvent(req, { action: 'auth.logout', outcome: 'success', actorId });
    clearRefreshCookie(res);
    return res.status(204).end();
  } catch {
    await writeAuditEvent(req, { action: 'auth.logout', outcome: 'failure' });
    clearRefreshCookie(res);
    return res.status(500).json({ message: 'Unable to log out.' });
  }
});

export default router;
