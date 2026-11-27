import mongoose from 'mongoose';

/**
 * Stored in MongoDB (not Redis) on purpose: the COMPLETED record is written in
 * the SAME transaction as the order. Either both exist or neither does, so a
 * crash between "order saved" and "key saved" is impossible.
 */
const idempotencySchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    scope: { type: String, required: true }, // e.g. "POST /orders"
    requestHash: { type: String, required: true },
    status: { type: String, enum: ['IN_PROGRESS', 'COMPLETED'], default: 'IN_PROGRESS' },
    lockedAt: { type: Date, default: Date.now },
    response: {
      statusCode: Number,
      body: mongoose.Schema.Types.Mixed,
    },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);

// A key is unique per user + endpoint; two users may (accidentally) pick the same key.
idempotencySchema.index({ user: 1, scope: 1, key: 1 }, { unique: true });
idempotencySchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const IdempotencyKey = mongoose.model('IdempotencyKey', idempotencySchema);
