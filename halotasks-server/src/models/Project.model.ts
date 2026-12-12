import { Schema, model } from 'mongoose';
import { outboxField } from './outboxEvent.schema';
import { PROJECT_DESCRIPTION_MAX_LENGTH, PROJECT_NAME_MAX_LENGTH } from '../config/projectLimits';
import { PROJECT_STATUSES } from '../utils/projectPermissions';

/**
 * A project (Issue #70, Team/Projects P2). It has no `userId`: access comes ONLY from an active ProjectMember row, so a
 * project without one is unreachable through the API. Projects are archived, never deleted (D12).
 * Registered only when PROJECTS_ENABLED is "true" (this file is reached only through the lazily loaded router).
 */
const projectSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: PROJECT_NAME_MAX_LENGTH },
    description: { type: String, required: false, trim: true, maxlength: PROJECT_DESCRIPTION_MAX_LENGTH },
    status: { type: String, enum: PROJECT_STATUSES, required: true, default: 'active' },
    /** Present only while archived. */
    archivedAt: { type: Date, required: false },
    /**
     * The membership lock (P3). Every membership transaction increments it first, so two of them on one project, or one of
     * them and an archive, cannot both commit from the same view of the project. Never returned by the API.
     */
    membershipRevision: { type: Number, required: true, default: 0 },
    /** Activity events waiting to be projected (P6b, D10): appended in the SAME write or transaction as the change. Never returned. */
    outbox: outboxField,
    /** Attribution only. It grants nothing: authorization never reads it. */
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  },
  { timestamps: true },
);

// The sweeper (P6c) finds projects with an undrained outbox; a quiet system has none, so this index is empty.
projectSchema.index({ status: 1 }, { partialFilterExpression: { 'outbox.0': { $exists: true } } });

export default model('Project', projectSchema);
