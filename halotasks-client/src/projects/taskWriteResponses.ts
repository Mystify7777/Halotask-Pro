import { answerOf, classifyWriteError, isObject, keysOf, RATE_LIMITED, type RefusalPin, type WriteFailure } from './projectResponses';
import { asTaskView, TASK_NOT_FOUND } from './projectTaskReads';
import type { ProjectTask } from './types';

/**
 * The exact answers the project task WRITE routes give (P5d). halotasks-server/tests/contracts/projectTasks.json is the canonical copy
 * of the statuses, codes and shapes; projectTaskWrites.contract.test.ts proves these constants equal it. The messages that the
 * contract file does not carry (the due-date-removed message, the validation messages) are pinned from the server source and are
 * listed under "Not covered by the contract file" in docs/context.md.
 *
 * As everywhere in this folder, only an EXACT shape is believed: each refusal below is raised by the server before it writes, so it
 * proves nothing changed; every other answer (any other status or body, no answer at all) is unresolved and settled by a re-read.
 */
export const MUTATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
export const TASK_LIMIT_REACHED = { code: 'PROJECT_TASK_LIMIT_REACHED', message: 'A project can have at most 500 open tasks. Close or delete some to add more.' } as const;
export const MUTATION_ID_REUSED = { code: 'MUTATION_ID_REUSED', message: 'This mutation id was already used for a different change.' } as const;
export const TASK_BUSY = { code: 'TASK_BUSY', message: 'The task kept changing while this update was checked; nothing was changed.' } as const;
export const TASK_DUE_DATE_REMOVED = { code: 'TASK_DUE_DATE_REMOVED', message: 'Task changed while it was being updated; reload and try again' } as const;
export const TASK_FIELD_CONFLICT = { code: 'TASK_FIELD_CONFLICT', message: 'The task changed since this edit began; nothing was changed.' } as const;
export const CONFLICT_FIELDS = ['base', 'current', 'field', 'requested'] as const;
export const CONFLICT_KEYS = ['code', 'conflicts', 'message', 'task'] as const;

/** Every message the server's task body validation can give (the client validates first, so none is expected; a 400 of exactly this kind is still a proven refusal). */
const FIELDS = 'title, description, priority, tags, dueDate, dueTime';
export const TASK_VALIDATION_MESSAGES = [
  'Request body must be a JSON object.',
  `Only mutationId, ${FIELDS} can be sent`,
  `Only mutationId, base, ${FIELDS} can be sent`,
  'Only mutationId can be sent',
  'mutationId is required (8 to 64 letters, digits, "-" or "_")',
  'title must be a non-empty string',
  'title must be at most 200 characters',
  'title is required',
  'description must be a string',
  'description must be at most 2000 characters',
  "priority must be one of 'low', 'medium', or 'high'",
  'tags must be an array of strings',
  'tags cannot have more than 20 entries',
  'each tag must be at most 50 characters',
  'dueDate must be a calendar date in YYYY-MM-DD form',
  'dueTime must be a time of day in HH:mm (24-hour) form',
  'dueTime requires a dueDate',
  `Provide at least one of ${FIELDS}`,
  'base must be an object',
  'Invalid task data',
] as const;
/** `base...` messages carry a field name or a nested message: recognised by their exact stem, never shown. */
const BASE_MESSAGE = /^base(\.[a-zA-Z]+ (is not a field that can be checked \(title, description, priority, tags, dueDate, dueTime\)|is given but the edit does not change [a-zA-Z]+|is not a usable value)|: .+)$/;
export const isTaskValidationMessage = (message: unknown): boolean =>
  typeof message === 'string' && ((TASK_VALIDATION_MESSAGES as readonly string[]).includes(message) || BASE_MESSAGE.test(message));

export const TASK_WRITE_PINS: readonly RefusalPin[] = [
  { status: 404, body: TASK_NOT_FOUND, reason: 'task-not-found' },
  { status: 409, body: TASK_LIMIT_REACHED, reason: 'task-limit' },
  { status: 409, body: MUTATION_ID_REUSED, reason: 'mutation-id-reused' },
  { status: 409, body: TASK_DUE_DATE_REMOVED, reason: 'due-date-removed' },
  { status: 503, body: TASK_BUSY, reason: 'busy' },
  { status: 429, body: RATE_LIMITED, reason: 'rate-limited' },
];

export type TaskConflict = { field: string; base: unknown; current: unknown; requested: unknown };
export type ConflictAnswer = { conflicts: TaskConflict[]; task: ProjectTask };

/** The 409 of an edit that lost to another writer: exactly the four keys, the pinned code and message, at least one well-formed conflict, and the task as it is now. */
export function asConflict(answer: { status: number; data: unknown }, projectId: string): ConflictAnswer | null {
  const body = answer.data;
  if (answer.status !== 409 || !isObject(body) || keysOf(body) !== [...CONFLICT_KEYS].sort().join(',')) return null;
  if (body.code !== TASK_FIELD_CONFLICT.code || body.message !== TASK_FIELD_CONFLICT.message || !Array.isArray(body.conflicts) || body.conflicts.length === 0) return null;
  const rows: TaskConflict[] = [];
  for (const row of body.conflicts as unknown[]) {
    if (!isObject(row) || keysOf(row) !== [...CONFLICT_FIELDS].sort().join(',') || typeof row.field !== 'string') return null;
    rows.push({ field: row.field, base: row.base, current: row.current, requested: row.requested });
  }
  const task = asTaskView(body.task, projectId, { status: 'any', deleted: false });
  return task ? { conflicts: rows, task } : null;
}

/** A failed task write, read for the common cases (forbidden, archived, the exact 404s, the pins above, a proven validation refusal). Conflicts are read by the caller first. */
export function classifyTaskWriteError(error: unknown, url: string): WriteFailure {
  const answer = answerOf(error);
  if (answer && answer.status === 400 && isObject(answer.data) && keysOf(answer.data) === 'message' && isTaskValidationMessage(answer.data.message)) {
    return { kind: 'refused', reason: 'invalid', message: "The server didn't accept those values. Check the task and try again." };
  }
  // The project's own "Project not found" and the route-missing 404 are read by the shared classifier; "Task not found" is a pin.
  return classifyWriteError(error, url, [], TASK_WRITE_PINS);
}

/** What a 200 or 201 must be: exactly `{task}`, for this project, in the expected state. */
export function asTaskAnswer(
  answer: { status: number; data: unknown },
  projectId: string,
  statuses: readonly number[],
  expect: { status: 'open' | 'closed' | 'any'; deleted: boolean },
): ProjectTask | null {
  if (!statuses.includes(answer.status) || !isObject(answer.data) || keysOf(answer.data) !== 'task') return null;
  return asTaskView(answer.data.task, projectId, expect);
}
