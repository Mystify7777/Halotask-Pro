import { Schema, model } from 'mongoose';
import { MEMBER_STATUSES, PROJECT_ROLES } from '../utils/projectPermissions';

/**
 * Who belongs to a project (Issue #70). One row per (project, user), kept for life: leaving or being removed changes
 * `status`, it never deletes the row (D11, D12). Only an `active` row grants access. An invitation is not a member
 * status; it lives on its own document (ProjectInvite).
 */
const projectMemberSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, immutable: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    role: { type: String, enum: PROJECT_ROLES, required: true },
    status: { type: String, enum: MEMBER_STATUSES, required: true, default: 'active' },
    joinedAt: { type: Date, required: true, default: Date.now },
    /**
     * When the member last left or was removed; absent while active. An invitation issued at or before this moment can
     * never bring them back.
     */
    endedAt: { type: Date, required: false },
  },
  { timestamps: true },
);

// One membership per user per project, enforced by the database. Also serves the per-request access lookup and (by its
// projectId prefix) the member list.
projectMemberSchema.index({ projectId: 1, userId: 1 }, { unique: true });
// At most one active owner per project. "At least one" comes from the writes: only an ownership transfer changes an owner
// row, and it demotes and promotes in one transaction (services/projectMembership.ts).
projectMemberSchema.index({ projectId: 1 }, { unique: true, partialFilterExpression: { role: 'owner', status: 'active' } });
// "My active projects" and the ownership count.
projectMemberSchema.index({ userId: 1, status: 1 });

export default model('ProjectMember', projectMemberSchema);
