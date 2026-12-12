// The kinds of project activity (P6, D10). Pinned by a literal in tests/projectActivity.test.ts: adding one is a reviewed change.
// P6a: task and assignment events. Project, membership and invite events arrive with P6b.
export const TASK_ACTIVITY_TYPES = ['task.created', 'task.edited', 'task.closed', 'task.reopened', 'task.deleted', 'task.restored'] as const;
export const ASSIGNMENT_ACTIVITY_TYPES = ['task.assigned', 'task.unassigned', 'assignment.status'] as const;
export const ACTIVITY_TYPES = [...TASK_ACTIVITY_TYPES, ...ASSIGNMENT_ACTIVITY_TYPES] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];
