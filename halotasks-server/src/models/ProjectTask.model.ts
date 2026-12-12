import { Error as MongooseError, Query, Schema, model } from 'mongoose';
import { outboxField } from './outboxEvent.schema';
import { DESCRIPTION_MAX_LENGTH, DUE_TIME_PATTERN, TAGS_MAX_COUNT, TAG_MAX_LENGTH, TASK_PRIORITIES, TITLE_MAX_LENGTH } from '../utils/taskValidators';

/**
 * A task of a project (P5a, D1 = separate collection). It has NO `userId`: a project task is reachable only through a
 * project the caller is an active member of, so no personal query shape ({ userId }) can ever match one. Documents are
 * soft-deleted (`deletedAt`), never removed (D12). Registered only when PROJECTS_ENABLED is "true".
 *
 * Writes: ONLY services/projectTaskWrites.ts creates or updates these documents (a structure test enforces it). Every
 * committed change to an existing document increments `rev` in the SAME single-document write, which is what the list
 * version token is made of (R2): see utils/projectTaskVersion.ts.
 *
 * Due dates and times (R1): `dueDate` is a calendar day: the validator accepts only a real "YYYY-MM-DD" and it is stored as that
 * day's UTC-midnight instant (utils/projectTaskValidators.ts) and `dueTime` is a floating wall-clock time "HH:mm" that belongs to NO time zone. Members in different zones see the
 * same string. The server stores and returns exactly what it validated and never converts it; clients must show it as
 * entered and never build an instant from a project task's date and time. A deadline "17:30" is therefore a different real
 * moment for each member's zone: a team spanning zones has to agree what zone it means (the title or description can say).
 * No reminder uses it. See docs/context.md, "Project task due times".
 */

export const PROJECT_TASK_STATUSES = ['open', 'closed'] as const;
export type ProjectTaskStatus = (typeof PROJECT_TASK_STATUSES)[number];

export const DUE_TIME_NEEDS_DUE_DATE_MESSAGE = 'dueTime requires a dueDate';

const needsDueDateError = (value: unknown): MongooseError.ValidationError => {
  const error = new MongooseError.ValidationError();
  error.addError('dueTime', new MongooseError.ValidatorError({ message: DUE_TIME_NEEDS_DUE_DATE_MESSAGE, path: 'dueTime', value, type: 'user defined' }));
  return error;
};

const isMissing = (value: unknown): boolean => value === undefined || value === null;
const STORED_DUE_DATE = { dueDate: { $exists: true, $ne: null } };

const markerSchema = new Schema(
  { id: { type: String, required: true }, fp: { type: String, required: true }, by: { type: Schema.Types.ObjectId, required: true } },
  { _id: false },
);

const projectTaskSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, immutable: true },
    title: { type: String, required: true, trim: true, minlength: 1, maxlength: TITLE_MAX_LENGTH },
    description: { type: String, default: '', trim: true, maxlength: DESCRIPTION_MAX_LENGTH },
    priority: { type: String, enum: TASK_PRIORITIES, default: 'medium' },
    tags: {
      type: [{ type: String, maxlength: TAG_MAX_LENGTH }],
      default: [],
      validate: { validator: (value: unknown[]) => value.length <= TAGS_MAX_COUNT, message: `tags cannot have more than ${TAGS_MAX_COUNT} entries` },
    },
    // A calendar day (R1). Never converted between zones.
    dueDate: { type: Date },
    // A floating wall-clock time "HH:mm" (R1): no zone, never converted. Never set without a dueDate.
    dueTime: { type: String, match: DUE_TIME_PATTERN },
    status: { type: String, enum: PROJECT_TASK_STATUSES, default: 'open' },
    closedAt: { type: Date },
    closedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    deletedAt: { type: Date },
    deletedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    /** Attribution, and an input to the close rule (D5.2). Never changes. */
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    /** Create idempotency (Q4): the client's id for the create and a fingerprint of what it asked for. Never change. */
    createMutationId: { type: String, required: true, immutable: true },
    createFp: { type: String, required: true, immutable: true },
    /** The last applied edit/close/reopen/delete/restore mutations, written in the SAME write as the change. Never returned. */
    appliedMutations: { type: [markerSchema], select: false, default: undefined },
    /** Activity events waiting to be projected (P6, D10): appended in the SAME write as the change, removed by the projector. Never returned. */
    outbox: outboxField,
    /** Incremented by every committed change, in the same write (R2). Never returned. */
    rev: { type: Number, required: true, default: 0 },
  },
  { timestamps: true },
);

// Lists: open tasks, closed tasks and the Owner's deleted list, newest first.
projectTaskSchema.index({ projectId: 1, status: 1, deletedAt: 1, createdAt: 1 });
// Create dedupe (Q4): one task per (project, creator, client mutation id). Concurrent duplicates fail on this index.
projectTaskSchema.index({ projectId: 1, createdBy: 1, createMutationId: 1 }, { unique: true, partialFilterExpression: { createMutationId: { $type: 'string' } } });
// The version token (R2): a covered per-project aggregate of count and sum of `rev`.
projectTaskSchema.index({ projectId: 1, rev: 1 });
// The sweeper (P6c) finds documents with an undrained outbox; a quiet system has none, so this index is empty.
projectTaskSchema.index({ projectId: 1 }, { partialFilterExpression: { 'outbox.0': { $exists: true } } });

// Documents: a time with no date is never stored.
function enforceOnDocument(this: { dueTime?: unknown; dueDate?: unknown }) {
  if (!isMissing(this.dueTime) && isMissing(this.dueDate)) throw needsDueDateError(this.dueTime);
}
projectTaskSchema.pre('validate', enforceOnDocument);
projectTaskSchema.pre('save', enforceOnDocument);

type UpdateShape = { $set?: Record<string, unknown>; $unset?: Record<string, unknown> } & Record<string, unknown>;

// The one update path project code uses is findOneAndUpdate (the write module). Clearing the date clears the time with it;
// setting a time without a date in the same update is refused; setting a time against the STORED date makes the write
// conditional on that date still being there (so a concurrent removal cannot slip in between).
projectTaskSchema.pre('findOneAndUpdate', function (this: Query<unknown, unknown>) {
  const update = this.getUpdate() as UpdateShape | null;
  if (!update) return;
  if (Array.isArray(update)) throw new Error('Aggregation-pipeline updates are not supported on project tasks');
  const set = update.$set ?? {};
  const unset = update.$unset ?? {};
  const setsTime = !isMissing(set.dueTime);
  const setsDate = !isMissing(set.dueDate);
  const removesDate = 'dueDate' in unset || ('dueDate' in set && isMissing(set.dueDate));
  if (setsTime && removesDate) throw needsDueDateError(set.dueTime);
  if (removesDate) {
    delete set.dueTime;
    update.$unset = { ...unset, dueTime: 1 };
    return;
  }
  if (setsTime && !setsDate) this.and([STORED_DUE_DATE]);
});

// Every other write path is refused: the invariants above and the single write module depend on it.
projectTaskSchema.pre(['updateOne', 'updateMany', 'replaceOne', 'findOneAndReplace', 'findOneAndDelete', 'deleteOne', 'deleteMany', 'insertMany', 'bulkWrite'] as never, function () {
  throw new Error('Project tasks are written only through services/projectTaskWrites.ts (create and findOneAndUpdate)');
});

export default model('ProjectTask', projectTaskSchema);
