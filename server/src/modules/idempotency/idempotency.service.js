import { IdempotencyKey } from './idempotency.model.js';
import { isDuplicateKeyError } from '../../lib/db.js';
import { ConflictError, UnprocessableError } from '../../lib/errors.js';

const RETENTION_MS = 24 * 60 * 60 * 1000; // keys are remembered for 24h (TTL index cleans up)
const LOCK_TIMEOUT_MS = 60 * 1000; // an IN_PROGRESS record older than this is considered abandoned

/**
 * Idempotency protocol (same idea as Stripe's Idempotency-Key header):
 *
 *  begin()    -> insert {key, IN_PROGRESS} relying on a UNIQUE index.
 *                The insert is the lock: exactly one concurrent request wins.
 *     duplicate + different body hash  -> 422 IDEMPOTENCY_KEY_REUSED (client bug)
 *     duplicate + COMPLETED            -> REPLAY the stored response
 *     duplicate + IN_PROGRESS (fresh)  -> 409 IDEMPOTENCY_IN_PROGRESS (retry later)
 *     duplicate + IN_PROGRESS (stale)  -> take over the lock (original process crashed)
 *  complete() -> called INSIDE the business transaction, so the stored
 *                response commits atomically with the order.
 *  abandon()  -> on failure the transaction rolled back, nothing happened, so
 *                the key is released and an identical retry may execute again.
 *
 * Every lock carries a token (lockedAt). complete() only succeeds if the token
 * still matches; if a slow request lost its lock to a takeover, its commit
 * fails and its transaction aborts -> the operation can never run twice.
 */
export async function begin({ key, userId, scope, requestHash }, attempt = 0) {
  const lockedAt = new Date();
  try {
    const record = await IdempotencyKey.create({
      key,
      user: userId,
      scope,
      requestHash,
      lockedAt,
      expiresAt: new Date(Date.now() + RETENTION_MS),
    });
    return { state: 'NEW', id: record._id, lockedAt };
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
  }

  const existing = await IdempotencyKey.findOne({ user: userId, scope, key });
  if (!existing) {
    // It was abandoned between our insert and our read - just try again once.
    if (attempt < 1) return begin({ key, userId, scope, requestHash }, attempt + 1);
    throw new ConflictError('Could not acquire idempotency key, please retry', 'IDEMPOTENCY_IN_PROGRESS');
  }

  if (existing.requestHash !== requestHash) {
    throw new UnprocessableError(
      'This Idempotency-Key was already used with a different request body',
      'IDEMPOTENCY_KEY_REUSED',
    );
  }

  if (existing.status === 'COMPLETED') return { state: 'REPLAY', response: existing.response };

  if (Date.now() - existing.lockedAt.getTime() > LOCK_TIMEOUT_MS) {
    const newLock = new Date();
    const taken = await IdempotencyKey.findOneAndUpdate(
      { _id: existing._id, status: 'IN_PROGRESS', lockedAt: existing.lockedAt },
      { $set: { lockedAt: newLock } },
      { new: true },
    );
    if (taken) return { state: 'NEW', id: taken._id, lockedAt: newLock };
  }

  throw new ConflictError('A request with this Idempotency-Key is already being processed', 'IDEMPOTENCY_IN_PROGRESS');
}

export async function complete(lock, response, session) {
  const res = await IdempotencyKey.updateOne(
    { _id: lock.id, status: 'IN_PROGRESS', lockedAt: lock.lockedAt },
    { $set: { status: 'COMPLETED', response } },
    { session },
  );
  if (res.matchedCount === 0) {
    // Throwing here aborts the surrounding business transaction.
    throw new ConflictError('Idempotency lock was lost, request aborted', 'IDEMPOTENCY_LOCK_LOST');
  }
}

export async function abandon(lock) {
  await IdempotencyKey.deleteOne({ _id: lock.id, status: 'IN_PROGRESS', lockedAt: lock.lockedAt });
}
