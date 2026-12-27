import { randomUUID } from 'node:crypto';
import AuditEvent from '../models/AuditEvent.js';

export function writeAuditEvent(req, { action, outcome, actorId = null, targetId = null }) {
  try {
    if (!req.requestId) req.requestId = randomUUID();
    const safeTargetId = typeof targetId === 'string' && /^[a-f\d]{24}$/i.test(targetId) ? targetId : null;
    const write = AuditEvent.create({
      actorId: actorId || null,
      action,
      outcome,
      targetId: safeTargetId,
      requestId: req.requestId,
    });
    Promise.resolve(write).catch(() => {});
  } catch {
    // Audit storage must never change the outcome of the application request.
  }
}
