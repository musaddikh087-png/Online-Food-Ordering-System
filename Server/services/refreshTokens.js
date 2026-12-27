import { createHash, randomBytes } from 'node:crypto';

export const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function hashRefreshToken(token) {
  return createHash('sha256').update(token).digest('hex');
}

function generateRefreshToken() {
  return randomBytes(32).toString('base64url');
}

export async function createRefreshSession(RefreshSession, userId, now = new Date()) {
  const token = generateRefreshToken();
  const tokenHash = hashRefreshToken(token);
  const familyId = randomBytes(16).toString('hex');
  await RefreshSession.create({
    user: userId,
    tokenHash,
    familyId,
    expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
  });
  return { token, expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS) };
}

async function revokeFamily(RefreshSession, familyId, now) {
  await RefreshSession.updateMany(
    { familyId, revokedAt: null },
    { $set: { revokedAt: now } },
  );
}

export async function rotateRefreshSession(RefreshSession, token, now = new Date()) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 100) {
    return { ok: false, reason: 'invalid' };
  }

  const tokenHash = hashRefreshToken(token);
  const current = await RefreshSession.findOne({ tokenHash });
  if (!current) return { ok: false, reason: 'invalid' };

  if (current.replacedByHash) {
    await revokeFamily(RefreshSession, current.familyId, now);
    return { ok: false, reason: 'reuse', userId: current.user };
  }
  if (current.revokedAt) return { ok: false, reason: 'revoked' };
  if (!(current.expiresAt instanceof Date) || current.expiresAt <= now) {
    await RefreshSession.updateOne({ _id: current._id, revokedAt: null }, { $set: { revokedAt: now } });
    return { ok: false, reason: 'expired' };
  }

  const nextToken = generateRefreshToken();
  const nextHash = hashRefreshToken(nextToken);
  await RefreshSession.create({
    user: current.user,
    tokenHash: nextHash,
    familyId: current.familyId,
    expiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
  });

  const consumed = await RefreshSession.findOneAndUpdate(
    { _id: current._id, revokedAt: null, replacedByHash: null, expiresAt: { $gt: now } },
    { $set: { revokedAt: now, replacedByHash: nextHash } },
    { new: false },
  );
  if (!consumed) {
    await RefreshSession.deleteOne({ tokenHash: nextHash });
    const latest = await RefreshSession.findOne({ tokenHash });
    if (latest?.replacedByHash) {
      await revokeFamily(RefreshSession, latest.familyId, now);
      return { ok: false, reason: 'reuse', userId: latest.user };
    }
    return { ok: false, reason: 'revoked' };
  }

  return { ok: true, token: nextToken, userId: current.user };
}

export async function revokeRefreshSession(RefreshSession, token, now = new Date()) {
  if (typeof token !== 'string' || token.length < 40 || token.length > 100) return null;
  const current = await RefreshSession.findOne({ tokenHash: hashRefreshToken(token) });
  if (current) await revokeFamily(RefreshSession, current.familyId, now);
  return current?.user || null;
}
