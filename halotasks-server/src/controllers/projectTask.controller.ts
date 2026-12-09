import type { Response } from 'express';
import type { ProjectRequest } from '../middleware/projectAccess.middleware';
import * as tasks from '../services/projectTasks';
import { parseCreateTask, parseMutationOnly, parseTaskListQuery, parseUpdateTask } from '../utils/projectTaskValidators';

// HTTP for /api/projects/:projectId/tasks (P5a). Authentication, membership and `can()` have already run
// (routes/project.routes.ts); the per-task rules run in the service.

const contextOf = (req: ProjectRequest): tasks.TaskContext => {
  const { project, role } = req.projectAccess;
  return {
    userId: req.user.id,
    role,
    projectId: String(project._id),
    membershipRevision: (project as { membershipRevision?: number }).membershipRevision ?? 0,
  };
};

const send = (res: Response, result: tasks.ServiceResult) => res.status(result.status).json(result.body);
const badRequest = (res: Response, message: string) => res.status(400).json({ message });

export const listProjectTasks = async (req: ProjectRequest, res: Response) => {
  const parsed = parseTaskListQuery(req.query as Record<string, unknown>);
  if (!parsed.ok) return badRequest(res, parsed.message);
  return send(res, await tasks.listTasks(contextOf(req), parsed.value));
};

export const createProjectTask = async (req: ProjectRequest, res: Response) => {
  const parsed = parseCreateTask(req.body);
  if (!parsed.ok) return badRequest(res, parsed.message);
  return send(res, await tasks.createTask(contextOf(req), parsed.value));
};

export const getProjectTask = async (req: ProjectRequest, res: Response) => send(res, await tasks.getTask(contextOf(req), req.params.taskId));

export const updateProjectTask = async (req: ProjectRequest, res: Response) => {
  const parsed = parseUpdateTask(req.body);
  if (!parsed.ok) return badRequest(res, parsed.message);
  return send(res, await tasks.updateTask(contextOf(req), req.params.taskId, parsed.value));
};

const mutation = (run: (ctx: tasks.TaskContext, taskId: unknown, mutationId: string) => Promise<tasks.ServiceResult>) =>
  async (req: ProjectRequest, res: Response) => {
    const parsed = parseMutationOnly(req.body);
    if (!parsed.ok) return badRequest(res, parsed.message);
    return send(res, await run(contextOf(req), req.params.taskId, parsed.value));
  };

export const closeProjectTask = mutation((ctx, id, m) => tasks.changeTaskStatus(ctx, id, m, 'closed'));
export const reopenProjectTask = mutation((ctx, id, m) => tasks.changeTaskStatus(ctx, id, m, 'open'));
export const deleteProjectTask = mutation(tasks.deleteTask);
export const restoreProjectTask = mutation(tasks.restoreTask);
