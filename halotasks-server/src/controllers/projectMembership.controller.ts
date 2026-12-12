import { ACTIVITY_BACKLOG, ACTIVITY_BACKLOG_MESSAGE } from '../utils/projectActivityEvents';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth.middleware';
import {
  PROJECT_ARCHIVED,
  PROJECT_FORBIDDEN,
  PROJECT_NOT_FOUND,
  type ProjectRequest,
} from '../middleware/projectAccess.middleware';
import { MAX_ACTIVE_MEMBERS, MAX_PENDING_INVITES } from '../config/projectLimits';
import * as invites from '../services/projectInvites';
import * as membership from '../services/projectMembership';
import { TransactionsUnavailableError } from '../services/membershipTransaction';
import { parseAcceptToken, parseInvite, parseTransfer } from '../utils/projectValidators';

// HTTP for invitations and membership changes (P3). Authentication has run; on the /:projectId routes so has the project
// permission check.

export const INVITATION_INVALID = { code: 'INVITATION_INVALID', message: 'This invitation is invalid or has expired' };
export const MEMBER_NOT_FOUND = { message: 'Member not found' };
export const INVITATION_NOT_FOUND = { message: 'Invitation not found' };

const coded = (status: number, code: string, message: string) => ({ status, body: { code, message } });

const ERRORS: Record<membership.MembershipError, { status: number; body: object }> = {
  INVITATION_INVALID: { status: 400, body: INVITATION_INVALID },
  PROJECT_NOT_FOUND: { status: 404, body: PROJECT_NOT_FOUND },
  FORBIDDEN: { status: 403, body: PROJECT_FORBIDDEN },
  PROJECT_ARCHIVED: { status: 409, body: PROJECT_ARCHIVED },
  MEMBER_NOT_FOUND: { status: 404, body: MEMBER_NOT_FOUND },
  MEMBER_LIMIT_REACHED: coded(409, 'MEMBER_LIMIT_REACHED', `This project already has ${MAX_ACTIVE_MEMBERS} members`),
  OWNER_CANNOT_LEAVE: coded(409, 'OWNER_CANNOT_LEAVE', 'Transfer ownership to another member before leaving'),
  CANNOT_REMOVE_SELF: coded(409, 'CANNOT_REMOVE_SELF', 'You cannot remove yourself'),
  ALREADY_OWNER: coded(409, 'ALREADY_OWNER', 'You already own this project'),
  INVITE_LIMIT_REACHED: coded(409, 'INVITE_LIMIT_REACHED', `A project can have at most ${MAX_PENDING_INVITES} pending invitations`),
  INVITATIONS_UNAVAILABLE: coded(503, 'INVITATIONS_UNAVAILABLE', 'Invitations are not available on this server'),
  INVITATION_NOT_FOUND: { status: 404, body: INVITATION_NOT_FOUND },
  ACTIVITY_BACKLOG: coded(503, ACTIVITY_BACKLOG, ACTIVITY_BACKLOG_MESSAGE),
  INVITATION_ALREADY_ACCEPTED: coded(409, 'INVITATION_ALREADY_ACCEPTED', 'This invitation has already been accepted'),
};

const sendError = (res: Response, code: membership.MembershipError) => {
  res.status(ERRORS[code].status).json(ERRORS[code].body);
};

/** A server whose database cannot run transactions refuses the change (nothing is written) and says so in the log. */
const answer = async <T>(res: Response, change: () => Promise<membership.Outcome<T>>, onSuccess: (value: T) => void) => {
  let result: membership.Outcome<T>;
  try {
    result = await change();
  } catch (error) {
    if (!(error instanceof TransactionsUnavailableError)) throw error;
    console.error(`[Projects] ${error.message}`);
    res.status(503).json({ code: 'TRANSACTIONS_UNAVAILABLE', message: 'This change is not available on this server' });
    return;
  }
  if (result.ok) onSuccess(result.value);
  else sendError(res, result.error);
};

const OBJECT_ID = /^[a-f0-9]{24}$/i;
const idParam = (value: unknown): string | null =>
  typeof value === 'string' && OBJECT_ID.test(value) ? value.toLowerCase() : null;

const projectIdOf = (req: ProjectRequest) => String(req.projectAccess.project._id);

export const createInvitation = async (req: ProjectRequest, res: Response): Promise<void> => {
  const parsed = parseInvite(req.body);
  if (!parsed.ok) {
    res.status(400).json({ message: parsed.message });
    return;
  }

  await answer(
    res,
    () => invites.sendInvitation(projectIdOf(req), req.user.id, parsed.value),
    (value) => res.status(201).json(value),
  );
};

export const listInvitations = async (req: ProjectRequest, res: Response): Promise<void> => {
  res.json({ invitations: await invites.listPendingInvitations(projectIdOf(req)) });
};

export const revokeInvitation = async (req: ProjectRequest, res: Response): Promise<void> => {
  const inviteId = idParam(req.params.inviteId);
  if (!inviteId) {
    res.status(404).json(INVITATION_NOT_FOUND);
    return;
  }
  await answer(res, () => invites.revokeInvitation(projectIdOf(req), req.user.id, inviteId), () => res.status(204).end());
};

export const leaveProject = async (req: ProjectRequest, res: Response): Promise<void> => {
  await answer(res, () => membership.leaveProject(projectIdOf(req), req.user.id), () => res.status(204).end());
};

export const removeMember = async (req: ProjectRequest, res: Response): Promise<void> => {
  const targetId = idParam(req.params.userId);
  if (!targetId) {
    res.status(404).json(MEMBER_NOT_FOUND);
    return;
  }
  await answer(res, () => membership.removeMember(projectIdOf(req), req.user.id, targetId), () => res.status(204).end());
};

export const transferOwnership = async (req: ProjectRequest, res: Response): Promise<void> => {
  const parsed = parseTransfer(req.body);
  if (!parsed.ok) {
    res.status(400).json({ message: parsed.message });
    return;
  }
  await answer(res, () => membership.transferOwnership(projectIdOf(req), req.user.id, parsed.value), () => res.status(204).end());
};

export const acceptInvitation = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const token = parseAcceptToken(req.body);
  if (!token) {
    sendError(res, 'INVITATION_INVALID');
    return;
  }
  await answer(res, () => membership.acceptInvitation(req.user.id, token), (value) => res.json(value));
};
