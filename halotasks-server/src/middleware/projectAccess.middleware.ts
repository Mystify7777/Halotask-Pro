import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { authenticated, type AuthenticatedRequest } from './auth.middleware';
import { findProjectAccess, type ProjectRecord } from '../services/projects';
import { can, type ProjectAction, type ProjectRole } from '../utils/projectPermissions';

// Project authorization (Issue #70, D4). Runs after requireAuth. Roles are never in the JWT: membership is read from the
// database on EVERY request, so a role change or removal applies to the next one.

export type ProjectAccess = { role: ProjectRole; project: ProjectRecord };

export interface ProjectRequest extends AuthenticatedRequest {
  projectAccess: ProjectAccess;
}

/**
 * ONE answer for "not yours": not a member, removed, left, no such project, or an id that cannot exist. It must not
 * vary, or it would reveal which projects exist.
 */
export const PROJECT_NOT_FOUND = { message: 'Project not found' };
export const PROJECT_FORBIDDEN = { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' };
export const PROJECT_ARCHIVED = { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' };

const OBJECT_ID = /^[a-f0-9]{24}$/i;

export const requireProjectAccess = (action: ProjectAction): RequestHandler =>
  authenticated(async (req, res, next) => {
    const { projectId } = req.params;

    if (typeof projectId !== 'string' || !OBJECT_ID.test(projectId)) {
      res.status(404).json(PROJECT_NOT_FOUND);
      return;
    }

    const access = await findProjectAccess(req.user.id, projectId);

    if (!access) {
      res.status(404).json(PROJECT_NOT_FOUND);
      return;
    }

    if (!can(access, action, access.project)) {
      // 403 if this role may never do it; 409 if it could, were the project not archived.
      if (can(access, action, { status: 'active' })) res.status(409).json(PROJECT_ARCHIVED);
      else res.status(403).json(PROJECT_FORBIDDEN);
      return;
    }

    (req as unknown as ProjectRequest).projectAccess = access;
    next();
  });

const hasProjectAccess = (req: Request): req is ProjectRequest => 'projectAccess' in req;

/** Adapts a handler that needs a `ProjectRequest`. Wired without requireProjectAccess, it refuses (fail closed). */
export const withProject = (handler: (req: ProjectRequest, res: Response, next: NextFunction) => unknown): RequestHandler =>
  authenticated(async (req, res, next) => {
    if (!hasProjectAccess(req)) {
      res.status(404).json(PROJECT_NOT_FOUND);
      return;
    }
    await handler(req, res, next);
  });
