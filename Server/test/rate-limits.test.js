import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';
import { createRateLimiter, getClientIp, rateLimitPolicies } from '../middleware/rateLimits.js';

let server;
let baseUrl;

before(async () => {
  const app = express();
  app.post('/limited', createRateLimiter({ windowMs: 60_000, limit: 2 }), (req, res) => res.json({ ok: true }));
  app.get('/normal', (req, res) => res.json({ ok: true }));
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

test('route policies use strict auth limits and reasonable payment/admin limits', () => {
  assert.deepEqual(rateLimitPolicies, {
    login: { windowMs: 15 * 60 * 1000, limit: 5 },
    registration: { windowMs: 60 * 60 * 1000, limit: 3 },
    paymentInitiation: { windowMs: 15 * 60 * 1000, limit: 10 },
    adminWrite: { windowMs: 15 * 60 * 1000, limit: 30 },
  });
});

test('requests within the limit pass, exceeded requests return 429 and Retry-After', async () => {
  const first = await fetch(`${baseUrl}/limited`, { method: 'POST' });
  const second = await fetch(`${baseUrl}/limited`, { method: 'POST' });
  const exceeded = await fetch(`${baseUrl}/limited`, { method: 'POST' });
  const data = await exceeded.json();

  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(exceeded.status, 429);
  assert.match(data.message, /too many requests/i);
  assert.ok(Number(exceeded.headers.get('retry-after')) > 0);
});

test('unlimited routes remain unaffected and forwarded client headers are ignored outside Vercel', async () => {
  const response = await fetch(`${baseUrl}/normal`);
  assert.equal(response.status, 200);

  const request = {
    get: (header) => header.toLowerCase() === 'x-forwarded-for' ? '198.51.100.20' : undefined,
    ip: '127.0.0.1',
    socket: { remoteAddress: '127.0.0.1' },
  };
  assert.equal(getClientIp(request, false), '127.0.0.1');
  assert.equal(getClientIp(request, true), '198.51.100.20');
});

test('spoofed X-Forwarded-For values do not create separate limiter identities outside Vercel', async () => {
  const send = (spoofedIp) => fetch(`${baseUrl}/limited`, {
    method: 'POST',
    headers: { 'X-Forwarded-For': spoofedIp },
  });

  // The previous test uses the same limiter instance. Its third attempt already
  // exceeded the limit, so changing this untrusted header cannot reset it.
  const response = await send('203.0.113.99');
  assert.equal(response.status, 429);
});
