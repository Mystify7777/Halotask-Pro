// Classifies what one push service answered (P8b, Q2). An ALLOWLIST grounded in the specifications and no wider: HTTP status
// alone is not a delivery guarantee, so a status is "definite" only where RFC 8030 (Web Push) or RFC 8292 (VAPID) says what it
// means for the message. Everything else is `ambiguous` and is NEVER retried (some notifications are lost instead of risking a
// duplicate). Pure, no I/O.
//
// Not verified, stated: the provider-specific documentation of FCM, Mozilla autopush, WNS and Apple was not read. A status that is
// not in the table below stays `ambiguous` until a later reviewed change adds it with its source.

export type PushOutcome = 'accepted' | 'gone' | 'rejected' | 'ambiguous';

export type PushStatusRule = {
  status: number;
  outcome: PushOutcome;
  /** What the specification says about this status, and how far it goes. */
  source: string;
  /** For 401 and 403: whether the specification REQUIRES this status (it does not) or only permits it. */
  statusRequired?: boolean;
};

export const PUSH_STATUS_TABLE: readonly PushStatusRule[] = [
  { status: 201, outcome: 'accepted', source: 'RFC 8030 section 5: 201 Created indicates that the push message was accepted' },
  { status: 202, outcome: 'accepted', source: 'RFC 8030 section 5: 202 is the same when respond-async is used (this server never sends that preference, so it is not expected)' },
  { status: 404, outcome: 'gone', source: 'RFC 8030 section 7.3: 404 for a push message subscription that has expired; the message was not accepted' },
  { status: 410, outcome: 'gone', source: 'Not in RFC 8030 for a push message (only for receipts); the major push services use it for an unsubscribed endpoint and web-push treats it like 404' },
  {
    status: 401,
    outcome: 'rejected',
    statusRequired: false,
    source: 'RFC 8292 section 3.1: a push service MUST reject a message with missing or invalid VAPID authentication (required); 401 for missing and 403 for invalid authentication are PERMITTED status codes, not mandated ones',
  },
  {
    status: 403,
    outcome: 'rejected',
    statusRequired: false,
    source: 'RFC 8292 section 3.1: rejection of invalid VAPID authentication is mandatory, 403 is a permitted status code, not a required one',
  },
];

// Deliberately NOT in the table (each is `ambiguous`): 400 (RFC 8030 requires it for certain malformed headers but says nothing about
// storage), 413 (allowed for an oversized body), 429 (allowed for a rate limit), every 5xx (an intermediary or the service may have
// queued the message before failing), 3xx, any other 4xx, any other 2xx, a connection reset, a timeout, no status, a non-error.

const RULES = new Map(PUSH_STATUS_TABLE.map((rule) => [rule.status, rule]));

/** `web-push` resolves on a 2xx with the response status; it throws a `WebPushError` with `statusCode` otherwise. */
export const classifyPushStatus = (statusCode: unknown): PushOutcome => {
  if (typeof statusCode !== 'number' || !Number.isInteger(statusCode)) return 'ambiguous';
  return RULES.get(statusCode)?.outcome ?? 'ambiguous';
};

export const classifyPushSuccess = (response: unknown): PushOutcome => classifyPushStatus((response as { statusCode?: unknown } | null)?.statusCode);

export const classifyPushError = (error: unknown): PushOutcome => classifyPushStatus((error as { statusCode?: unknown } | null)?.statusCode);

export type NotificationSettlement = { state: 'sent' | 'failed' | 'unknown'; code?: string };

/**
 * One row = up to ten endpoints. Any endpoint accepted -> `sent` (no retry, even if others failed); else any ambiguous ->
 * `unknown`; else (every endpoint definite: gone or rejected) -> `failed`, code `all_gone` when every one was gone and
 * `rejected` otherwise. Nothing is ever retried. An empty list is not a delivery: the caller decides what that means.
 */
export const aggregateOutcomes = (outcomes: readonly PushOutcome[]): NotificationSettlement => {
  if (outcomes.includes('accepted')) return { state: 'sent' };
  if (outcomes.includes('ambiguous') || outcomes.length === 0) return { state: 'unknown', code: outcomes.length === 0 ? 'no_attempt' : 'ambiguous' };
  return { state: 'failed', code: outcomes.every((outcome) => outcome === 'gone') ? 'all_gone' : 'rejected' };
};
