import { isObject, keysOf } from './projectResponses';
import type { ActivityEntry, ActivityPage, ActivityPerson, ActivityType, AssignmentStatus } from './types';

/**
 * The project activity feed answer (P6e), believed only in its exact pinned shape. halotasks-server/tests/contracts/projectActivity.json
 * is the canonical copy; projectActivity.contract.test.ts proves these constants equal it. An answer that is not exactly this (an extra
 * key, an unknown type, a wrong data shape, a page longer than asked for, entries out of order, a duplicate) is NOT believed: the caller
 * treats it as the server not answering, so nothing of it is shown.
 */
export const ACTIVITY_TYPES: readonly ActivityType[] = [
  'task.created', 'task.edited', 'task.closed', 'task.reopened', 'task.deleted', 'task.restored', 'task.assigned', 'task.unassigned',
  'assignment.status', 'project.created', 'project.updated', 'project.archived', 'project.unarchived', 'invite.sent', 'invite.revoked',
  'member.joined', 'member.left', 'member.removed', 'owner.transferred',
];
export const ENTRY_KEYS = ['actor', 'at', 'data', 'id', 'type'] as const;
export const ENTRY_OPTIONAL_KEYS = ['target', 'taskId'] as const;
export const PERSON_KEYS = ['id', 'name'] as const;
export const ACTIVITY_PAGING = { defaultLimit: 30, maxLimit: 50 } as const;
/** The keys of `data` for each type (sorted). */
export const DATA_KEYS: Record<ActivityType, readonly string[]> = {
  'task.created': ['title'], 'task.edited': ['fields', 'title'], 'task.closed': ['title'], 'task.reopened': ['title'], 'task.deleted': ['title'],
  'task.restored': ['title'], 'task.assigned': ['title'], 'task.unassigned': ['title'], 'assignment.status': ['status', 'title'],
  'project.created': ['name'], 'project.updated': ['fields'], 'project.archived': [], 'project.unarchived': [], 'invite.sent': [],
  'invite.revoked': [], 'member.joined': [], 'member.left': [], 'member.removed': [], 'owner.transferred': [],
};
const STATUSES: readonly AssignmentStatus[] = ['todo', 'doing', 'done'];
const ID = /^[a-f0-9]{24}$/i;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CURSOR = /^[A-Za-z0-9_-]{1,200}$/;

const isInstant = (value: unknown): value is string => typeof value === 'string' && ISO_INSTANT.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value);
export const isCursor = (value: unknown): value is string => typeof value === 'string' && CURSOR.test(value);
const sorted = (keys: readonly string[]) => [...keys].sort().join(',');
const taskType = (type: ActivityType) => type.startsWith('task.') || type === 'assignment.status';

const asPerson = (value: unknown): ActivityPerson | null =>
  isObject(value) && keysOf(value) === sorted(PERSON_KEYS) && isId(value.id) && typeof value.name === 'string' ? { id: value.id, name: value.name } : null;

const asData = (type: ActivityType, value: unknown): ActivityEntry['data'] | null => {
  if (!isObject(value) || keysOf(value) !== sorted(DATA_KEYS[type])) return null;
  const out: ActivityEntry['data'] = {};
  if ('title' in value) { if (typeof value.title !== 'string') return null; out.title = value.title; }
  if ('name' in value) { if (typeof value.name !== 'string') return null; out.name = value.name; }
  if ('fields' in value) {
    if (!Array.isArray(value.fields) || !value.fields.every((f) => typeof f === 'string')) return null;
    out.fields = value.fields as string[];
  }
  if ('status' in value) {
    const status = STATUSES.find((s) => s === value.status);
    if (!status) return null;
    out.status = status;
  }
  return out;
};

export function asActivityEntry(value: unknown): ActivityEntry | null {
  if (!isObject(value)) return null;
  const allowed = new Set<string>([...ENTRY_KEYS, ...ENTRY_OPTIONAL_KEYS]);
  const keys = Object.keys(value);
  if (!ENTRY_KEYS.every((k) => k in value) || !keys.every((k) => allowed.has(k))) return null;
  const type = ACTIVITY_TYPES.find((t) => t === value.type);
  if (!type || !isId(value.id) || !isInstant(value.at)) return null;
  const actor = asPerson(value.actor);
  const data = asData(type, value.data);
  if (!actor || !data) return null;
  let target: ActivityPerson | undefined;
  if ('target' in value) {
    const t = asPerson(value.target);
    if (!t) return null;
    target = t;
  }
  // Task and assignment entries name their task; nothing else does.
  if ('taskId' in value ? !taskType(type) || !isId(value.taskId) : taskType(type)) return null;
  return { id: value.id, type, at: value.at, actor, ...(target ? { target } : {}), ...('taskId' in value ? { taskId: value.taskId as string } : {}), data };
}

/** Newest first; the same time is ordered by id, larger first (the server's order). */
const before = (a: ActivityEntry, b: ActivityEntry): number => (a.at === b.at ? (a.id > b.id ? -1 : a.id < b.id ? 1 : 0) : a.at > b.at ? -1 : 1);
export const sortedNewestFirst = (entries: readonly ActivityEntry[]): ActivityEntry[] => [...entries].sort(before);

/** One page: 200, exactly `{activity, nextCursor}`, at most `limit` entries, in the server's order, none twice, a cursor only after a non-empty page. */
export function asActivityPage(answer: { status: number; data: unknown }, limit: number): ActivityPage | null {
  const body = answer.data;
  if (answer.status !== 200 || !isObject(body) || keysOf(body) !== 'activity,nextCursor' || !Array.isArray(body.activity) || body.activity.length > limit) return null;
  const entries: ActivityEntry[] = [];
  for (const raw of body.activity) {
    const entry = asActivityEntry(raw);
    if (!entry) return null;
    entries.push(entry);
  }
  if (new Set(entries.map((e) => e.id)).size !== entries.length) return null;
  for (let i = 1; i < entries.length; i++) if (before(entries[i - 1], entries[i]) >= 0) return null;
  const cursor = body.nextCursor;
  if (cursor !== null && (!isCursor(cursor) || entries.length === 0)) return null;
  return { entries, nextCursor: cursor };
}

export class UnexpectedActivityAnswer extends Error {
  constructor() {
    super('The server answered with something this app does not recognise.');
  }
}
