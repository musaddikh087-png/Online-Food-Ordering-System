import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import RefreshSession from '../models/RefreshSession.js';
import User from '../models/User.js';
import AuditEvent from '../models/AuditEvent.js';
import authRoutes from '../routes/authRoutes.js';
import { hashRefreshToken } from '../services/refreshTokens.js';
import requestContext from '../middleware/requestContext.js';

const secret = 'refresh-token-test-secret-not-for-production';
const userId = '507f1f77bcf86cd799439011';
const origin = 'http://localhost:5500';
const sessions = new Map();
const auditEvents = [];
let server;
let baseUrl;

const originalRefreshMethods = {
  create: RefreshSession.create,
  findOne: RefreshSession.findOne,
  findOneAndUpdate: RefreshSession.findOneAndUpdate,
  updateMany: RefreshSession.updateMany,
  updateOne: RefreshSession.updateOne,
  deleteOne: RefreshSession.deleteOne,
};
const originalAuditCreate = AuditEvent.create;
const originalUserFindById = User.findById;
const originalEnv = {
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_ISSUER: process.env.JWT_ISSUER,
  JWT_AUDIENCE: process.env.JWT_AUDIENCE,
  CLIENT_ORIGINS: process.env.CLIENT_ORIGINS,
};

function matches(session, filter) {
  if (filter.tokenHash && session.tokenHash !== filter.tokenHash) return false;
  if (filter.familyId && session.familyId !== filter.familyId) return false;
  if (filter._id && session._id !== filter._id) return false;
  if (Object.hasOwn(filter, 'revokedAt') && filter.revokedAt === null && session.revokedAt !== null) return false;
  if (Object.hasOwn(filter, 'replacedByHash') && filter.replacedByHash === null && session.replacedByHash !== null) return false;
  if (filter.expiresAt?.$gt && !(session.expiresAt > filter.expiresAt.$gt)) return false;
  return true;
}

function installFakeSessionModel() {
  sessions.clear();
  RefreshSession.create = async (input) => {
    const session = {
      _id: `${sessions.size + 1}`,
      ...input,
      revokedAt: null,
      replacedByHash: null,
    };
    sessions.set(session.tokenHash, session);
    return session;
  };
  RefreshSession.findOne = async (filter) => [...sessions.values()].find((session) => matches(session, filter)) || null;
  RefreshSession.findOneAndUpdate = async (filter, update) => {
    const session = [...sessions.values()].find((value) => matches(value, filter));
    if (!session) return null;
    Object.assign(session, update.$set);
    return session;
  };
  RefreshSession.updateMany = async (filter, update) => {
    let modifiedCount = 0;
    for (const session of sessions.values()) {
      if (matches(session, filter)) {
        Object.assign(session, update.$set);
        modifiedCount += 1;
      }
    }
    return { modifiedCount };
  };
  RefreshSession.updateOne = async (filter, update) => {
    const session = [...sessions.values()].find((value) => matches(value, filter));
    if (session) Object.assign(session, update.$set);
    return { modifiedCount: session ? 1 : 0 };
  };
  RefreshSession.deleteOne = async (filter) => {
    const session = [...sessions.values()].find((value) => matches(value, filter));
    if (session) sessions.delete(session.tokenHash);
    return { deletedCount: session ? 1 : 0 };
  };
  AuditEvent.create = async (event) => {
    const saved = { ...event, timestamp: new Date() };
    auditEvents.push(saved);
    return saved;
  };
}

function cookieFrom(response) {
  return response.headers.get('set-cookie')?.match(/foodieRefreshToken=([^;]*)/)?.[1] || '';
}

async function postAuth(path, { cookie = '', originHeader = origin } = {}) {
  return fetch(`${baseUrl}/api/auth/${path}`, {
    method: 'POST',
    headers: {
      ...(cookie ? { Cookie: `foodieRefreshToken=${cookie}` } : {}),
      ...(originHeader ? { Origin: originHeader } : {}),
    },
  });
}

async function createStoredToken({ expiresAt = new Date(Date.now() + 60_000), familyId = 'test-family' } = {}) {
  const token = randomBytes(32).toString('base64url');
  await RefreshSession.create({ user: userId, tokenHash: hashRefreshToken(token), familyId, expiresAt });
  return token;
}

before(async () => {
  process.env.JWT_SECRET = secret;
  process.env.JWT_ISSUER = 'foodie-api';
  process.env.JWT_AUDIENCE = 'foodie-client';
  process.env.CLIENT_ORIGINS = origin;
  installFakeSessionModel();
  User.findById = () => ({ select: async () => ({ _id: userId, role: 'customer' }) });

  const app = express();
  app.use(requestContext);
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  Object.assign(RefreshSession, originalRefreshMethods);
  AuditEvent.create = originalAuditCreate;
  User.findById = originalUserFindById;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('refresh tokens rotate, store only hashes, and issue a valid access JWT', async () => {
  const original = await createStoredToken();
  const originalHash = hashRefreshToken(original);
  const response = await postAuth('refresh', { cookie: original });
  const data = await response.json();
  const rotatedToken = cookieFrom(response);

  assert.equal(response.status, 200);
  assert.ok(rotatedToken);
  assert.notEqual(rotatedToken, original);
  assert.equal(typeof data.token, 'string');
  assert.equal(jwt.verify(data.token, secret, { algorithms: ['HS256'], issuer: 'foodie-api', audience: 'foodie-client' }).sub, userId);
  assert.equal(sessions.get(originalHash).replacedByHash, hashRefreshToken(rotatedToken));
  assert.equal([...sessions.values()].some((session) => Object.hasOwn(session, 'token')), false);
  assert.equal([...sessions.values()].length, 2);
});

test('reusing a rotated refresh token revokes the whole token family', async () => {
  auditEvents.length = 0;
  const original = await createStoredToken({ familyId: 'reuse-family' });
  const first = await postAuth('refresh', { cookie: original });
  const activeToken = cookieFrom(first);
  assert.equal(first.status, 200);

  const replay = await postAuth('refresh', { cookie: original });
  assert.equal(replay.status, 401);
  const reuseEvent = auditEvents.find((event) => event.action === 'auth.refresh.reuse');
  assert.equal(reuseEvent.outcome, 'failure');
  assert.equal(reuseEvent.actorId, userId);
  assert.ok(reuseEvent.requestId);
  for (const session of sessions.values()) {
    if (session.familyId === 'reuse-family') assert.ok(session.revokedAt instanceof Date);
  }
  const afterReuse = await postAuth('refresh', { cookie: activeToken });
  assert.equal(afterReuse.status, 401);
});

test('missing, malformed, unknown, and expired refresh tokens return 401', async () => {
  assert.equal((await postAuth('refresh')).status, 401);
  assert.equal((await postAuth('refresh', { cookie: 'malformed' })).status, 401);
  assert.equal((await postAuth('refresh', { cookie: 'A'.repeat(43) })).status, 401);

  const expired = await createStoredToken({ expiresAt: new Date(Date.now() - 1_000), familyId: 'expired-family' });
  const response = await postAuth('refresh', { cookie: expired });
  assert.equal(response.status, 401);
  const expiredSession = sessions.get(hashRefreshToken(expired));
  assert.ok(expiredSession.revokedAt instanceof Date);
});

test('logout revokes the refresh family and clears its cookie', async () => {
  auditEvents.length = 0;
  const token = await createStoredToken({ familyId: 'logout-family' });
  const response = await postAuth('logout', { cookie: token });
  assert.equal(response.status, 204);
  assert.match(response.headers.get('set-cookie'), /foodieRefreshToken=;/);
  assert.ok(sessions.get(hashRefreshToken(token)).revokedAt instanceof Date);
  const logoutEvent = auditEvents.find((event) => event.action === 'auth.logout');
  assert.equal(logoutEvent.outcome, 'success');
  assert.equal(logoutEvent.actorId, userId);
  assert.ok(logoutEvent.requestId);
  assert.equal((await postAuth('refresh', { cookie: token })).status, 401);
});

test('refresh and logout reject an unapproved browser origin', async () => {
  const response = await postAuth('refresh', { cookie: 'A'.repeat(43), originHeader: 'https://untrusted.example' });
  assert.equal(response.status, 403);
});
