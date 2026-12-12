import mongoose, { type ClientSession } from 'mongoose';
import Project from '../models/Project.model';
import { drainQuietly } from './projectActivityOutbox';
import type { ProjectRecord } from './projects';

// The one way membership changes are written (P3): a multi-document transaction that first takes the project's membership
// lock. Needs a replica set (every Atlas cluster is one); a standalone mongod refuses, and nothing is written.

/** Thrown inside a transaction to abort it with a known refusal: nothing the transaction wrote is kept. */
export class Refusal<Code extends string> extends Error {
  constructor(readonly code: Code) {
    super(code);
  }
}

export class TransactionsUnavailableError extends Error {
  constructor() {
    super('This MongoDB deployment does not support transactions (a replica set is required)');
  }
}

type ServerErrorShape = { code?: unknown; message?: unknown; originalError?: unknown } | null | undefined;

// IllegalOperation, as a standalone server answers the first operation of a transaction.
const isIllegalTransaction = (error: ServerErrorShape) =>
  error?.code === 20 && /Transaction numbers are only allowed/.test(String(error.message));

// That first operation is a write, and for a write the driver replaces code 20 with its own "does not support retryable
// writes" error, which has no code: the server's answer is then only on `originalError`.
const isStandaloneRefusal = (error: unknown) =>
  isIllegalTransaction(error as ServerErrorShape) ||
  isIllegalTransaction((error as ServerErrorShape)?.originalError as ServerErrorShape);

/**
 * Writes to the project document, which is what makes the lock real: another transaction (or a plain archive) that
 * touches the same project either waits for this one to finish or forces this one to start again on fresh data. Without it,
 * two transactions reading the same rows and writing different ones could both commit (write skew). Must be the FIRST
 * operation of the transaction. `updatedAt` is left alone. null = no such project.
 */
const lockProject = async (projectId: string, session: ClientSession) =>
  (await Project.findOneAndUpdate(
    { _id: projectId },
    { $inc: { membershipRevision: 1 } },
    { session, timestamps: false, returnDocument: 'after' },
  ).lean()) as ProjectRecord | null;

/**
 * Runs `work` in a transaction that holds the project's membership lock. The driver runs it again after a transient
 * conflict, so `work` must read everything it decides on through `session`, and have no effect outside the database.
 * Operations on one session must not run in parallel.
 */
export async function withProjectLock<T>(
  projectId: string,
  work: (project: ProjectRecord | null, session: ClientSession) => Promise<T>,
): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(
      async () => {
        result = await work(await lockProject(projectId, session), session);
      },
      { readPreference: 'primary', readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } },
    );
    // Committed (P6b): project the events the change appended. Never throws; a failure leaves them for the next trigger.
    await drainQuietly({ kind: 'project', filter: { _id: projectId } });
    return result;
  } catch (error) {
    if (isStandaloneRefusal(error)) throw new TransactionsUnavailableError();
    throw error;
  } finally {
    await session.endSession();
  }
}
