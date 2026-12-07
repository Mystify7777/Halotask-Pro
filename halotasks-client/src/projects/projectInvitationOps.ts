import { readInvitationList } from './projectEvidence';
import {
  classifyWriteError, INVITE_PINS, INVITE_VALIDATION_MESSAGES, isNoContent, normalizeAddress, asInviteAnswer, REVOKE_PINS, type WriteFailure,
} from './projectResponses';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import type { Delivery, Invitation } from './types';
import type { WriteOp, WriteResult } from './useProjectWrite';

/**
 * Send (and send again) and revoke as operations for useProjectWrite (P4c Patch C). Only the pinned success shape is believed; the exact
 * refusals the server raises before it writes (and the rate limiter's own 429) prove nothing changed; everything else is unresolved and
 * settled by a session-bound re-read of the pending list, judged on the whole response.
 *
 *  - invite / resend (NOT idempotent: each one rotates the link, mails and spends rate budget, so it is never repeated by itself).
 *    The op remembers what the list showed for the address AT THE CLICK (`before`: the row's id and sentAt, or nothing). Afterwards a
 *    pending row for the normalized address that is new, or has another id or another sentAt, is EVIDENCE that the request was made.
 *    It is not proof: another tab of the same owner could have sent it. The same row, or no row, proves nothing (the request may still
 *    land, or have died before it was stored), so the write stays unresolved and offers Check again only.
 *  - revoke (idempotent: the server repeats it harmlessly). The id absent from a valid list means "no longer pending" (revoked, or
 *    accepted meanwhile: the list cannot say which); present means not applied.
 * The addresses live in these closures and in component state, nowhere else.
 */
export type InviteDone =
  | { via: 'answer'; invitation: Invitation; delivery: Delivery }
  /** The server's answer was not seen; the list now shows the invitation. Whether the e-mail was delivered is not known. */
  | { via: 'reread'; invitation: Invitation };

type Handlers<V> = {
  onDone: (value: V) => void;
  onRefused: NonNullable<WriteOp<V>['onRefused']>;
};

export const inviteOp = (projectId: string, rawAddress: string, listAtClick: readonly Invitation[], handlers: Handlers<InviteDone>): WriteOp<InviteDone> => {
  const sent = rawAddress.trim(); // the server decides whether it is an address; only the spaces around it are ours to remove
  const address = normalizeAddress(sent);
  const row = listAtClick.find((candidate) => normalizeAddress(candidate.email) === address);
  const before = row ? { id: row.id, sentAt: row.sentAt } : null;
  return {
    idempotent: false,
    send: (session) => projectService.invite(projectId, sent, session),
    interpret: (answer): WriteResult<InviteDone> | WriteFailure => {
      if ('data' in answer) {
        const done = asInviteAnswer(answer, address);
        return done ? { kind: 'done', value: { via: 'answer', ...done } } : { kind: 'unresolved' };
      }
      return classifyWriteError(answer.error, projectUrl(projectId, '/invitations'), INVITE_VALIDATION_MESSAGES, INVITE_PINS);
    },
    verify: async (session) => {
      const read = await readInvitationList(projectId, session);
      if (read.gone) return { kind: 'gone' };
      const now = read.rows.find((candidate) => normalizeAddress(candidate.email) === address);
      return now && (!before || now.id !== before.id || now.sentAt !== before.sentAt)
        ? { kind: 'applied', value: { via: 'reread', invitation: now } }
        : { kind: 'not-applied' };
    },
    ...handlers,
  };
};

export const revokeOp = (projectId: string, inviteId: string, handlers: Handlers<null>): WriteOp<null> => ({
  idempotent: true,
  send: (session) => projectService.revokeInvitation(projectId, inviteId, session),
  interpret: (answer): WriteResult<null> | WriteFailure =>
    'data' in answer
      ? isNoContent(answer) ? { kind: 'done', value: null } : { kind: 'unresolved' }
      : classifyWriteError(answer.error, projectUrl(projectId, `/invitations/${encodeURIComponent(inviteId)}`), [], REVOKE_PINS),
  verify: async (session) => {
    const read = await readInvitationList(projectId, session);
    if (read.gone) return { kind: 'gone' };
    return read.rows.some((candidate) => candidate.id === inviteId) ? { kind: 'not-applied' } : { kind: 'applied', value: null };
  },
  ...handlers,
});
