import { BODY_MUST_BE_OBJECT, isPlainObject } from './requestBody';

// Request bodies for the assignment routes (P5b). STRICT, like every project task body. Assignments are target-state
// operations, so none of them carries a mutation id.

export const ASSIGNMENT_STATUSES = ['todo', 'doing', 'done'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

/** PUT and DELETE state the target in the URL; they take no body (nothing, or `{}`). */
export const NO_BODY_MESSAGE = 'No body can be sent';

export function parseNoBody(body: unknown): Result<null> {
  if (body === undefined || body === null) return { ok: true, value: null };
  if (isPlainObject(body) && Object.keys(body).length === 0) return { ok: true, value: null };
  return { ok: false, message: NO_BODY_MESSAGE };
}

/** `{ status }` for PATCH: todo, doing or done. */
export function parseAssignmentStatus(body: unknown): Result<AssignmentStatus> {
  if (!isPlainObject(body)) return { ok: false, message: BODY_MUST_BE_OBJECT };
  if (Object.keys(body).some((key) => key !== 'status')) return { ok: false, message: 'Only status can be sent' };
  if (typeof body.status !== 'string' || !(ASSIGNMENT_STATUSES as readonly string[]).includes(body.status)) {
    return { ok: false, message: `status must be one of ${ASSIGNMENT_STATUSES.join(', ')}` };
  }
  return { ok: true, value: body.status as AssignmentStatus };
}
