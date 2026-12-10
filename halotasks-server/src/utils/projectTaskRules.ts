import type { ProjectRole } from './projectPermissions';

// Rules about ONE project task (P5a, Q6, D5, C1a). Pure: no database, no Express. `can()` (utils/projectPermissions.ts) answers
// "may this role do this kind of thing in this project"; these answer "may this member do it to THIS task". The server is
// the authority; a client may derive control visibility from the same rules.

export type TaskActor = { userId: string; role: ProjectRole };
export type TaskFacts = {
  createdBy: string;
  /** The user ids currently assigned to the task and still active members (P5b). */
  assigneeIds: readonly string[];
};

/** Edit (`task.update`): any member, and closed tasks stay editable. */
export const mayEditTask = (_actor: TaskActor, _task: TaskFacts): boolean => true;

/** Close and reopen (D5.2): the creator, a current assignee, an Owner; a task nobody is assigned to: any member. */
export const mayCloseTask = (actor: TaskActor, task: TaskFacts): boolean =>
  actor.role === 'owner' || task.createdBy === actor.userId || task.assigneeIds.length === 0 || task.assigneeIds.includes(actor.userId);

/** Delete (soft): any member (D4). */
export const mayDeleteTask = (_actor: TaskActor, _task: TaskFacts): boolean => true;

/** Restore (C1a): Owner only, a per-task rule on `task.delete`. */
export const mayRestoreTask = (actor: TaskActor): boolean => actor.role === 'owner';

/** Seeing deleted tasks (the `status=deleted` list and a deleted task by id): Owner only, with restore. */
export const maySeeDeletedTasks = mayRestoreTask;

/** Assign and unassign (`task.assign`, D5.1): any member, to or from any active member. */
export const mayAssign = (_actor: TaskActor): boolean => true;

/** Change an assignment's status (`assignment.update-own`, D5.3): the assignee for their own row, or an Owner for any row. */
export const mayChangeAssignmentStatus = (actor: TaskActor, assigneeId: string): boolean => actor.role === 'owner' || actor.userId === assigneeId;
