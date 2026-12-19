import type { ValidationResult } from './pushValidators';

/**
 * The client sequence of a push subscribe / unsubscribe request (P8a ordering). The browser stamps each request with a number that
 * only grows (wall-clock milliseconds, made strictly increasing per tab); the server applies an operation on an endpoint only if its
 * sequence is above the highest it has applied, so a request that was sent earlier but arrives later can no longer undo a later one.
 *
 * Optional, for clients that predate it: no sequence = the previous arrival-order behaviour, unchanged.
 * Bounded above so a buggy or hostile client cannot send a sequence so large that every later request of that browser is "stale".
 */
export const PUSH_SEQUENCE_MAX_AHEAD_MS = 24 * 60 * 60 * 1000;
/** How long the release marker outlives its sign-out: longer than any request can reasonably stay in flight. */
export const PUSH_RELEASE_MARK_TTL_DAYS = 7;

export function parsePushSequence(body: unknown, now: number = Date.now()): ValidationResult<number | null> {
  const value = (body as { seq?: unknown } | null)?.seq;
  if (value === undefined) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    return { ok: false, message: 'seq must be a positive integer.' };
  }
  if (value > now + PUSH_SEQUENCE_MAX_AHEAD_MS) return { ok: false, message: 'seq is too far in the future.' };
  return { ok: true, value };
}
