import { classifyWriteError, UPDATE_VALIDATION_MESSAGES, asProjectView, isObject, isProjectNotFound } from './projectResponses';
import { projectService, type UpdateProjectInput } from './projectService';
import { projectUrl } from './projectUrls';
import type { Project } from './types';
import type { BoundSession } from '../services/api';
import type { WriteOp, WriteResult } from './useProjectWrite';

/**
 * The three settings writes as operations for useProjectWrite. A 200 is believed only as the pinned `{project}` shape for THIS
 * project, in the state the request asked for (a rename must come back with the requested values); anything else is unresolved
 * and settled by a re-read. All three are idempotent on the server (same value again, archive again, unarchive again), so a
 * re-read that does not show the effect lets the person try again.
 */
type Handlers = { onDone: (project: Project) => void; onRefused: NonNullable<WriteOp<Project>['onRefused']> };

const succeeded = (answer: { status: number; data: unknown } | { error: unknown }, project: Project | null): WriteResult<Project> | null =>
  'data' in answer && answer.status === 200 && project ? { kind: 'done', value: project } : null;

/**
 * A re-read of the project as the same session, judged on the WHOLE response (`getAnswer`, not the unwrapped project): only a 200
 * whose body is exactly `{project}` with the pinned nine keys, this id and an owner's view is evidence. Anything else (another
 * status, an extra outer key, a malformed or non-owner project) throws, which keeps the write unresolved and never offers a retry
 * as "not applied". An exact "Project not found" is `gone`.
 */
async function readProject(projectId: string, session: BoundSession): Promise<{ gone: true } | { gone: false; project: Project }> {
  try {
    const answer = await projectService.getAnswer(projectId, session);
    const project = answer.status === 200 ? asProjectView(answer.data, { id: projectId }) : null;
    if (!project) throw new Error('unreadable');
    return { gone: false, project };
  } catch (error) {
    if (isProjectNotFound(error)) return { gone: true };
    throw error;
  }
}

export const renameOp = (projectId: string, change: UpdateProjectInput, handlers: Handlers): WriteOp<Project> => {
  const matches = (p: Project) =>
    (change.name === undefined || p.name === change.name) && (change.description === undefined || (p.description ?? null) === change.description);
  return {
    idempotent: true,
    send: (session) => projectService.update(projectId, change, session),
    interpret: (answer) => {
      if ('data' in answer) {
        const project = asProjectView(answer.data, { id: projectId, status: 'active' });
        return succeeded(answer, project && matches(project) ? project : null) ?? { kind: 'unresolved' };
      }
      return classifyWriteError(answer.error, projectUrl(projectId), UPDATE_VALIDATION_MESSAGES);
    },
    verify: async (session) => {
      const read = await readProject(projectId, session);
      if (read.gone) return { kind: 'gone' };
      const view = read.project;
      // The requested values are the evidence; the project's status is not part of the request (it may have been archived since).
      return matches(view) ? { kind: 'applied', value: view } : { kind: 'not-applied' };
    },
    ...handlers,
  };
};

export const statusOp = (projectId: string, target: 'archived' | 'active', handlers: Handlers): WriteOp<Project> => ({
  idempotent: true,
  send: (session) => (target === 'archived' ? projectService.archive(projectId, session) : projectService.unarchive(projectId, session)),
  interpret: (answer) => {
    if ('data' in answer) return succeeded(answer, asProjectView(answer.data, { id: projectId, status: target })) ?? { kind: 'unresolved' };
    return classifyWriteError(answer.error, projectUrl(projectId, target === 'archived' ? '/archive' : '/unarchive'));
  },
  verify: async (session) => {
    const read = await readProject(projectId, session);
    if (read.gone) return { kind: 'gone' };
    return read.project.status === target ? { kind: 'applied', value: read.project } : { kind: 'not-applied' };
  },
  ...handlers,
});
