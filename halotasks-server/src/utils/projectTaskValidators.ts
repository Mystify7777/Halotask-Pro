import { MUTATION_ID_PATTERN } from '../config/projectLimits';
import { parsePagination, type ParsedPagination } from './pagination';
import { BODY_MUST_BE_OBJECT, isPlainObject } from './requestBody';
import { isValidCalendarDate } from './calendarDate';
import { bodyValue, isCheckedField, type BaseValues } from './taskConflict';
import {
  DESCRIPTION_MAX_LENGTH,
  TAGS_MAX_COUNT,
  TAG_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  isClearValue,
  isNonEmptyTitle,
  isValidDueTime,
  isValidPriority,
  type TaskPriority,
} from './taskValidators';

// Request bodies and queries for the project task routes (P5a). STRICT: an unknown key is reported, never ignored, so a
// request can never set status, createdBy, rev or anything else. The field rules are the personal ones, taken from the
// shared validators (title, description, priority, tags, dueDate, dueTime; Q2: no subtasks, startTime, estimates, reminders).

export const PROJECT_TASK_FIELDS = ['title', 'description', 'priority', 'tags', 'dueDate', 'dueTime'] as const;
type TaskField = (typeof PROJECT_TASK_FIELDS)[number];

/** The fields an edit may state an expected value for: the six shared fields, and only those. */
export const PROJECT_BASE_FIELDS: readonly TaskField[] = PROJECT_TASK_FIELDS;

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

/** What a body asks for, in the shape `evaluateBase` (utils/taskConflict.ts) reads: values plus the fields to clear. */
export type ProjectTaskFields = {
  title?: string;
  description?: string;
  priority?: TaskPriority;
  tags?: string[];
  dueDate?: Date;
  dueTime?: string;
  /** `startTime` never occurs on a project task; it is here because the shared conflict code names it. */
  clear: { dueDate: boolean; dueTime: boolean; startTime: false };
};

const list = (keys: readonly string[]) => keys.join(', ');

/** The fields of a body, validated. `requireTitle` is for create. Does not check which keys are present. */
export const DUE_DATE_MESSAGE = 'dueDate must be a calendar date in YYYY-MM-DD form';
const CANONICAL_DAY = /^(\d{4}-\d{2}-\d{2})T00:00:00\.000Z$/;

/**
 * A project `dueDate` is a calendar DAY: a real date in strict YYYY-MM-DD form, stored as that day's UTC-midnight instant.
 * A timestamp is refused, so the contract does not depend on every client sending the right representation. `base` (what the
 * client believes is stored) may also be the canonical instant the server returns for a day (`YYYY-MM-DDT00:00:00.000Z`), so
 * a client can echo a value it received; it normalizes to the same day.
 */
const parseProjectDay = (raw: unknown, allowCanonicalInstant: boolean): Date | null => {
  if (typeof raw !== 'string') return null;
  const day = allowCanonicalInstant ? (CANONICAL_DAY.exec(raw)?.[1] ?? raw) : raw;
  return isValidCalendarDate(day) ? new Date(`${day}T00:00:00.000Z`) : null;
};

export function parseTaskFields(
  body: Record<string, unknown>,
  { requireTitle, allowCanonicalDay = false }: { requireTitle: boolean; allowCanonicalDay?: boolean },
): Result<ProjectTaskFields> {
  const result: ProjectTaskFields = { clear: { dueDate: false, dueTime: false, startTime: false } };

  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !isNonEmptyTitle(body.title)) return { ok: false, message: 'title must be a non-empty string' };
    const trimmed = body.title.trim();
    if (trimmed.length > TITLE_MAX_LENGTH) return { ok: false, message: `title must be at most ${TITLE_MAX_LENGTH} characters` };
    result.title = trimmed;
  } else if (requireTitle) {
    return { ok: false, message: 'title is required' };
  }

  if (body.description !== undefined) {
    if (typeof body.description !== 'string') return { ok: false, message: 'description must be a string' };
    const trimmed = body.description.trim();
    if (trimmed.length > DESCRIPTION_MAX_LENGTH) return { ok: false, message: `description must be at most ${DESCRIPTION_MAX_LENGTH} characters` };
    result.description = trimmed;
  }

  if (body.priority !== undefined) {
    if (!isValidPriority(body.priority)) return { ok: false, message: "priority must be one of 'low', 'medium', or 'high'" };
    result.priority = body.priority;
  }

  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || !body.tags.every((tag): tag is string => typeof tag === 'string')) {
      return { ok: false, message: 'tags must be an array of strings' };
    }
    if (body.tags.length > TAGS_MAX_COUNT) return { ok: false, message: `tags cannot have more than ${TAGS_MAX_COUNT} entries` };
    const trimmed = body.tags.map((tag) => tag.trim());
    if (trimmed.some((tag) => tag.length > TAG_MAX_LENGTH)) return { ok: false, message: `each tag must be at most ${TAG_MAX_LENGTH} characters` };
    result.tags = trimmed;
  }

  if (body.dueDate !== undefined) {
    if (isClearValue(body.dueDate)) result.clear.dueDate = true;
    else {
      const day = parseProjectDay(body.dueDate, allowCanonicalDay);
      if (!day) return { ok: false, message: DUE_DATE_MESSAGE };
      result.dueDate = day;
    }
  }

  if (body.dueTime !== undefined) {
    if (isClearValue(body.dueTime)) result.clear.dueTime = true;
    else if (!isValidDueTime(body.dueTime)) return { ok: false, message: 'dueTime must be a time of day in HH:mm (24-hour) form' };
    else result.dueTime = body.dueTime;
  }

  return { ok: true, value: result };
}

const unknownKeys = (body: Record<string, unknown>, allowed: readonly string[]) => Object.keys(body).filter((key) => !allowed.includes(key));

const parseMutationId = (raw: unknown): Result<string> =>
  typeof raw === 'string' && MUTATION_ID_PATTERN.test(raw)
    ? { ok: true, value: raw }
    : { ok: false, message: 'mutationId is required (8 to 64 letters, digits, "-" or "_")' };

export type CreateTaskInput = { mutationId: string; fields: ProjectTaskFields & { title: string } };

/** `{ mutationId, title, description?, priority?, tags?, dueDate?, dueTime? }` */
export function parseCreateTask(body: unknown): Result<CreateTaskInput> {
  if (!isPlainObject(body)) return { ok: false, message: BODY_MUST_BE_OBJECT };
  const allowed = ['mutationId', ...PROJECT_TASK_FIELDS];
  if (unknownKeys(body, allowed).length > 0) return { ok: false, message: `Only ${list(allowed)} can be sent` };
  const id = parseMutationId(body.mutationId);
  if (!id.ok) return id;
  const fields = parseTaskFields(body, { requireTitle: true });
  if (!fields.ok) return fields;
  if (fields.value.dueTime !== undefined && fields.value.dueDate === undefined) return { ok: false, message: DUE_TIME_NEEDS_DUE_DATE };
  return { ok: true, value: { mutationId: id.value, fields: fields.value as CreateTaskInput['fields'] } };
}

export const DUE_TIME_NEEDS_DUE_DATE = 'dueTime requires a dueDate';

export type UpdateTaskInput = { mutationId: string; fields: ProjectTaskFields; base?: BaseValues };

/** `{ mutationId, base?, <at least one of the six fields> }` */
export function parseUpdateTask(body: unknown): Result<UpdateTaskInput> {
  if (!isPlainObject(body)) return { ok: false, message: BODY_MUST_BE_OBJECT };
  const allowed = ['mutationId', 'base', ...PROJECT_TASK_FIELDS];
  if (unknownKeys(body, allowed).length > 0) return { ok: false, message: `Only ${list(allowed)} can be sent` };
  const id = parseMutationId(body.mutationId);
  if (!id.ok) return id;
  const parsed = parseTaskFields(body, { requireTitle: false });
  if (!parsed.ok) return parsed;
  const fields = parsed.value;
  if (!PROJECT_TASK_FIELDS.some((key) => body[key] !== undefined)) return { ok: false, message: `Provide at least one of ${list(PROJECT_TASK_FIELDS)}` };

  if (body.base === undefined) return { ok: true, value: { mutationId: id.value, fields } };

  // base (#62): for fields this edit sets or clears, the value the client expected. Parsed by the same field rules.
  if (!isPlainObject(body.base)) return { ok: false, message: `base must be an object` };
  for (const key of Object.keys(body.base)) {
    if (!isCheckedField(key) || !(PROJECT_BASE_FIELDS as readonly string[]).includes(key)) {
      return { ok: false, message: `base.${key} is not a field that can be checked (${list(PROJECT_BASE_FIELDS)})` };
    }
    if (body[key] === undefined) return { ok: false, message: `base.${key} is given but the edit does not change ${key}` };
  }
  const parsedBase = parseTaskFields(body.base, { requireTitle: false, allowCanonicalDay: true });
  if (!parsedBase.ok) return { ok: false, message: `base: ${parsedBase.message}` };
  const base: BaseValues = {};
  for (const key of Object.keys(body.base) as TaskField[]) {
    const known = bodyValue(parsedBase.value, key);
    if (known === undefined) return { ok: false, message: `base.${key} is not a usable value` };
    base[key] = known;
  }
  return { ok: true, value: { mutationId: id.value, fields, base } };
}

/** `{ mutationId }`, for close, reopen, delete and restore. */
export function parseMutationOnly(body: unknown): Result<string> {
  if (!isPlainObject(body)) return { ok: false, message: BODY_MUST_BE_OBJECT };
  if (unknownKeys(body, ['mutationId']).length > 0) return { ok: false, message: 'Only mutationId can be sent' };
  return parseMutationId(body.mutationId);
}

export const TASK_LIST_STATUSES = ['open', 'closed', 'deleted'] as const;
export type TaskListStatus = (typeof TASK_LIST_STATUSES)[number];

/** An opaque version token as the server formats it (utils/projectTaskVersion.ts); only its shape is checked here. */
export const VERSION_PATTERN = /^[A-Za-z0-9.]{1,64}$/;

export type TaskListQuery = { status: TaskListStatus; known?: string; pagination: ParsedPagination };

/** `?status=open|closed|deleted` (default open), `?known=<version>` (open only), `?page`, `?limit` (closed and deleted). */
export function parseTaskListQuery(query: Record<string, unknown>): Result<TaskListQuery> {
  const allowed = ['status', 'known', 'page', 'limit'];
  if (Object.keys(query).some((key) => !allowed.includes(key))) return { ok: false, message: `Only ${list(allowed)} can be sent` };
  const status = query.status ?? 'open';
  if (typeof status !== 'string' || !(TASK_LIST_STATUSES as readonly string[]).includes(status)) {
    return { ok: false, message: `status must be one of ${list(TASK_LIST_STATUSES)}` };
  }
  let known: string | undefined;
  if (query.known !== undefined) {
    if (typeof query.known !== 'string' || !VERSION_PATTERN.test(query.known)) return { ok: false, message: 'known must be a version token' };
    if (status !== 'open') return { ok: false, message: 'known can only be used with status=open' };
    known = query.known;
  }
  if (status === 'open' && (query.page !== undefined || query.limit !== undefined)) {
    return { ok: false, message: 'The open list is not paged' };
  }
  const pagination = parsePagination(query);
  if (!pagination.ok) return pagination;
  return { ok: true, value: { status: status as TaskListStatus, ...(known ? { known } : {}), pagination: pagination.value } };
}
