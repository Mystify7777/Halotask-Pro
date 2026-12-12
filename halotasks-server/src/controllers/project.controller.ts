import type { Response } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth.middleware';
import { PROJECT_ARCHIVED, PROJECT_NOT_FOUND, type ProjectRequest } from '../middleware/projectAccess.middleware';
import { MAX_OWNED_ACTIVE_PROJECTS } from '../config/projectLimits';
import { ACTIVITY_BACKLOG, ACTIVITY_BACKLOG_MESSAGE, ActivityBacklogError } from '../utils/projectActivityEvents';
import * as projects from '../services/projects';
import type { ProjectStatus } from '../utils/projectPermissions';
import { parseCreateProject, parseUpdateProject } from '../utils/projectValidators';

// HTTP for /api/projects (Issue #70). Authentication and project authorization have already run (routes/project.routes.ts).

/** P6b (G5): a change that could not be recorded as activity was not made; say so, retryable. */
const refuseOnBacklog =
  <Req,>(handler: (req: Req, res: Response) => Promise<void>) =>
  async (req: Req, res: Response): Promise<void> => {
    try {
      await handler(req, res);
    } catch (error) {
      if (!(error instanceof ActivityBacklogError)) throw error;
      res.status(503).json({ message: ACTIVITY_BACKLOG_MESSAGE, code: ACTIVITY_BACKLOG });
    }
  };

export const createProject = refuseOnBacklog(async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const parsed = parseCreateProject(req.body);
  if (!parsed.ok) {
    res.status(400).json({ message: parsed.message });
    return;
  }

  const project = await projects.createProject(req.user.id, parsed.value);
  if (!project) {
    res.status(409).json({
      code: 'PROJECT_LIMIT_REACHED',
      message: `You can own at most ${MAX_OWNED_ACTIVE_PROJECTS} active projects. Archive one to create another.`,
    });
    return;
  }

  res.status(201).json({ project });
});

// ?includeArchived=true adds archived projects; any other value does not.
export const listProjects = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  res.json({ projects: await projects.listProjects(req.user.id, req.query.includeArchived === 'true') });
};

export const getProject = (req: ProjectRequest, res: Response): void => {
  const { project, role } = req.projectAccess;
  res.json({ project: projects.toProjectView(project, role) });
};

export const updateProject = refuseOnBacklog(async (req: ProjectRequest, res: Response): Promise<void> => {
  const parsed = parseUpdateProject(req.body);
  if (!parsed.ok) {
    res.status(400).json({ message: parsed.message });
    return;
  }

  const { project, role } = req.projectAccess;
  const updated = await projects.updateProject(String(project._id), req.user.id, parsed.value);
  if (!updated) {
    // It was active when authorized and is not any more: archived in between (projects are never deleted).
    res.status(409).json(PROJECT_ARCHIVED);
    return;
  }

  res.json({ project: projects.toProjectView(updated, role) });
});

const changeStatus = (target: ProjectStatus) => refuseOnBacklog(async (req: ProjectRequest, res: Response): Promise<void> => {
  const { project, role } = req.projectAccess;
  const updated = await projects.setProjectStatus(String(project._id), req.user.id, target);
  if (!updated) {
    res.status(404).json(PROJECT_NOT_FOUND);
    return;
  }

  res.json({ project: projects.toProjectView(updated, role) });
});

export const archiveProject = changeStatus('archived');
export const unarchiveProject = changeStatus('active');

export const listProjectMembers = async (req: ProjectRequest, res: Response): Promise<void> => {
  res.json({ members: await projects.listMembers(String(req.projectAccess.project._id)) });
};
