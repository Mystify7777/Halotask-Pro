import type { Response } from 'express';
import type { ProjectRequest } from '../middleware/projectAccess.middleware';
import * as assignments from '../services/projectAssignments';
import type { ServiceResult, TaskContext } from '../services/projectTasks';
import { parseAssignmentStatus, parseNoBody } from '../utils/projectAssignmentValidators';

// HTTP for /api/projects/:projectId/tasks/:taskId/assignees/:userId (P5b). Authentication, membership and `can()` have
// already run (routes/project.routes.ts); the per-assignment rules run in the service. The assignee is named in the URL.

const contextOf = (req: ProjectRequest): TaskContext => {
  const { project, role } = req.projectAccess;
  return {
    userId: req.user.id,
    role,
    projectId: String(project._id),
    membershipRevision: (project as { membershipRevision?: number }).membershipRevision ?? 0,
  };
};

const send = (res: Response, result: ServiceResult) => res.status(result.status).json(result.body);

const targetState = (run: (ctx: TaskContext, taskId: unknown, userId: unknown) => Promise<ServiceResult>) => async (req: ProjectRequest, res: Response) => {
  const parsed = parseNoBody(req.body);
  if (!parsed.ok) return res.status(400).json({ message: parsed.message });
  return send(res, await run(contextOf(req), req.params.taskId, req.params.userId));
};

export const assignProjectTaskUser = targetState(assignments.assignUser);
export const unassignProjectTaskUser = targetState(assignments.unassignUser);

export const updateProjectAssignment = async (req: ProjectRequest, res: Response) => {
  const parsed = parseAssignmentStatus(req.body);
  if (!parsed.ok) return res.status(400).json({ message: parsed.message });
  return send(res, await assignments.setAssignmentStatus(contextOf(req), req.params.taskId, req.params.userId, parsed.value));
};
