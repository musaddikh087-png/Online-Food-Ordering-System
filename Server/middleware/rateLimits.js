import { isIP } from 'node:net';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

const minute = 60 * 1000;
const hour = 60 * minute;

export const rateLimitPolicies = Object.freeze({
  login: { windowMs: 15 * minute, limit: 5 },
  registration: { windowMs: hour, limit: 3 },
  paymentInitiation: { windowMs: 15 * minute, limit: 10 },
  adminWrite: { windowMs: 15 * minute, limit: 30 },
});

export function getClientIp(req, isVercel = process.env.VERCEL === '1') {
  // Vercel overwrites this platform header with the public client IP. Do not
  // enable Express trust proxy globally or use arbitrary forwarded headers.
  const vercelIp = isVercel ? req.get('x-forwarded-for')?.trim() : '';
  if (vercelIp && isIP(vercelIp)) return vercelIp;

  // With trust proxy left disabled, req.ip comes from the direct connection.
  return req.ip || req.socket.remoteAddress || 'unknown';
}

export function createRateLimiter({ windowMs, limit }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(getClientIp(req)),
    handler: (req, res) => res.status(429).json({
      message: 'Too many requests. Please wait before trying again.',
    }),
  });
}

export const loginRateLimit = createRateLimiter(rateLimitPolicies.login);
export const registrationRateLimit = createRateLimiter(rateLimitPolicies.registration);
export const paymentInitiationRateLimit = createRateLimiter(rateLimitPolicies.paymentInitiation);
export const adminWriteRateLimit = createRateLimiter(rateLimitPolicies.adminWrite);
