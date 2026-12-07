import type { BoundSession } from '../services/api';
import { asInvitationList, asMembersView, asProjectView, isProjectNotFound } from './projectResponses';
import { projectService } from './projectService';
import type { Invitation, Project, ProjectMemberRow, ProjectRole } from './types';

/**
 * The re-reads that settle an ambiguous write (P4c). Each is bound to the session that wrote, and judged on the WHOLE response:
 * only a 200 whose body is exactly the pinned shape is evidence. Anything else (another status, an extra key anywhere, a malformed
 * or unexpected view) THROWS, which keeps the write unresolved and never offers a retry as "not applied". An exact
 * "Project not found" is `gone`. The display reads (`projectService.get` and `.members`, which unwrap) are never used as evidence.
 */
type Gone = { gone: true };

/** The project, as the caller sees it. `roles`: which roles of the caller are a believable answer (settings: owner; membership: either). */
export async function readProjectView(
  projectId: string,
  session: BoundSession,
  roles: readonly ProjectRole[] = ['owner'],
): Promise<Gone | { gone: false; project: Project }> {
  try {
    const answer = await projectService.getAnswer(projectId, session);
    const project = answer.status === 200 ? asProjectView(answer.data, { id: projectId, roles }) : null;
    if (!project) throw new Error('unreadable');
    return { gone: false, project };
  } catch (error) {
    if (isProjectNotFound(error)) return { gone: true };
    throw error;
  }
}

/**
 * The active members of the project. The caller's own row must be in a believable list (they just wrote as a member of this
 * project, and the server answers the list only to members): a valid list without them is no evidence.
 */
export async function readMemberRows(projectId: string, session: BoundSession): Promise<Gone | { gone: false; rows: ProjectMemberRow[] }> {
  try {
    const rows = asMembersView(await projectService.membersAnswer(projectId, session));
    if (!rows || !rows.some((row) => row.userId === session.userId)) throw new Error('unreadable');
    return { gone: false, rows };
  } catch (error) {
    if (isProjectNotFound(error)) return { gone: true };
    throw error;
  }
}

/**
 * The pending invitations of the project, judged on the whole response (200, exactly `{invitations}`, every row valid). Anything else
 * (another status, including the 409 of an archived project and the 403 of a member, or an invalid list) THROWS: no evidence.
 */
export async function readInvitationList(projectId: string, session: BoundSession): Promise<Gone | { gone: false; rows: Invitation[] }> {
  try {
    const rows = asInvitationList(await projectService.invitationsAnswer(projectId, session));
    if (!rows) throw new Error('unreadable');
    return { gone: false, rows };
  } catch (error) {
    if (isProjectNotFound(error)) return { gone: true };
    throw error;
  }
}
