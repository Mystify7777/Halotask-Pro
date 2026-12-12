import type { ClientSession } from 'mongoose';
import ProjectInvite from '../models/ProjectInvite.model';
import ProjectMember from '../models/ProjectMember.model';
import User from '../models/User.model';
import { MAX_ACTIVE_MEMBERS } from '../config/projectLimits';
import { can, type MemberStatus, type ProjectAction, type ProjectRole } from '../utils/projectPermissions';
import { hashInviteToken } from '../utils/inviteToken';
import { normalizeEmail } from '../utils/validators';
import { ActivityBacklogError } from '../utils/projectActivityEvents';
import { Refusal, withProjectLock } from './membershipTransaction';
import { drainQuietly } from './projectActivityOutbox';
import { appendProjectEvent } from './projectTaskWrites';
import { toProjectView, type ProjectRecord } from './projects';

// Accept, leave, remove and ownership transfer (P3), and the checks every membership write shares (projectInvites.ts uses
// them for sending and revoking). Each is one transaction under the project's membership lock, and
// decides on what it reads inside it: the permission check the route already ran is repeated there, because membership may
// have changed in between. `userId` for the actor is always the authenticated one.

export type MembershipError =
  | 'INVITATION_INVALID'
  | 'PROJECT_ARCHIVED'
  | 'MEMBER_LIMIT_REACHED'
  | 'PROJECT_NOT_FOUND'
  | 'FORBIDDEN'
  | 'OWNER_CANNOT_LEAVE'
  | 'CANNOT_REMOVE_SELF'
  | 'ALREADY_OWNER'
  | 'MEMBER_NOT_FOUND'
  | 'INVITATIONS_UNAVAILABLE'
  | 'INVITE_LIMIT_REACHED'
  | 'INVITATION_NOT_FOUND'
  | 'INVITATION_ALREADY_ACCEPTED'
  | 'ACTIVITY_BACKLOG';

export type Outcome<T> = { ok: true; value: T } | { ok: false; error: MembershipError };

type MemberRow = { _id: unknown; role: ProjectRole; status: MemberStatus; endedAt?: Date | null };
type InviteRow = {
  _id: unknown;
  projectId: unknown;
  email: string;
  status: 'pending' | 'accepted' | 'revoked';
  issuedAt: Date;
  expiresAt: Date;
  acceptedBy?: unknown;
};

export const refuse = (code: MembershipError): never => {
  throw new Refusal<MembershipError>(code);
};

export async function outcome<T>(run: () => Promise<T>): Promise<Outcome<T>> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { ok: true, value: await run() };
    } catch (error) {
      if (error instanceof Refusal) return { ok: false, error: error.code as MembershipError };
      // P6b (G5): the project's outbox was full, so the transaction aborted and nothing was written. Make room once and run
      // the whole change again; a second failure is the caller's 503.
      if (error instanceof ActivityBacklogError && error.projectId) {
        if (attempt > 0) return { ok: false, error: 'ACTIVITY_BACKLOG' };
        await drainQuietly({ kind: 'project', filter: { _id: error.projectId } });
        continue;
      }
      throw error;
    }
  }
}

const memberRow = async (projectId: string, userId: string, session: ClientSession) =>
  (await ProjectMember.findOne({ projectId, userId }).select('role status endedAt').session(session).lean()) as MemberRow | null;

const accountEmail = async (userId: string, session: ClientSession): Promise<string | null> => {
  const user = await User.findById(userId).select('email').session(session).lean();
  return user ? normalizeEmail(user.email) : null;
};

/** The actor's ACTIVE row, re-read under the lock and put through can() again. */
export async function authorize(project: ProjectRecord | null, userId: string, action: ProjectAction, session: ClientSession) {
  if (!project) return refuse('PROJECT_NOT_FOUND');
  const row = await memberRow(String(project._id), userId, session);
  if (!row || row.status !== 'active') return refuse('PROJECT_NOT_FOUND');
  if (!can(row, action, project)) refuse(can(row, action, { status: 'active' }) ? 'PROJECT_ARCHIVED' : 'FORBIDDEN');
  return row;
}

/**
 * Accepts an invitation for the signed-in account (D11). The invitation is consumed and the membership written together or
 * not at all.
 *
 * Everything wrong with the invitation itself is the one INVITATION_INVALID: unknown, expired, revoked, used by someone
 * else, addressed to a different e-mail, or issued before this person last left or was removed. Only a caller who holds a
 * live invitation addressed to them can learn that the project is archived or full, and neither consumes it.
 *
 * An active member is answered with success and nothing changes: their role is kept and a pending invitation stays
 * unused. That also makes repeating a successful accept harmless.
 */
export async function acceptInvitation(userId: string, token: string) {
  const tokenHash = hashInviteToken(token);
  // Only to learn which project to lock; everything is decided on the copy read inside the transaction.
  const found = await ProjectInvite.findOne({ tokenHash }).select('projectId').lean();
  if (!found) return { ok: false as const, error: 'INVITATION_INVALID' as const };
  const projectId = String(found.projectId);

  return outcome(() =>
    withProjectLock(projectId, async (project, session) => {
      const invite = (await ProjectInvite.findOne({ tokenHash }).session(session).lean()) as InviteRow | null;
      const email = await accountEmail(userId, session);
      if (!project || !invite || String(invite.projectId) !== projectId || email === null || email !== invite.email) {
        return refuse('INVITATION_INVALID');
      }

      const now = new Date();
      const live = invite.status === 'pending' && invite.expiresAt.getTime() > now.getTime();
      const usedByCaller = invite.status === 'accepted' && String(invite.acceptedBy) === userId;
      if (!live && !usedByCaller) refuse('INVITATION_INVALID');

      const row = await memberRow(projectId, userId, session);
      if (row?.status === 'active') return { project: toProjectView(project, row.role), alreadyMember: true };

      if (!live) refuse('INVITATION_INVALID');
      // Left or removed: only an invitation issued afterwards brings them back. A row with no endedAt is refused.
      if (row && !(row.endedAt && invite.issuedAt.getTime() > row.endedAt.getTime())) refuse('INVITATION_INVALID');
      if (project.status !== 'active') refuse('PROJECT_ARCHIVED');
      if ((await ProjectMember.countDocuments({ projectId, status: 'active' }).session(session)) >= MAX_ACTIVE_MEMBERS) {
        refuse('MEMBER_LIMIT_REACHED');
      }

      if (row) {
        // Always as a member: someone who was an owner before does not get that back.
        const rejoined = await ProjectMember.updateOne(
          { _id: row._id, status: row.status },
          { $set: { role: 'member', status: 'active', joinedAt: now }, $unset: { endedAt: '' } },
          { session, runValidators: true },
        );
        if (rejoined.matchedCount !== 1) refuse('INVITATION_INVALID');
      } else {
        await ProjectMember.create([{ projectId, userId, role: 'member', status: 'active', joinedAt: now }], { session });
      }

      const consumed = await ProjectInvite.updateOne(
        { _id: invite._id, tokenHash, status: 'pending' },
        { $set: { status: 'accepted', acceptedBy: userId, acceptedAt: now } },
        { session, runValidators: true },
      );
      if (consumed.matchedCount !== 1) refuse('INVITATION_INVALID');

      // One event for the whole accept: the person joined (the invitation's use is part of it).
      await appendProjectEvent(projectId, { type: 'member.joined', actorId: userId, targetUserId: userId }, session);
      return { project: toProjectView(project, 'member'), alreadyMember: false };
    }),
  );
}

/** Revokes this project's pending invitations to the address of that account. Returns how many it actually revoked. */
async function revokePendingInvites(projectId: string, userId: string, session: ClientSession): Promise<number> {
  const email = await accountEmail(userId, session);
  if (email === null) return 0;
  const revoked = await ProjectInvite.updateMany(
    { projectId, email, status: 'pending' },
    { $set: { status: 'revoked', revokedAt: new Date() } },
    { session, runValidators: true },
  );
  return revoked.modifiedCount;
}

/**
 * Ends one member's membership. The filter says `role: 'member'`, so neither leaving nor removal can ever take away an
 * owner. Invitations still pending for that account's address are revoked with it.
 */
async function endMembership(projectId: string, userId: string, status: 'left' | 'removed', session: ClientSession): Promise<{ ended: boolean; revoked: number }> {
  const now = new Date();
  const ended = await ProjectMember.updateOne(
    { projectId, userId, role: 'member', status: 'active' },
    { $set: { status, endedAt: now } },
    { session, runValidators: true },
  );
  if (ended.matchedCount !== 1) return { ended: false, revoked: 0 };

  return { ended: true, revoked: await revokePendingInvites(projectId, userId, session) };
}

/** One invite.revoked event per invitation actually revoked, in the caller's transaction. */
async function recordRevocations(projectId: string, actorId: string, targetId: string, revoked: number, session: ClientSession) {
  for (let i = 0; i < revoked; i += 1) {
    await appendProjectEvent(projectId, { type: 'invite.revoked', actorId, targetUserId: targetId }, session);
  }
}

/** Leaving is allowed on an archived project too (D12). An owner transfers ownership first. */
export const leaveProject = (projectId: string, userId: string) =>
  outcome(() =>
    withProjectLock(projectId, async (project, session) => {
      const row = await authorize(project, userId, 'project.read', session);
      if (row.role !== 'member') refuse('OWNER_CANNOT_LEAVE');
      const { ended, revoked } = await endMembership(projectId, userId, 'left', session);
      if (!ended) refuse('PROJECT_NOT_FOUND');
      await appendProjectEvent(projectId, { type: 'member.left', actorId: userId, targetUserId: userId }, session);
      await recordRevocations(projectId, userId, userId, revoked, session);
      return null;
    }),
  );

/**
 * Removes someone else. For someone who has already left or been removed this also succeeds: any invitation to their
 * address that is still pending, sent since they went, is revoked, and their row (status and end time) is left as it was.
 */
export async function removeMember(projectId: string, actorId: string, targetId: string): Promise<Outcome<null>> {
  if (actorId === targetId) return { ok: false, error: 'CANNOT_REMOVE_SELF' };

  return outcome(() =>
    withProjectLock(projectId, async (project, session) => {
      await authorize(project, actorId, 'member.remove', session);
      const { ended, revoked: alsoRevoked } = await endMembership(projectId, targetId, 'removed', session);
      if (ended) {
        await appendProjectEvent(projectId, { type: 'member.removed', actorId, targetUserId: targetId }, session);
        await recordRevocations(projectId, actorId, targetId, alsoRevoked, session);
      } else {
        const row = await memberRow(projectId, targetId, session);
        // Never a member here, or still active (an owner): not someone this can remove, and nothing is revoked.
        if (!row || row.status === 'active') refuse('MEMBER_NOT_FOUND');
        // Not a membership change, so no member.removed. Invitations that were still pending are revoked, and each revocation
        // is an invite.revoked event in this transaction; nothing pending, nothing recorded.
        await recordRevocations(projectId, actorId, targetId, await revokePendingInvites(projectId, targetId, session), session);
      }
      return null;
    }),
  );
}

/**
 * Hands ownership to an active member, who becomes the owner as the caller becomes a member, in one commit. The old owner
 * is demoted first so the one-active-owner index holds at every step. Two transfers at once serialize on the project
 * lock, and the second finds that its caller is no longer the owner. The 10-owned-projects limit is not checked here.
 */
export async function transferOwnership(projectId: string, actorId: string, targetId: string): Promise<Outcome<null>> {
  if (actorId === targetId) return { ok: false, error: 'ALREADY_OWNER' };

  return outcome(() =>
    withProjectLock(projectId, async (project, session) => {
      // D4 has no transfer action; it takes the owner-only member.remove, which is refused while archived.
      await authorize(project, actorId, 'member.remove', session);

      const demoted = await ProjectMember.updateOne(
        { projectId, userId: actorId, role: 'owner', status: 'active' },
        { $set: { role: 'member' } },
        { session, runValidators: true },
      );
      if (demoted.matchedCount !== 1) refuse('FORBIDDEN');

      const promoted = await ProjectMember.updateOne(
        { projectId, userId: targetId, role: 'member', status: 'active' },
        { $set: { role: 'owner' } },
        { session, runValidators: true },
      );
      // Aborts the transaction, so the demotion above is undone.
      if (promoted.matchedCount !== 1) refuse('MEMBER_NOT_FOUND');
      await appendProjectEvent(projectId, { type: 'owner.transferred', actorId, targetUserId: targetId }, session);
      return null;
    }),
  );
}
