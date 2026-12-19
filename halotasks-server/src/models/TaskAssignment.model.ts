import { Schema, model } from 'mongoose';
import { outboxField } from './outboxEvent.schema';
import { ASSIGNMENT_STATUSES } from '../utils/projectAssignmentValidators';

/**
 * Who a project task is assigned to (P5b, D5, Q8). One row per (task, user), kept for life: unassigning sets `removedAt`
 * (soft, D12), assigning again revives the same row. Separate from ProjectTask on purpose: an assignment write touches only its
 * own row, so it never takes part in the task's conflict check (C2). `userId` here is the ASSIGNEE; the row is reachable only
 * through a project the caller is an active member of. Registered only when PROJECTS_ENABLED is "true".
 *
 * Writes: ONLY services/projectTaskWrites.ts creates or updates these documents (a structure test enforces it), and it adds
 * `$inc: { rev: 1 }` to every update in the SAME single-document write (R2), so the list version token sees the change.
 * A repeated target-state request that changes nothing writes nothing and does not move `rev`.
 *
 * Read-time rule (D5.5): an assignee is returned only while the row is not removed AND the user is an active member of the
 * project now. Nothing is written when a member leaves or is removed.
 */

const assignmentSchema = new Schema(
  {
    // Denormalized so a later phase (My Work) can query by user without a join. Never changes.
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, immutable: true },
    taskId: { type: Schema.Types.ObjectId, ref: 'ProjectTask', required: true, immutable: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    status: { type: String, enum: ASSIGNMENT_STATUSES, default: 'todo' },
    /** Set when the status becomes done, cleared otherwise. */
    doneAt: { type: Date },
    /** Set when unassigned; absent while assigned. */
    removedAt: { type: Date },
    /**
     * The activity event that made this row assigned: set in the SAME write that creates or revives the row (services/projectTaskWrites.ts).
     * An unassign leaves it; a later revive overwrites it. A delivery that was queued for an earlier incarnation no longer matches. Never returned.
     */
    assignedEventId: { type: String },
    /** Who added (or last re-added) the assignee. */
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** Activity events waiting to be projected (P6, D10): appended in the SAME write as the change, removed by the projector. Never returned. */
    outbox: outboxField,
    /** Incremented by every committed change, in the same write (R2). Never returned. */
    rev: { type: Number, required: true, default: 0 },
  },
  { timestamps: true },
);

// One row per (task, user), enforced by the database: a concurrent double assign cannot create two.
assignmentSchema.index({ taskId: 1, userId: 1 }, { unique: true });
// Reading the assignees of a page of tasks.
assignmentSchema.index({ projectId: 1, taskId: 1, removedAt: 1 });
// My Work (P7a, D8): the viewer's open assignments across their projects, one query per open status. Every field before
// projectId is an equality, so the scan walks only open rows in (projectId, _id) order and stops at the limit: a long history of
// done rows is never examined, and the first MY_WORK_ASSIGNMENT_READ_CAP rows are a stable, documented selection.
assignmentSchema.index({ userId: 1, status: 1, removedAt: 1, projectId: 1, _id: 1 }, { name: 'userWork' });
// The version token (R2): a covered per-project aggregate of count and sum of `rev`.
assignmentSchema.index({ projectId: 1, rev: 1 });
// The sweeper (P6c) finds rows with an undrained outbox; a quiet system has none, so this index is empty.
assignmentSchema.index({ projectId: 1 }, { partialFilterExpression: { 'outbox.0': { $exists: true } } });

// Every write path but create and findOneAndUpdate is refused: the invariants above and the single write module depend on it.
assignmentSchema.pre(['updateOne', 'updateMany', 'replaceOne', 'findOneAndReplace', 'findOneAndDelete', 'deleteOne', 'deleteMany', 'insertMany', 'bulkWrite'] as never, function () {
  throw new Error('Task assignments are written only through services/projectTaskWrites.ts (create and findOneAndUpdate)');
});

export default model('TaskAssignment', assignmentSchema);
