import mongoose from 'mongoose';

const auditEventSchema = new mongoose.Schema({
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  action: {
    type: String,
    required: true,
    enum: [
      'auth.login',
      'auth.register',
      'auth.logout',
      'auth.refresh.reuse',
      'admin.food.create',
      'admin.food.update',
      'admin.food.delete',
      'admin.order.status.update',
    ],
  },
  outcome: { type: String, required: true, enum: ['success', 'failure'] },
  targetId: { type: String, default: null, maxlength: 128 },
  timestamp: { type: Date, default: Date.now, immutable: true },
  requestId: { type: String, required: true, maxlength: 64 },
}, { versionKey: false });

auditEventSchema.index({ timestamp: -1 });
auditEventSchema.index({ actorId: 1, timestamp: -1 });

export default mongoose.model('AuditEvent', auditEventSchema);
