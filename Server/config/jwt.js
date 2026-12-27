import jwt from 'jsonwebtoken';

export const JWT_ALGORITHM = 'HS256';

export function getJwtSettings(env = process.env) {
  return {
    secret: env.JWT_SECRET,
    issuer: env.JWT_ISSUER || 'foodie-api',
    audience: env.JWT_AUDIENCE || 'foodie-client',
    allowLegacyTokens: env.JWT_LEGACY_COMPAT !== 'false',
  };
}

export function signAccessToken(userId, env = process.env) {
  const { secret, issuer, audience } = getJwtSettings(env);
  if (!secret) throw new Error('JWT_SECRET is not configured.');

  return jwt.sign(
    { id: userId, tokenUse: 'access' },
    secret,
    {
      algorithm: JWT_ALGORITHM,
      expiresIn: '1d',
      subject: userId,
      issuer,
      audience,
    }
  );
}

export function verifyAccessToken(token, env = process.env) {
  const { secret, issuer, audience, allowLegacyTokens } = getJwtSettings(env);
  if (!secret) throw new Error('JWT_SECRET is not configured.');

  try {
    const payload = jwt.verify(token, secret, {
      algorithms: [JWT_ALGORITHM],
      issuer,
      audience,
    });
    if (
      typeof payload !== 'object'
      || typeof payload.exp !== 'number'
      || typeof payload.id !== 'string'
      || payload.sub !== payload.id
      || payload.tokenUse !== 'access'
    ) {
      throw new Error('Invalid access token claims.');
    }
    return payload;
  } catch (strictVerificationError) {
    if (!allowLegacyTokens) throw strictVerificationError;

    // Legacy login tokens carried only { id, iat, exp }. They remain accepted
    // through their existing one-day expiry, but new or partially claimed
    // tokens must satisfy all strict checks above.
    const payload = jwt.verify(token, secret, { algorithms: [JWT_ALGORITHM] });
    const hasNewClaims = ['iss', 'aud', 'sub', 'tokenUse'].some((claim) => Object.hasOwn(payload, claim));
    if (
      hasNewClaims
      || typeof payload.id !== 'string'
      || typeof payload.exp !== 'number'
    ) {
      throw strictVerificationError;
    }
    return payload;
  }
}
