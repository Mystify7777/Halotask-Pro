import { isObject, keysOf } from './projectResponses';
import type { AssignmentStatus, ClosedTaskPage, OpenTaskList, ProjectTask, TaskAssignee, TaskPriority } from './types';

/**
 * The project task READ answers (P5c), believed only in their exact pinned shape. halotasks-server/tests/contracts/projectTasks.json is
 * the canonical copy; projectTasks.contract.test.ts proves these constants equal it and that the real client reads exactly what it pins.
 * An answer that is not exactly this (an extra key, a wrong type, a task of another project, a duplicate) is NOT believed: the caller
 * treats it as the server not answering, so it is never shown, never saved and never removes anything.
 */
export const TASK_KEYS = ['assignees', 'closedAt', 'closedBy', 'createdAt', 'createdBy', 'deletedAt', 'deletedBy', 'description', 'dueDate', 'dueTime', 'id', 'priority', 'projectId', 'status', 'tags', 'title', 'updatedAt'] as const;
export const ASSIGNEE_KEYS = ['assignedBy', 'doneAt', 'status', 'userId'] as const;
export const ASSIGNEE_STATUSES: readonly AssignmentStatus[] = ['todo', 'doing', 'done'];
export const PRIORITIES: readonly TaskPriority[] = ['low', 'medium', 'high'];
export const TASK_LIMITS = { maxOpenTasks: 500, maxActiveAssignees: 20, titleMaxLength: 200, descriptionMaxLength: 2000, tagsMaxCount: 20, tagMaxLength: 50, defaultPageSize: 200, maxPageSize: 200 } as const;
export const VERSION_PATTERN = /^[A-Za-z0-9.]{1,64}$/;
export const TASK_NOT_FOUND = { message: 'Task not found' } as const;

const ID = /^[a-f0-9]{24}$/i;
const DUE_DATE = /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/;
const DUE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** A day that exists on the calendar (2026-02-30 does not): it must survive a round trip. Used only to VALIDATE; a due day is never displayed through a Date. */
const isRealDay = (value: string): boolean => {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString() === value;
};
/**
 * A timestamp exactly as the server writes it (`toISOString()`): `YYYY-MM-DDTHH:mm:ss.sssZ`, UTC, three decimals, and a real moment
 * (2026-02-30 or hour 24 do not survive the round trip). `Date.parse` alone also takes other spellings, so it is not the check.
 * Used only to VALIDATE; no date is displayed through a Date.
 */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isDateText = (value: unknown): value is string => typeof value === 'string' && ISO_INSTANT.test(value) && isRealDay(value);
const isIdText = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

const asAssignee = (value: unknown): TaskAssignee | null => {
  if (!isObject(value) || keysOf(value) !== [...ASSIGNEE_KEYS].sort().join(',')) return null;
  const status = ASSIGNEE_STATUSES.find((candidate) => candidate === value.status);
  const ok =
    status !== undefined &&
    isIdText(value.userId) &&
    isIdText(value.assignedBy) &&
    (status === 'done' ? isDateText(value.doneAt) : value.doneAt === null);
  return ok ? (value as unknown as TaskAssignee) : null;
};

/** One task exactly as the list routes answer it, for the project that was asked about and in the state the list is for. */
export function asTask(value: unknown, projectId: string, status: 'open' | 'closed'): ProjectTask | null {
  return asTaskView(value, projectId, { status, deleted: false });
}

/**
 * One task as ANY task route answers it (P5d writes): in the state the caller expects (`status`, or either), deleted or not as expected
 * (a delete answers the task WITH its `deletedAt` and `deletedBy`; every other answer has both null). Same exact keys and rules as `asTask`.
 */
export function asTaskView(value: unknown, projectId: string, expect: { status: 'open' | 'closed' | 'any'; deleted: boolean }): ProjectTask | null {
  if (!isObject(value) || keysOf(value) !== [...TASK_KEYS].sort().join(',')) return null;
  const tags = value.tags;
  const assignees = value.assignees;
  if (!Array.isArray(tags) || !Array.isArray(assignees) || assignees.length > TASK_LIMITS.maxActiveAssignees) return null;
  const rows = assignees.map(asAssignee);
  if (rows.some((row) => row === null)) return null;
  if (new Set((rows as TaskAssignee[]).map((row) => row.userId)).size !== rows.length) return null;
  const ok =
    isIdText(value.id) &&
    value.projectId === projectId &&
    (value.status === 'open' || value.status === 'closed') &&
    (expect.status === 'any' || value.status === expect.status) &&
    typeof value.title === 'string' && value.title !== '' && value.title.length <= TASK_LIMITS.titleMaxLength &&
    typeof value.description === 'string' && value.description.length <= TASK_LIMITS.descriptionMaxLength &&
    PRIORITIES.some((candidate) => candidate === value.priority) &&
    tags.length <= TASK_LIMITS.tagsMaxCount && tags.every((tag) => typeof tag === 'string' && tag !== '' && tag.length <= TASK_LIMITS.tagMaxLength) &&
    (value.dueDate === null || (typeof value.dueDate === 'string' && DUE_DATE.test(value.dueDate) && isRealDay(value.dueDate))) &&
    (value.dueTime === null || (typeof value.dueTime === 'string' && DUE_TIME.test(value.dueTime) && value.dueDate !== null)) &&
    isIdText(value.createdBy) &&
    isDateText(value.createdAt) &&
    isDateText(value.updatedAt) &&
    (value.status === 'closed' ? isDateText(value.closedAt) && isIdText(value.closedBy) : value.closedAt === null && value.closedBy === null) &&
    (expect.deleted ? isDateText(value.deletedAt) && isIdText(value.deletedBy) : value.deletedAt === null && value.deletedBy === null);
  return ok ? (value as unknown as ProjectTask) : null;
}

const asTasks = (value: unknown, projectId: string, status: 'open' | 'closed', max: number): ProjectTask[] | null => {
  if (!Array.isArray(value) || value.length > max) return null;
  const tasks: ProjectTask[] = [];
  for (const item of value) {
    const task = asTask(item, projectId, status);
    if (!task) return null;
    tasks.push(task);
  }
  return new Set(tasks.map((task) => task.id)).size === tasks.length ? tasks : null;
};

export const isVersion = (value: unknown): value is string => typeof value === 'string' && VERSION_PATTERN.test(value);

/** The open list: 200, exactly `{tasks, version}`, every task open and in this project. */
export function asOpenTaskList(answer: { status: number; data: unknown }, projectId: string): OpenTaskList | null {
  if (answer.status !== 200 || !isObject(answer.data) || keysOf(answer.data) !== 'tasks,version' || !isVersion(answer.data.version)) return null;
  const tasks = asTasks(answer.data.tasks, projectId, 'open', TASK_LIMITS.maxOpenTasks);
  return tasks ? { tasks, version: answer.data.version } : null;
}

/** "Nothing changed": 200, exactly `{unchanged: true, version}`, and the version is the very one that was sent (compared for equality only). */
export function isUnchanged(answer: { status: number; data: unknown }, known: string): boolean {
  return answer.status === 200 && isObject(answer.data) && keysOf(answer.data) === 'unchanged,version' && answer.data.unchanged === true && answer.data.version === known;
}

/** One page of the closed list: 200, exactly the five keys, the page that was asked for, every task closed and in this project. */
export function asClosedPage(answer: { status: number; data: unknown }, projectId: string, page: number): ClosedTaskPage | null {
  const body = answer.data;
  if (answer.status !== 200 || !isObject(body) || keysOf(body) !== 'hasMore,limit,page,tasks,total') return null;
  const { limit, total, hasMore } = body;
  if (body.page !== page || !Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > TASK_LIMITS.maxPageSize) return null;
  if (!Number.isInteger(total) || (total as number) < 0 || typeof hasMore !== 'boolean') return null;
  const tasks = asTasks(body.tasks, projectId, 'closed', limit as number);
  if (!tasks) return null;
  return { tasks, page, limit: limit as number, total: total as number, hasMore };
}

/** What a read of this answer could not use: thrown so a caller treats it as the server not answering (unknown), not as a refusal. */
export class UnexpectedTaskAnswer extends Error {
  constructor() {
    super('The server answered with something this app does not recognise.');
  }
}
