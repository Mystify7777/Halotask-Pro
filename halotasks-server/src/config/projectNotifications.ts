// Assignment notifications (P8b). Adjustable constants, in one place so a review can see every number. Like the other D13 limits
// they are working guesses, not architectural values.

/** An assignment event older than this is not notified (an alert that old is noise). `at` is the event time, so a late projection is still found while inside. */
export const NOTIFY_WINDOW_MS = 6 * 60 * 60 * 1000;

/** Pushes one recipient may be sent per clock hour (one reservation per delivery attempt, taken before sending). A fixed hourly bucket, not a sliding window. */
export const PUSH_CAP_PER_HOUR = 30;

/** How long a push service keeps a message for an offline device (the Web Push TTL header), in seconds. */
export const PUSH_MESSAGE_TTL_SECONDS = 6 * 60 * 60;

/** How long a worker may hold a claim. A claim older than this belonged to a worker that died mid-send: the message MAY have gone out, so it becomes `unknown`, never retried. */
/** A row whose PRE-SEND checks threw (nothing had left the process) goes back to `pending` up to this many times in total, then is settled `skipped`/`lookup_failed`. */
export const MAX_LOOKUP_ATTEMPTS = 3;
export const NOTIFICATION_LEASE_MS = 2 * 60 * 1000;

/** Ledger rows expire by themselves (TTL), long after the notification window can reopen. */
export const NOTIFICATION_RETENTION_DAYS = 30;
/** Hourly counters expire by themselves. */
export const NOTIFICATION_COUNTER_RETENTION_DAYS = 2;

/** Activity rows read per page while materializing, and the most rows one run materializes (a run that stops at the cap reports `complete: false`). */
export const MATERIALIZE_PAGE = 200;
export const MATERIALIZE_MAX_PER_RUN = 2000;
/** Pending rows delivered per page, and the most one run delivers. */
export const DELIVER_PAGE = 50;
export const DELIVER_MAX_PER_RUN = 500;

/** The soft time budget of the notification pass that follows a sweep. Checked between operations, so a call already running is not interrupted. */
export const NOTIFICATION_PASS_BUDGET_MS = 10_000;

/** What the push payload says (Q4). One constant so a generic wording is a one-line change. */
export const ASSIGNED_PUSH_TITLE = 'Assigned to you';
/** Each name in the body is cut to this many characters (the relay body limit is 500). */
export const NAME_PART_MAX = 100;

/**
 * The most bytes one push payload may take once serialised (RFC 8291: 4096 minus encryption overhead). The same number as
 * PUSH_PAYLOAD_MAX_BYTES in utils/pushValidators.ts; a drift test pins that they stay equal (project files do not import push code).
 */
export const NOTIFICATION_PAYLOAD_MAX_BYTES = 3993;
