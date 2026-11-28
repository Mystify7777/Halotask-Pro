// The ONE place project permissions are decided (Issue #70, D4/D5/D12). Pure: no database, no Express. Every project
// route asks `can()`; later phases add routes, not new permission rules.

export const PROJECT_ROLES = ['owner', 'member'] as const;
export type ProjectRole = (typeof PROJECT_ROLES)[number];

export const PROJECT_STATUSES = ['active', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const MEMBER_STATUSES = ['active', 'left', 'removed'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

/** The full MVP action set (D4). P2 routes use only some of them. There is deliberately no hard-delete action. */
export const PROJECT_ACTIONS = [
  'project.read',
  'project.update',
  'project.archive',
  'member.invite',
  'member.remove',
  'task.create',
  'task.update',
  'task.assign',
  'task.close',
  'assignment.update-own',
  'task.delete',
  'activity.read',
] as const;
export type ProjectAction = (typeof PROJECT_ACTIONS)[number];

// What each role may do on an ACTIVE project. These are allow-lists, so anything unlisted is refused.
// `member.invite` is "optional by setting" for Members in D4; no such setting exists yet, so it is refused until the
// invitation phase (P3) adds one. `member.remove` means removing SOMEONE ELSE; leaving is not an action here (P3).
// Rules about one particular task or assignment (D5: who may close, whose state may change) belong to P5, on top of this.
const ROLE_ACTIONS: Record<ProjectRole, ReadonlySet<ProjectAction>> = {
  owner: new Set(PROJECT_ACTIONS),
  member: new Set<ProjectAction>([
    'project.read',
    'task.create',
    'task.update',
    'task.assign',
    'task.close',
    'assignment.update-own',
    'task.delete',
    'activity.read',
  ]),
};

// An archived project is read only (D12). `project.archive` stays because it covers unarchive (and a repeated archive).
const ARCHIVED_ACTIONS: ReadonlySet<ProjectAction> = new Set<ProjectAction>(['project.read', 'activity.read', 'project.archive']);

const isRole = (value: unknown): value is ProjectRole => (PROJECT_ROLES as readonly unknown[]).includes(value);

/**
 * May this member do `action` on this project? `actor.role` must come from the caller's ACTIVE membership row, read for
 * this request. Fails closed: an unknown role, action or project status is refused.
 */
export function can(actor: { role: string }, action: ProjectAction, project: { status: string }): boolean {
  if (!isRole(actor.role) || !ROLE_ACTIONS[actor.role].has(action)) return false;
  if (project.status === 'active') return true;
  return project.status === 'archived' && ARCHIVED_ACTIONS.has(action);
}
