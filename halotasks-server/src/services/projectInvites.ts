import type { ClientSession } from 'mongoose';
import ProjectInvite from '../models/ProjectInvite.model';
import User from '../models/User.model';
import { INVITE_TTL_MS, MAX_PENDING_INVITES } from '../config/projectLimits';
import { generateInviteToken, hashInviteToken } from '../utils/inviteToken';
import { appOrigin, buildInvitationMessage, inviteLink } from '../utils/invitationMessage';
import { getEmailService } from './emailService';
import { withProjectLock } from './membershipTransaction';
import { authorize, outcome, refuse } from './projectMembership';
import { appendProjectEvent } from './projectTaskWrites';

// Sending, listing and revoking invitations (P3). Sending and revoking each write in a transaction under the project's
// membership lock and check the caller's permission again inside it, like every other membership change; so they take
// turns with accept, leave, remove, transfer, archive and each other. Listing only reads and relies on the route's check.
// The token and the link are never returned or logged: the e-mail is the only place they go. Sending never looks the
// invited address up among the accounts, so no answer depends on whether it has one or already belongs to the project.

export type DeliveryStatus = 'sent' | 'failed' | 'unknown';

export type InviteRecord = {
  _id: unknown;
  email: string;
  status: 'pending' | 'accepted' | 'revoked';
  invitedBy: unknown;
  issuedAt: Date;
  expiresAt: Date;
};

export const toInviteView = (invite: InviteRecord, now: Date = new Date()) => ({
  id: String(invite._id),
  email: invite.email,
  status: invite.status,
  expired: invite.status === 'pending' && invite.expiresAt.getTime() <= now.getTime(),
  invitedBy: String(invite.invitedBy),
  sentAt: invite.issuedAt,
  expiresAt: invite.expiresAt,
});

/** The client origin to link to, when an invitation could actually be delivered; else null (nothing may be created). */
const deliveryOrigin = (): string | null =>
  getEmailService().isConfigured() ? appOrigin(process.env.APP_BASE_URL) : null;

/**
 * Gives the one pending invitation for (project, address) a new token and expiry, creating it if there is none. The old
 * link stops working when this commits. Must run under the project lock, which every write to an invitation holds: that is
 * what keeps the row and the count from changing underneath. The unique partial index stays as the backstop.
 */
async function storeInvite(projectId: string, email: string, invitedBy: string, tokenHash: string, session: ClientSession) {
  // Taken under the lock, so it follows the order of commits as far as the clock does. Accepting needs it to be strictly
  // later than a removal: a same-millisecond tie, or a server whose clock is behind, leaves the invitation unusable until
  // it is sent again (it fails closed).
  const now = new Date();
  const link = { tokenHash, invitedBy, issuedAt: now, expiresAt: new Date(now.getTime() + INVITE_TTL_MS) };
  const existing = (await ProjectInvite.findOne({ projectId, email, status: 'pending' }).session(session).lean()) as InviteRecord | null;

  // A resend of a live invitation adds nothing; a new row, or reviving an expired one, adds to the count.
  if (!existing || existing.expiresAt.getTime() <= now.getTime()) {
    const live = await ProjectInvite.countDocuments({ projectId, status: 'pending', expiresAt: { $gt: now } }).session(session);
    if (live >= MAX_PENDING_INVITES) refuse('INVITE_LIMIT_REACHED');
  }

  if (!existing) {
    const [created] = await ProjectInvite.create([{ projectId, email, status: 'pending' as const, ...link }], { session });
    return created.toObject() as unknown as InviteRecord;
  }
  const rotated = (await ProjectInvite.findOneAndUpdate(
    { _id: existing._id, status: 'pending' },
    { $set: link },
    { session, returnDocument: 'after', runValidators: true },
  ).lean()) as InviteRecord | null;
  if (!rotated) throw new Error('A pending invitation changed while the project lock was held');
  return rotated;
}

/**
 * Stores the invitation and, only after that has committed, e-mails it. No transaction is open while the provider is
 * being waited on, and nothing is mailed if the write did not commit. The invitation can still be revoked or replaced
 * between the commit and the delivery; the mailed link is then already dead.
 */
export async function sendInvitation(projectId: string, inviterId: string, email: string) {
  const origin = deliveryOrigin();
  if (!origin) return { ok: false as const, error: 'INVITATIONS_UNAVAILABLE' as const };

  // Outside the transaction: the driver may run the callback again, and every attempt must store the token that is mailed.
  const token = generateInviteToken();
  const tokenHash = hashInviteToken(token);
  const stored = await outcome(() =>
    withProjectLock(projectId, async (project, session) => {
      await authorize(project, inviterId, 'member.invite', session);
      // The stored name, not the one in the sign-in token.
      const inviter = await User.findById(inviterId).select('name').session(session).lean();
      const invite = await storeInvite(projectId, email, inviterId, tokenHash, session);
      // Never the address (D10: no personal data in activity); the Owner sees it on the invitation list.
      await appendProjectEvent(projectId, { type: 'invite.sent', actorId: inviterId }, session);
      return { invite, projectName: project!.name, inviterName: inviter?.name ?? '' };
    }),
  );
  if (!stored.ok) return stored;
  const { invite, projectName, inviterName } = stored.value;

  // 'definite-only' (D11): after an ambiguous failure nothing else is tried, so one request sends at most one e-mail.
  const result = await getEmailService().send(
    buildInvitationMessage({
      to: email,
      inviterName,
      projectName,
      link: inviteLink(origin, token),
      days: INVITE_TTL_MS / (24 * 60 * 60 * 1000),
    }),
    'definite-only',
  );
  // The invitation is kept whatever happened: 'unknown' may well have been delivered. Inviting again resends.
  const delivery: DeliveryStatus = result.status === 'sent' ? 'sent' : result.status === 'unknown' ? 'unknown' : 'failed';

  return { ok: true as const, value: { invitation: toInviteView(invite), delivery } };
}

/** Invitations not yet accepted or revoked, newest link first, expired ones included and marked. */
export async function listPendingInvitations(projectId: string) {
  const invites = (await ProjectInvite.find({ projectId, status: 'pending' })
    .select('email status invitedBy issuedAt expiresAt')
    .sort({ issuedAt: -1, _id: -1 })
    .lean()) as unknown as InviteRecord[];
  const now = new Date();
  return invites.map((invite) => toInviteView(invite, now));
}

/**
 * Revokes a pending invitation of THIS project. Under the same lock as sending, accepting and removal, so each of those
 * happens entirely before or after it. Repeating a revoke succeeds. It ends this invitation only: an invitation to the same
 * address sent after it is a new one.
 */
export const revokeInvitation = (projectId: string, actorId: string, inviteId: string) =>
  outcome(() =>
    withProjectLock(projectId, async (project, session) => {
      await authorize(project, actorId, 'member.invite', session);
      const invite = await ProjectInvite.findOne({ _id: inviteId, projectId }).select('status').session(session).lean();
      if (!invite) return refuse('INVITATION_NOT_FOUND');
      if (invite.status === 'accepted') refuse('INVITATION_ALREADY_ACCEPTED');
      if (invite.status === 'pending') {
        await ProjectInvite.updateOne(
          { _id: inviteId, projectId, status: 'pending' },
          { $set: { status: 'revoked', revokedAt: new Date() } },
          { session, runValidators: true },
        );
        await appendProjectEvent(projectId, { type: 'invite.revoked', actorId }, session);
      }
      return null;
    }),
  );
