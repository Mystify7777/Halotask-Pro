import { DUE_TIME_PATTERN } from '../utils/deadline';
import { isObject, keysOf } from './projectResponses';

/**
 * The My Work answer (P7b), believed only in its exact pinned shape. halotasks-server/tests/contracts/meWork.json is the canonical
 * copy; myWork.contract.test.ts proves these constants equal it. An answer that is not exactly this (an extra key, an unknown status,
 * a due date that is not a canonical calendar day, a time without a day, a list out of the promised order, a duplicate, a list longer
 * than the server's cap) is NOT believed: the caller treats it as the server not answering, so nothing of it is shown.
 *
 * `dueDate` is a calendar DAY (R1): `YYYY-MM-DDT00:00:00.000Z`, accepted only in that exact form and only for a real day. `dueTime` is
 * a floating wall-clock time that belongs to no zone. Neither is ever turned into an instant here or anywhere in My Work.
 */
export type WorkStatus = 'todo' | 'doing';
export type WorkPriority = 'low' | 'medium' | 'high';
export type WorkItem = {
  taskId: string;
  projectId: string;
  projectName: string;
  title: string;
  priority: WorkPriority;
  dueDate: string | null;
  dueTime: string | null;
  myStatus: WorkStatus;
};
export type MyWork = { work: WorkItem[]; truncated: boolean };

export const WORK_RESPONSE_KEYS = ['truncated', 'work'] as const;
export const WORK_ITEM_KEYS = ['dueDate', 'dueTime', 'myStatus', 'priority', 'projectId', 'projectName', 'taskId', 'title'] as const;
export const WORK_STATUSES: readonly WorkStatus[] = ['todo', 'doing'];
export const WORK_PRIORITIES: readonly WorkPriority[] = ['low', 'medium', 'high'];
export const WORK_RESULT_CAP = 200;

const ID = /^[a-f0-9]{24}$/i;
const DAY = /^(\d{4})-(\d{2})-(\d{2})T00:00:00\.000Z$/;
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);

/** A real calendar day in exactly the canonical form (no other instant, no offset, no impossible day such as February 30). */
export const isCanonicalDay = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  if (!DAY.test(value)) return false;
  // a real day: February 30 does not parse, and anything that parses must round-trip to exactly the same text
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
};

/** The `YYYY-MM-DD` of a canonical day, by text. */
export const dayOf = (dueDate: string): string => dueDate.slice(0, 10);

export function asWorkItem(value: unknown): WorkItem | null {
  if (!isObject(value) || keysOf(value) !== [...WORK_ITEM_KEYS].sort().join(',')) return null;
  const priority = WORK_PRIORITIES.find((p) => p === value.priority);
  const myStatus = WORK_STATUSES.find((s) => s === value.myStatus);
  if (!priority || !myStatus || !isId(value.taskId) || !isId(value.projectId)) return null;
  if (typeof value.projectName !== 'string' || typeof value.title !== 'string') return null;
  if (value.dueDate !== null && !isCanonicalDay(value.dueDate)) return null;
  if (value.dueTime !== null && (typeof value.dueTime !== 'string' || !DUE_TIME_PATTERN.test(value.dueTime))) return null;
  if (value.dueTime !== null && value.dueDate === null) return null; // a time belongs to a day
  return { taskId: value.taskId, projectId: value.projectId, projectName: value.projectName, title: value.title, priority, dueDate: value.dueDate, dueTime: value.dueTime, myStatus };
}

/** The checkable part of the promised order: dated before undated, the day ascending, timed before date-only on one day, the time text ascending. */
const inOrder = (a: WorkItem, b: WorkItem): boolean => {
  const [dayA, dayB] = [a.dueDate === null ? null : dayOf(a.dueDate), b.dueDate === null ? null : dayOf(b.dueDate)];
  if (dayA !== dayB) return dayA !== null && (dayB === null || dayA < dayB);
  if (a.dueTime === b.dueTime) return true;
  return a.dueTime !== null && (b.dueTime === null || a.dueTime < b.dueTime);
};

/** 200, exactly `{work, truncated}`, every item exact, no task twice, in the promised order, at most the server's cap when `truncated` is false. */
export function asMyWork(answer: { status: number; data: unknown }): MyWork | null {
  const body = answer.data;
  if (answer.status !== 200 || !isObject(body) || keysOf(body) !== [...WORK_RESPONSE_KEYS].join(',')) return null;
  if (typeof body.truncated !== 'boolean' || !Array.isArray(body.work) || body.work.length > WORK_RESULT_CAP) return null;
  const work: WorkItem[] = [];
  for (const raw of body.work) {
    const item = asWorkItem(raw);
    if (!item) return null;
    work.push(item);
  }
  if (new Set(work.map((item) => item.taskId)).size !== work.length) return null;
  for (let i = 1; i < work.length; i++) if (!inOrder(work[i - 1], work[i])) return null;
  return { work, truncated: body.truncated };
}
