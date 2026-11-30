import { Schema, model } from 'mongoose';

export const INVITE_STATUSES = ['pending', 'accepted', 'revoked'] as const;
export type InviteStatus = (typeof INVITE_STATUSES)[number];

/**
 * An invitation to join a project (P3, D11). Only the SHA-256 of the token is stored; the token itself exists in the
 * e-mail and in the accept request. Expiry is not a status: a pending row past `expiresAt` is unusable, and inviting the
 * same address again reuses it with a new token. Whoever accepts joins as a member, so no role is stored.
 */
const projectInviteSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, immutable: true },
    /** Normalised (trimmed, lower case). Only the account with this address can accept. */
    email: { type: String, required: true, immutable: true, trim: true, lowercase: true },
    tokenHash: { type: String, required: true },
    status: { type: String, enum: INVITE_STATUSES, required: true, default: 'pending' },
    /** Who sent the current link. */
    invitedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    /** When the current link was issued (reset by a resend). */
    issuedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true },
    acceptedBy: { type: Schema.Types.ObjectId, ref: 'User', required: false },
    acceptedAt: { type: Date, required: false },
    revokedAt: { type: Date, required: false },
  },
  { timestamps: true },
);

// The accept lookup.
projectInviteSchema.index({ tokenHash: 1 }, { unique: true });
// One pending invitation per project and address. Also serves the pending list and count (by its projectId prefix).
projectInviteSchema.index({ projectId: 1, email: 1 }, { unique: true, partialFilterExpression: { status: 'pending' } });

export default model('ProjectInvite', projectInviteSchema);
