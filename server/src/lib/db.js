import mongoose from 'mongoose';
import { config } from '../config/env.js';
import { logger } from './logger.js';

mongoose.set('strictQuery', true);

export async function connectDatabase(uri = config.MONGO_URI) {
  mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 20,
  });
  logger.info({ db: mongoose.connection.name }, 'MongoDB connected');
  return mongoose.connection;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}

/**
 * Runs `work(session)` inside a multi-document ACID transaction.
 *
 * - session.withTransaction() automatically RETRIES the whole callback on
 *   TransientTransactionError (e.g. a WriteConflict when two orders touch the
 *   same inventory document at the same time) and retries the commit on
 *   UnknownTransactionCommitResult.
 * - Because the callback can run more than once it must have NO side effects
 *   outside the database (no queue pushes, no emails). Those happen after commit.
 * - Throwing inside the callback aborts the transaction and rethrows the error.
 */
export async function runInTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(
      async () => {
        result = await work(session);
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' },
        readPreference: 'primary',
      },
    );
    return result;
  } finally {
    await session.endSession();
  }
}

export function isDuplicateKeyError(err) {
  return err?.code === 11000;
}
