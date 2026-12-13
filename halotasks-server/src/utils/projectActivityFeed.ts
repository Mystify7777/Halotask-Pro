// The pure parts of the activity feed (P6d): the query parser and the cursor. No database, no models.

export const ACTIVITY_PAGE_DEFAULT = 30;
export const ACTIVITY_PAGE_MAX = 50;

export type ActivityCursor = { at: Date; eventId: string };
export type ActivityQuery = { limit: number; before: ActivityCursor | null };
type Result<T> = { ok: true; value: T } | { ok: false; message: string };

const EVENT_ID = /^[0-9a-f]{24}$/;
const CURSOR_BODY = /^([0-9]{1,16})\.([0-9a-f]{24})$/;
const MAX_TIME = 8.64e15; // the largest instant a Date can hold

/** The feed position after the last entry of a page: opaque to clients, `(at, eventId)` underneath (G4). */
export const encodeCursor = (at: Date, eventId: string): string => Buffer.from(`${at.getTime()}.${eventId}`, 'utf8').toString('base64url');

export function decodeCursor(raw: string): ActivityCursor | null {
  if (raw.length === 0 || raw.length > 64 || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  const match = CURSOR_BODY.exec(Buffer.from(raw, 'base64url').toString('utf8'));
  if (!match) return null;
  const millis = Number(match[1]);
  if (!Number.isSafeInteger(millis) || millis > MAX_TIME || !EVENT_ID.test(match[2])) return null;
  // Only the exact text this server writes is a cursor: re-encoding must give the same string (no alternative spellings).
  const at = new Date(millis);
  return encodeCursor(at, match[2]) === raw ? { at, eventId: match[2] } : null;
}

/** `?limit=` (1-50, default 30) and `?before=<cursor>`. Anything else is a 400, so a typo never silently returns a different page. */
export function parseActivityQuery(query: Record<string, unknown>): Result<ActivityQuery> {
  if (Object.keys(query).some((key) => key !== 'limit' && key !== 'before')) return { ok: false, message: 'Only limit, before can be sent' };
  let limit = ACTIVITY_PAGE_DEFAULT;
  if (query.limit !== undefined) {
    if (typeof query.limit !== 'string' || !/^[0-9]{1,3}$/.test(query.limit)) return { ok: false, message: `limit must be a whole number from 1 to ${ACTIVITY_PAGE_MAX}` };
    limit = Number(query.limit);
    if (limit < 1 || limit > ACTIVITY_PAGE_MAX) return { ok: false, message: `limit must be a whole number from 1 to ${ACTIVITY_PAGE_MAX}` };
  }
  let before: ActivityCursor | null = null;
  if (query.before !== undefined) {
    before = typeof query.before === 'string' ? decodeCursor(query.before) : null;
    if (!before) return { ok: false, message: 'before must be a cursor from a previous answer' };
  }
  return { ok: true, value: { limit, before } };
}
