import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import Order from '../models/Order.js';
import AuditEvent from '../models/AuditEvent.js';
import RefreshSession from '../models/RefreshSession.js';
import User from '../models/User.js';
import authRoutes from '../routes/authRoutes.js';
import orderRoutes from '../routes/orderRoutes.js';
import authenticate from '../middleware/authMiddleware.js';
import { loginRateLimit, registrationRateLimit } from '../middleware/rateLimits.js';
import requestContext from '../middleware/requestContext.js';

const secret = 'auth-security-test-secret-not-for-production';
const userId = '507f1f77bcf86cd799439011';
let server;
let baseUrl;
let protectedExecutions = 0;
let createInput;
const auditEvents = [];
let auditWriteFails = false;
const storedOrders = [
  { _id: 'order-for-customer', user: userId, total: 320, paymentStatus: 'Paid', status: 'Pending' },
  { _id: 'order-for-someone-else', user: '507f191e810c19729de860ea', total: 500, paymentStatus: 'Pending', status: 'Preparing' },
];

const originalMethods = {
  userFindOne: User.findOne,
  userCreate: User.create,
  userFindById: User.findById,
  orderFind: Order.find,
  refreshSessionCreate: RefreshSession.create,
  auditCreate: AuditEvent.create,
};
const originalEnv = {
  JWT_SECRET: process.env.JWT_SECRET,
  JWT_ISSUER: process.env.JWT_ISSUER,
  JWT_AUDIENCE: process.env.JWT_AUDIENCE,
  JWT_LEGACY_COMPAT: process.env.JWT_LEGACY_COMPAT,
};

function signToken(payload = { id: userId, tokenUse: 'access' }, options = {}) {
  return jwt.sign(payload, options.secret || secret, {
    algorithm: options.algorithm || 'HS256',
    expiresIn: options.expiresIn || '5m',
    ...(options.issuer === undefined ? { issuer: 'foodie-api' } : { issuer: options.issuer }),
    ...(options.audience === undefined ? { audience: 'foodie-client' } : { audience: options.audience }),
    ...(options.subject === undefined ? { subject: userId } : { subject: options.subject }),
  });
}

async function getProtected(token) {
  protectedExecutions = 0;
  return fetch(`${baseUrl}/protected`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

async function assertRejectedToken(token) {
  const response = await getProtected(token);
  assert.equal(response.status, 401);
  assert.equal(protectedExecutions, 0);
}

before(async () => {
  process.env.JWT_SECRET = secret;
  process.env.JWT_ISSUER = 'foodie-api';
  process.env.JWT_AUDIENCE = 'foodie-client';
  process.env.JWT_LEGACY_COMPAT = 'true';

  User.findById = (id) => ({
    select: async () => id === userId ? { _id: userId, role: 'customer' } : null,
  });
  User.findOne = async ({ email }) => email === 'customer@example.com'
    ? { _id: userId, name: 'Test Customer', email, role: 'customer', comparePassword: async (password) => password === 'correct-password' }
    : null;
  User.create = async (input) => {
    createInput = input;
    return { _id: userId, ...input, role: 'customer' };
  };
  RefreshSession.create = async () => ({});
  AuditEvent.create = async (event) => {
    if (auditWriteFails) throw new Error('audit database unavailable');
    const saved = { ...event, timestamp: new Date() };
    auditEvents.push(saved);
    return saved;
  };
  Order.find = ({ user }) => ({
    sort: async () => storedOrders.filter((order) => order.user === String(user)),
  });

  const app = express();
  app.use(requestContext);
  app.use(express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: false, limit: '16kb' }));
  app.use('/api/auth', authRoutes);
  app.use('/api/orders', orderRoutes);
  app.get('/protected', authenticate, (req, res) => {
    protectedExecutions += 1;
    return res.json({ userId: req.user.id });
  });
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    return res.status(error.status || 500).json({ message: 'Invalid request body.' });
  });
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  User.findOne = originalMethods.userFindOne;
  User.create = originalMethods.userCreate;
  User.findById = originalMethods.userFindById;
  Order.find = originalMethods.orderFind;
  RefreshSession.create = originalMethods.refreshSessionCreate;
  AuditEvent.create = originalMethods.auditCreate;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test('registration validates fields and ignores a submitted role', async () => {
  createInput = undefined;
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '  Test Customer ', email: ' NEW-CUSTOMER@example.com ', password: 'correct-password', role: 'admin' }),
  });
  const data = await response.json();

  assert.equal(response.status, 201);
  assert.equal(data.user.role, 'customer');
  assert.deepEqual(createInput, { name: 'Test Customer', email: 'new-customer@example.com', password: 'correct-password' });
  assert.equal(Object.hasOwn(data.user, 'password'), false);
});

test('registration returns 400 for missing, wrong-type, invalid, or oversized fields', async () => {
  const invalidBodies = [
    {},
    { name: 12, email: 'customer@example.com', password: 'correct-password' },
    { name: 'Customer', email: {}, password: 'correct-password' },
    { name: 'Customer', email: 'invalid-email', password: 'correct-password' },
    { name: 'x'.repeat(81), email: 'customer@example.com', password: 'correct-password' },
    { name: 'Customer', email: 'customer@example.com', password: 'x'.repeat(129) },
  ];

  for (const body of invalidBodies) {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 400);
    registrationRateLimit.resetKey('127.0.0.1');
  }
});

test('login preserves valid behavior and returns a fully constrained access token', async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ' CUSTOMER@example.com ', password: 'correct-password' }),
  });
  const data = await response.json();
  const payload = jwt.verify(data.token, secret, {
    algorithms: ['HS256'],
    issuer: 'foodie-api',
    audience: 'foodie-client',
  });

  assert.equal(response.status, 200);
  assert.equal(payload.id, userId);
  assert.equal(payload.sub, userId);
  assert.equal(payload.tokenUse, 'access');
  assert.equal(typeof payload.exp, 'number');
  assert.equal(data.user.role, 'customer');
});

test('login returns 400 for malformed fields and 401 for invalid credentials', async () => {
  const malformed = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 12, password: 'correct-password' }),
  });
  const invalidCredentials = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'customer@example.com', password: 'wrong-password' }),
  });

  assert.equal(malformed.status, 400);
  assert.equal(invalidCredentials.status, 401);
});

test('JSON and URL-encoded request bodies over configured limits return 413', async () => {
  const jsonResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ padding: 'x'.repeat(33 * 1024) }),
  });
  const formResponse = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ padding: 'x'.repeat(17 * 1024) }),
  });

  assert.equal(jsonResponse.status, 413);
  assert.equal(formResponse.status, 413);
});

test('missing authorization token returns 401 without running the protected handler', async () => {
  await assertRejectedToken(null);
});

test('malformed JWT returns 401 without running the protected handler', async () => {
  await assertRejectedToken('not.a.jwt');
});

test('invalid JWT signature returns 401 without running the protected handler', async () => {
  await assertRejectedToken(signToken(undefined, { secret: 'different-test-secret' }));
});

test('expired JWT returns 401 without running the protected handler', async () => {
  await assertRejectedToken(signToken(undefined, { expiresIn: '-1s' }));
});

test('wrong JWT signing algorithm returns 401 without running the protected handler', async () => {
  await assertRejectedToken(signToken(undefined, { algorithm: 'HS384' }));
});

test('wrong JWT issuer returns 401 without running the protected handler', async () => {
  await assertRejectedToken(signToken(undefined, { issuer: 'other-api' }));
});

test('wrong JWT audience returns 401 without running the protected handler', async () => {
  await assertRejectedToken(signToken(undefined, { audience: 'other-client' }));
});

test('valid new and unexpired legacy tokens retain compatibility', async () => {
  const currentResponse = await getProtected(signToken());
  assert.equal(currentResponse.status, 200);
  assert.equal(protectedExecutions, 1);

  const legacyToken = jwt.sign({ id: userId }, secret, { algorithm: 'HS256', expiresIn: '5m' });
  const legacyResponse = await getProtected(legacyToken);
  assert.equal(legacyResponse.status, 200);
  assert.equal(protectedExecutions, 1);
});

test('customer order history returns only owned orders with separate payment and delivery states', async () => {
  const response = await fetch(`${baseUrl}/api/orders`, {
    headers: { Authorization: `Bearer ${signToken()}` },
  });
  const data = await response.json();

  assert.equal(response.status, 200);
  assert.deepEqual(data.orders.map((order) => order._id), ['order-for-customer']);
  assert.equal(data.orders[0].paymentStatus, 'Paid');
  assert.equal(data.orders[0].status, 'Pending');
});

test('login endpoint allows five attempts and then returns 429 with Retry-After', async () => {
  loginRateLimit.resetKey('127.0.0.1');
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unknown@example.com', password: 'wrong-password' }),
    });
    assert.equal(response.status, 401);
  }

  const exceeded = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'unknown@example.com', password: 'wrong-password' }),
  });
  assert.equal(exceeded.status, 429);
  assert.ok(Number(exceeded.headers.get('retry-after')) > 0);
});

test('registration endpoint allows three attempts and then returns 429', async () => {
  registrationRateLimit.resetKey('127.0.0.1');
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(response.status, 400);
  }

  const exceeded = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(exceeded.status, 429);
  assert.ok(Number(exceeded.headers.get('retry-after')) > 0);
});

test('auth audit events record outcomes and request IDs without sensitive request data', async () => {
  auditEvents.length = 0;
  loginRateLimit.resetKey('127.0.0.1');
  registrationRateLimit.resetKey('127.0.0.1');

  const registration = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Audit Test', email: 'audit-test@example.com', password: 'secret-registration-password' }),
  });
  assert.equal(registration.status, 201);
  const failedRegistration = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 12, email: 'audit-test@example.com', password: 'secret-registration-password' }),
  });
  assert.equal(failedRegistration.status, 400);

  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'customer@example.com', password: 'correct-password' }),
  });
  assert.equal(login.status, 200);
  const loginData = await login.json();
  const refreshToken = login.headers.get('set-cookie')?.match(/foodieRefreshToken=([^;]*)/)?.[1];
  const failedLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'customer@example.com', password: 'wrong-password-secret' }),
  });
  assert.equal(failedLogin.status, 401);

  assert.deepEqual(auditEvents.map(({ action, outcome }) => [action, outcome]), [
    ['auth.register', 'success'],
    ['auth.register', 'failure'],
    ['auth.login', 'success'],
    ['auth.login', 'failure'],
  ]);
  for (const event of auditEvents) {
    assert.ok(event.requestId);
    assert.ok(event.timestamp instanceof Date);
    assert.deepEqual(Object.keys(event).sort(), ['action', 'actorId', 'outcome', 'requestId', 'targetId', 'timestamp']);
    assert.equal(JSON.stringify(event).includes('password'), false);
    assert.equal(JSON.stringify(event).includes('audit-test@example.com'), false);
    assert.equal(JSON.stringify(event).includes('foodieRefreshToken'), false);
  }
  const serializedEvents = JSON.stringify(auditEvents);
  assert.equal(serializedEvents.includes(loginData.token), false);
  assert.equal(serializedEvents.includes(refreshToken), false);
  assert.equal(serializedEvents.includes('Audit Test'), false);
  assert.equal(auditEvents[0].actorId, userId);
  assert.equal(auditEvents[0].targetId, userId);
});

test('audit database failures do not change registration or login responses', async () => {
  auditWriteFails = true;
  try {
    registrationRateLimit.resetKey('127.0.0.1');
    loginRateLimit.resetKey('127.0.0.1');
    const registration = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Audit Failure', email: 'audit-failure@example.com', password: 'correct-password' }),
    });
    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'customer@example.com', password: 'correct-password' }),
    });
    assert.equal(registration.status, 201);
    assert.equal(login.status, 200);
  } finally {
    auditWriteFails = false;
  }
});
