// My Work (P7a, D8): the constants and the one ordering the response promises. Pure; no model, no request.

/** The viewer's assignment rows read before joining, in (projectId, _id) order. One more row is asked for, to know whether there were more. */
export const MY_WORK_ASSIGNMENT_READ_CAP = 1000;
/** The most items returned. */
export const MY_WORK_RESULT_CAP = 200;
export const MY_WORK_QUERY_MESSAGE = 'This route takes no query parameters';

export type WorkItem = {
  taskId: string;
  projectId: string;
  projectName: string;
  title: string;
  priority: string;
  /** The calendar day as the task stores it: `YYYY-MM-DDT00:00:00.000Z`. Never converted (R1). */
  dueDate: string | null;
  /** A floating wall-clock "HH:mm" (R1), never converted. */
  dueTime: string | null;
  myStatus: 'todo' | 'doing';
};

/** Sort keys that are not part of the response. */
export type WorkKey = { item: WorkItem; createdAt: number; id: string };

/**
 * The response order (locked, P7 Q3): dated tasks before undated; the due DAY ascending; on one day timed tasks (by the
 * `dueTime` text) before date-only ones; then `createdAt`, then the task id. No instant is ever built from a day and a time (R1).
 */
export const compareWork = (a: WorkKey, b: WorkKey): number => {
  const dayA = a.item.dueDate === null ? null : a.item.dueDate.slice(0, 10);
  const dayB = b.item.dueDate === null ? null : b.item.dueDate.slice(0, 10);
  if (dayA !== dayB) {
    if (dayA === null) return 1;
    if (dayB === null) return -1;
    return dayA < dayB ? -1 : 1;
  }
  const timeA = a.item.dueTime;
  const timeB = b.item.dueTime;
  if (timeA !== timeB) {
    if (timeA === null) return 1;
    if (timeB === null) return -1;
    return timeA < timeB ? -1 : 1;
  }
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
};
