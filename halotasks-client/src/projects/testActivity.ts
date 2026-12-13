import type { ActivityEntry, ActivityType } from './types';

/** Fixtures for the activity feed (P6e): entries exactly as the server answers them (projectActivity.json). */
export const entryId = (n: number): string => n.toString(16).padStart(24, '0');
export const PERSON_A = { id: 'a'.repeat(24), name: 'Ann' };
export const PERSON_B = { id: 'b'.repeat(24), name: 'Bob' };
const DATA: Record<ActivityType, ActivityEntry['data']> = {
  'task.created': { title: 'Write' }, 'task.edited': { title: 'Write', fields: ['title'] }, 'task.closed': { title: 'Write' }, 'task.reopened': { title: 'Write' },
  'task.deleted': { title: 'Write' }, 'task.restored': { title: 'Write' }, 'task.assigned': { title: 'Write' }, 'task.unassigned': { title: 'Write' },
  'assignment.status': { title: 'Write', status: 'doing' }, 'project.created': { name: 'Apollo' }, 'project.updated': { fields: ['name'] },
  'project.archived': {}, 'project.unarchived': {}, 'invite.sent': {}, 'invite.revoked': {}, 'member.joined': {}, 'member.left': {}, 'member.removed': {}, 'owner.transferred': {},
};
export const isTaskType = (type: ActivityType): boolean => type.startsWith('task.') || type === 'assignment.status';
/** Entry `n` is `n` minutes after 2026-12-01T00:00:00.000Z, so a higher `n` is newer. */
export const makeEntry = (n: number, type: ActivityType = 'task.created', extra: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: entryId(n),
  type,
  at: new Date(Date.UTC(2026, 11, 1, 0, n)).toISOString(),
  actor: PERSON_A,
  ...(isTaskType(type) ? { taskId: entryId(9000 + n) } : {}),
  data: { ...DATA[type] },
  ...extra,
});
export const feedAnswer = (entries: ActivityEntry[], nextCursor: string | null = null) => ({ status: 200, data: { activity: entries, nextCursor } });
/** A page of entries `from` down to `to` (newest first). */
export const run = (from: number, to: number): ActivityEntry[] => Array.from({ length: from - to + 1 }, (_, i) => makeEntry(from - i));
