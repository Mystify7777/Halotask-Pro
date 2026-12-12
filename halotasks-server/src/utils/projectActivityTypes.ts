// The kinds of project activity (P6, D10). Pinned by a literal in tests/projectActivity.test.ts: adding one is a reviewed change.
// P6a: task and assignment events. P6b: project, membership and invite events (kept on the Project document).
export const TASK_ACTIVITY_TYPES = ['task.created', 'task.edited', 'task.closed', 'task.reopened', 'task.deleted', 'task.restored'] as const;
export const ASSIGNMENT_ACTIVITY_TYPES = ['task.assigned', 'task.unassigned', 'assignment.status'] as const;
// Accepting an invitation is ONE event, member.joined (the invitation's consumption is part of it, not a second event).
export const PROJECT_ACTIVITY_TYPES = [
  'project.created', 'project.updated', 'project.archived', 'project.unarchived',
  'invite.sent', 'invite.revoked',
  'member.joined', 'member.left', 'member.removed', 'owner.transferred',
] as const;
export const ACTIVITY_TYPES = [...TASK_ACTIVITY_TYPES, ...ASSIGNMENT_ACTIVITY_TYPES, ...PROJECT_ACTIVITY_TYPES] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
