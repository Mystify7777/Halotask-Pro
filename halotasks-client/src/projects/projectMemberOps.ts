import { readMemberRows, readProjectView } from './projectEvidence';
import { classifyWriteError, isNoContent, LEAVE_PINS, REMOVE_PINS, TRANSFER_PINS, TRANSFER_VALIDATION_MESSAGES, type WriteFailure } from './projectResponses';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import type { WriteOp, WriteResult } from './useProjectWrite';

/**
 * Leave, remove a member and transfer ownership as operations for useProjectWrite (P4c Patch B). A 204 with no body is the only
 * believed success; the exact refusals the server raises before it writes prove nothing changed; everything else is unresolved
 * and settled by a session-bound re-read judged on the whole response.
 *
 * What a re-read can prove:
 *  - leave:    "Project not found" = no longer a member (done or removed: either way the person is out); a valid view as a member =
 *              still a member = not applied. Leaving again is harmless (a repeat is the same 404), so it is idempotent.
 *  - remove:   the target absent from a valid member list = no longer an active member (applied); present = not applied.
 *              Removing again is harmless (the server answers 204), so it is idempotent.
 *  - transfer: the target is the owner AND the caller is a member = applied. Anything else proves nothing (the request may
 *              still land, and a repeat is a 403 that says nothing about the first): never "not applied", the write stays unresolved.
 */
type Handlers = {
  onDone: () => void;
  onRefused: NonNullable<WriteOp<null>['onRefused']>;
};

const answered = (answer: { status: number; data: unknown } | { error: unknown }, url: string, validation: readonly string[], pins: Parameters<typeof classifyWriteError>[3]): WriteResult<null> | WriteFailure =>
  'data' in answer
    ? isNoContent(answer) ? { kind: 'done', value: null } : { kind: 'unresolved' } // a 200 with a body or a 202 is not the pinned success
    : classifyWriteError(answer.error, url, validation, pins);

export const leaveOp = (projectId: string, handlers: Handlers): WriteOp<null> => ({
  idempotent: true,
  send: (session) => projectService.leave(projectId, session),
  interpret: (answer) => answered(answer, projectUrl(projectId, '/leave'), [], LEAVE_PINS),
  verify: async (session) => {
    const read = await readProjectView(projectId, session, ['owner', 'member']);
    return read.gone ? { kind: 'gone' } : { kind: 'not-applied' };
  },
  ...handlers,
});

export const removeOp = (projectId: string, targetId: string, handlers: Handlers): WriteOp<null> => ({
  idempotent: true,
  send: (session) => projectService.removeMember(projectId, targetId, session),
  interpret: (answer) => answered(answer, projectUrl(projectId, `/members/${encodeURIComponent(targetId)}`), [], REMOVE_PINS),
  verify: async (session) => {
    const read = await readMemberRows(projectId, session);
    if (read.gone) return { kind: 'gone' };
    return read.rows.some((row) => row.userId === targetId) ? { kind: 'not-applied' } : { kind: 'applied', value: null };
  },
  ...handlers,
});

export const transferOp = (projectId: string, targetId: string, handlers: Handlers): WriteOp<null> => ({
  idempotent: false,
  send: (session) => projectService.transferOwnership(projectId, targetId, session),
  interpret: (answer) => answered(answer, projectUrl(projectId, '/transfer-ownership'), TRANSFER_VALIDATION_MESSAGES, TRANSFER_PINS),
  verify: async (session) => {
    const read = await readMemberRows(projectId, session);
    if (read.gone) return { kind: 'gone' };
    const target = read.rows.find((row) => row.userId === targetId);
    const caller = read.rows.find((row) => row.userId === session.userId);
    return target?.role === 'owner' && caller?.role === 'member' ? { kind: 'applied', value: null } : { kind: 'not-applied' };
  },
  ...handlers,
});
