import { Schema, model } from 'mongoose';
import { ACTIVITY_RETENTION_DAYS } from '../config/projectLimits';
import { ACTIVITY_TYPES } from '../utils/projectActivityTypes';

/**
 * One entry of a project's activity feed (P6, D10). Produced ONLY by the projector in services/projectActivityOutbox.ts from an
 * outbox record that a state change appended in its own write. `eventId` is globally unique (G2): projecting the same event twice
 * finds the first entry and does nothing. Entries are never updated (no route and no code path edits one). The name fields are
 * snapshots taken when the entry was projected, so a later rename or a departed member never rewrites history.
 * Registered only when PROJECTS_ENABLED is "true". Personal history (CompletionRecord, DayHistory) is not involved (D2.4).
 */
const activitySchema = new Schema(
  {
    eventId: { type: String, required: true, immutable: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, immutable: true },
    type: { type: String, enum: ACTIVITY_TYPES, required: true, immutable: true },
    /** Server commit time of the change (G4): taken once by the write that appended the event. */
    at: { type: Date, required: true, immutable: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    actorName: { type: String, default: '' },
    taskId: { type: Schema.Types.ObjectId, ref: 'ProjectTask', immutable: true },
    targetUserId: { type: Schema.Types.ObjectId, ref: 'User', immutable: true },
    targetName: { type: String },
    /** Small, already validated facts (a title snapshot, changed field names). Never a description, an address or a token. */
    data: { type: Schema.Types.Mixed },
  },
  { timestamps: false, minimize: false },
);

// G2: the invariant the projector relies on. A second projection of one event fails here and is treated as "already done".
activitySchema.index({ eventId: 1 }, { unique: true });
// The feed of one project, newest first (read by GET /activity, P6d).
activitySchema.index({ projectId: 1, at: -1, eventId: -1 });

// Assignment notifications (P8b) find recent `task.assigned` entries by type and time, newest first (the `_id` tie-break makes a page
// boundary exact). Without it the materializer would scan the whole feed.
activitySchema.index({ type: 1, at: -1, _id: -1 }, { name: 'typeAt' });

// Retention (P6c, D13): MongoDB's TTL monitor removes entries older than ACTIVITY_RETENTION_DAYS. The per-project count cap is the
// sweeper's own delete (activityStore.trim in services/projectActivityOutbox.ts, a native deleteMany: the one delete path in code).
activitySchema.index({ at: 1 }, { expireAfterSeconds: ACTIVITY_RETENTION_DAYS * 24 * 60 * 60 });

// Only create. Nothing ever edits an entry, and no Mongoose delete is allowed.
activitySchema.pre(
  ['updateOne', 'updateMany', 'replaceOne', 'findOneAndUpdate', 'findOneAndReplace', 'findOneAndDelete', 'deleteOne', 'deleteMany', 'insertMany', 'bulkWrite'] as never,
  function () {
    throw new Error('Project activity entries are only created, by services/projectActivityOutbox.ts');
  },
);

export default model('ProjectActivity', activitySchema);
