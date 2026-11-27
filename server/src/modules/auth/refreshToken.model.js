import mongoose from 'mongoose';

/**
 * Refresh tokens are opaque random strings. Only their SHA-256 hash is stored,
 * so a database leak does not hand out valid sessions.
 *
 * `family` groups a chain of rotated tokens. If an already-rotated token is
 * presented again (stolen + replayed), the whole family is revoked.
 */
const refreshTokenSchema = new mongoose.Schema(
  {
    tokenHash: { type: String, required: true, unique: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    family: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedByHash: { type: String, default: null },
    userAgent: String,
    ip: String,
  },
  { timestamps: true },
);

// TTL index: MongoDB deletes expired tokens automatically (checked ~every 60s).
refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RefreshToken = mongoose.model('RefreshToken', refreshTokenSchema);
