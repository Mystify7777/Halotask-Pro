import { BODY_MUST_BE_OBJECT, isPlainObject } from './requestBody';

// The body of PUT /api/me/notifications (P8b, Q9). STRICT: exactly `{ push: boolean }`. There is no email control in P8
// (email is P8d), so an `email` key is refused like any other unknown key rather than silently accepted.

export const NOTIFICATION_PREFS_QUERY_MESSAGE = 'No query parameters can be sent';
export const NOTIFICATION_PREFS_BODY_MESSAGE = 'Send exactly { "push": true } or { "push": false }';

type Result = { ok: true; value: { push: boolean } } | { ok: false; message: string };

export function parseNotificationPrefs(body: unknown): Result {
  if (!isPlainObject(body)) return { ok: false, message: BODY_MUST_BE_OBJECT };
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== 'push' || typeof body.push !== 'boolean') return { ok: false, message: NOTIFICATION_PREFS_BODY_MESSAGE };
  return { ok: true, value: { push: body.push } };
}
