import { Router, type RequestHandler } from 'express';
import {
  archiveProject,
  createProject,
  getProject,
  listProjectMembers,
  listProjects,
  unarchiveProject,
  updateProject,
} from '../controllers/project.controller';
import {
  createInvitation,
  leaveProject,
  listInvitations,
  removeMember,
  revokeInvitation,
  transferOwnership,
} from '../controllers/projectMembership.controller';
import { getProjectActivity } from '../controllers/projectActivity.controller';
import { assignProjectTaskUser, unassignProjectTaskUser, updateProjectAssignment } from '../controllers/projectAssignment.controller';
import {
  closeProjectTask,
  createProjectTask,
  deleteProjectTask,
  getProjectTask,
  listProjectTasks,
  reopenProjectTask,
  restoreProjectTask,
  updateProjectTask,
} from '../controllers/projectTask.controller';
import { authenticated, requireAuth } from '../middleware/auth.middleware';
import { PROJECT_NOT_FOUND, requireProjectAccess, withProject } from '../middleware/projectAccess.middleware';
import { projectCreateLimiter, projectInviteLimiter, projectTaskWriteLimiter } from '../middleware/rateLimiters';

// /api/projects (Issue #70). Mounted only when PROJECTS_ENABLED is "true" (app.ts).
// Every route with :projectId MUST start with requireProjectAccess(<action>). tests/projects.routes.test.ts reads this
// router and fails if a route is missing from its isolation matrix.

export const projectRouter = Router();
const router = projectRouter;

router.use(requireAuth);

router.get('/', authenticated(listProjects));
// After requireAuth (router.use above), so the limiter can key on the user.
router.post('/', projectCreateLimiter, authenticated(createProject));
router.get('/:projectId', requireProjectAccess('project.read'), withProject(getProject));
router.patch('/:projectId', requireProjectAccess('project.update'), withProject(updateProject));
router.post('/:projectId/archive', requireProjectAccess('project.archive'), withProject(archiveProject));
router.post('/:projectId/unarchive', requireProjectAccess('project.archive'), withProject(unarchiveProject));
// The member list is part of reading a project; D4 defines no separate action for it.
router.get('/:projectId/members', requireProjectAccess('project.read'), withProject(listProjectMembers));

// Invitations and membership (P3). D4 has no actions of their own for these: invitations are `member.invite`; removing
// someone and transferring ownership are `member.remove` (both owner only and refused while archived). Leaving asks for
// `project.read`, which an archived project still allows (D12); the service refuses an owner.
router.post('/:projectId/invitations', requireProjectAccess('member.invite'), projectInviteLimiter, withProject(createInvitation));
router.get('/:projectId/invitations', requireProjectAccess('member.invite'), withProject(listInvitations));
router.delete('/:projectId/invitations/:inviteId', requireProjectAccess('member.invite'), withProject(revokeInvitation));
router.post('/:projectId/leave', requireProjectAccess('project.read'), withProject(leaveProject));
router.delete('/:projectId/members/:userId', requireProjectAccess('member.remove'), withProject(removeMember));
router.post('/:projectId/transfer-ownership', requireProjectAccess('member.remove'), withProject(transferOwnership));

// Project tasks (P5a). Per-task rules (who may close, who may restore) are applied by the service on top of `can()`. Deleting
// and restoring are POST actions so that, like every task write, they carry a body with the mutationId. Restore asks for
// `task.delete` and adds the Owner-only rule (C1a). The limiter runs after the permission check (Q14), on writes only.
router.get('/:projectId/tasks', requireProjectAccess('project.read'), withProject(listProjectTasks));
router.post('/:projectId/tasks', requireProjectAccess('task.create'), projectTaskWriteLimiter, withProject(createProjectTask));
router.get('/:projectId/tasks/:taskId', requireProjectAccess('project.read'), withProject(getProjectTask));
router.patch('/:projectId/tasks/:taskId', requireProjectAccess('task.update'), projectTaskWriteLimiter, withProject(updateProjectTask));
router.post('/:projectId/tasks/:taskId/close', requireProjectAccess('task.close'), projectTaskWriteLimiter, withProject(closeProjectTask));
router.post('/:projectId/tasks/:taskId/reopen', requireProjectAccess('task.close'), projectTaskWriteLimiter, withProject(reopenProjectTask));
router.post('/:projectId/tasks/:taskId/delete', requireProjectAccess('task.delete'), projectTaskWriteLimiter, withProject(deleteProjectTask));
router.post('/:projectId/tasks/:taskId/restore', requireProjectAccess('task.delete'), projectTaskWriteLimiter, withProject(restoreProjectTask));

// Assignments (P5b): target-state operations on one (task, user) pair, so no mutation id. Assigning and unassigning ask for
// `task.assign`; changing an assignment's status asks for `assignment.update-own` and the service adds the "own row, or Owner"
// rule (D5.3). The limiter runs after the permission check, like every task write.
router.put('/:projectId/tasks/:taskId/assignees/:userId', requireProjectAccess('task.assign'), projectTaskWriteLimiter, withProject(assignProjectTaskUser));
router.delete('/:projectId/tasks/:taskId/assignees/:userId', requireProjectAccess('task.assign'), projectTaskWriteLimiter, withProject(unassignProjectTaskUser));
router.patch('/:projectId/tasks/:taskId/assignees/:userId', requireProjectAccess('assignment.update-own'), projectTaskWriteLimiter, withProject(updateProjectAssignment));

// Activity feed (P6d): a pure read of the project's history, newest first, keyset-paged. Members and the Owner may read it,
// archived projects included (D12); the action is `activity.read`.
router.get('/:projectId/activity', requireProjectAccess('activity.read'), withProject(getProjectActivity));

// A :projectId that is not valid percent-encoding ("%ff") fails while the router decodes it, before any route runs. It is a
// malformed id like any other, so it gets the same 404 (requireAuth has already run: anonymous callers get 401).
const isUndecodableParam = (error: unknown) => error instanceof URIError && (error as URIError & { status?: number }).status === 400;

/** What app.ts mounts: the router, plus that one error translation. Every other error goes on to the global handler. */
export const projectsHandler: RequestHandler = (req, res, next) => {
  router(req, res, (error?: unknown) => {
    if (isUndecodableParam(error)) res.status(404).json(PROJECT_NOT_FOUND);
    else next(error);
  });
};

export default router;
