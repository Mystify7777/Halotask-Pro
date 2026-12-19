import { ASSIGNED_PUSH_TITLE, DELIVER_MAX_PER_RUN, DELIVER_PAGE, MATERIALIZE_MAX_PER_RUN, MATERIALIZE_PAGE, NAME_PART_MAX, MAX_LOOKUP_ATTEMPTS, NOTIFICATION_LEASE_MS, NOTIFICATION_PAYLOAD_MAX_BYTES, NOTIFICATION_PASS_BUDGET_MS, NOTIFY_WINDOW_MS, PUSH_CAP_PER_HOUR } from '../config/projectNotifications';
import Project from '../models/Project.model';
import ProjectActivity from '../models/ProjectActivity.model';
import ProjectNotification, { notificationExpiry } from '../models/ProjectNotification.model';
import NotificationCounter, { counterExpiry } from '../models/NotificationCounter.model';
import User from '../models/User.model';
import { isDuplicateKey } from '../utils/projectActivityEvents';
import { toSingleLine } from '../utils/invitationMessage';
import { aggregateOutcomes } from '../utils/pushOutcome';
import { activeMemberIds, findAssignment } from './projectAssignmentReads';
import { ownedSubscriptions, sendToSubscriptions, vapidConfigured } from './pushDelivery';
import { readTask, type TaskContext } from './projectTasks';

// Assignment notifications (P8b, Q1-Q4, Q10). Push only; email is P8d.
//
// MATERIALIZATION. Nothing here runs inside the awaited activity drain and no P6 code was changed. A notification row is created
// from a DURABLE `task.assigned` ProjectActivity entry, which exists only after the event was projected. Three triggers, all
// idempotent because the ledger row is unique per (recipient, event, channel): a detached call after the assignment request has
// answered (scoped to that task and target), the scheduled sweep and the startup sweep. A crash between the commit and a trigger
// loses nothing durable; the next sweep finds the entry while it is inside NOTIFY_WINDOW_MS.
//
// STATES. pending -> claimed (conditional write, lease) -> exactly one of sent | failed | unknown | skipped. Every settled state is
// TERMINAL, and once the send may have started nothing is ever retried. The ONE way back to `pending` is a throw in the PRE-SEND
// checks (a lookup failed, nothing was attempted, so a retry cannot duplicate a message): the claim is released with `attempts`
// counted, at most MAX_LOOKUP_ATTEMPTS in total, then the row settles `skipped`/`lookup_failed` (releaseAfterLookupFailure). No
// row is ever claimed by two workers at once. A row that no worker has claimed yet
// (a crash before the claim) is simply picked up by the next pass inside the window: that is its first attempt. A claim whose
// lease ran out belonged to a worker that died; the message MAY have been sent, so it becomes `unknown`.
//
// GUARANTEE, and no more: at most one materialized row per (recipient, event, channel); at most one ACCEPTED delivery per row
// unless a push service itself duplicates; delivery is best effort. A crash after a push service accepts and before `sent` is
// recorded settles as `unknown`, so a notification can be lost, never duplicated by us.

type Row = Record<string, any>;

const HOUR_MS = 60 * 60 * 1000;
const sleeps = { clock: () => new Date() };
/** A seam for tests: the time source. */
export const notificationClock = sleeps;

export type PassScope = { projectId?: string; taskId?: string; targetUserId?: string };

export type NotificationPassSummary = {
  /** false = push is not configured on this server (no VAPID keys), so nothing was read or written. */
  enabled: boolean;
  materialized: number;
  sent: number;
  failed: number;
  unknown: number;
  skipped: number;
  /** Rows settled by housekeeping: claims whose lease ran out (`unknown`) and rows older than the window (`skipped`). */
  expired: number;
  /** Rows whose processing threw (they stay as they are: pending, or claimed until the lease runs out). */
  errors: number;
  /** false = the time budget or a per-run cap ended the pass with work left; the next trigger continues. */
  complete: boolean;
};

const emptySummary = (enabled: boolean): NotificationPassSummary => ({ enabled, materialized: 0, sent: 0, failed: 0, unknown: 0, skipped: 0, expired: 0, errors: 0, complete: true });

// -- The ledger -------------------------------------------------------------------------------------------------------------

/** Settles a row, only while it is still `claimed` (a row whose lease already ran out stays `unknown`). */
const settle = (row: Row, state: 'sent' | 'failed' | 'unknown' | 'skipped', code: string | undefined, now: Date) =>
  ProjectNotification.updateOne({ _id: row._id, state: 'claimed' }, { $set: { state, settledAt: now, ...(code ? { code } : {}) } });

type Settled = 'sent' | 'failed' | 'unknown' | 'skipped';

/**
 * A failure BEFORE the send (a lookup threw): nothing has left this process, so a retry cannot duplicate a message. Back to
 * `pending` (conditional on still being ours, i.e. `claimed`) with the attempt counted; after MAX_LOOKUP_ATTEMPTS the row is
 * settled `skipped`/`lookup_failed` so a persistent fault cannot loop for the whole window. The hourly counter may have been
 * incremented before the failure; a retry can then count one slot twice, which only errs towards sending less. The 6 h window
 * still bounds everything: a row older than it is expired by housekeeping or by the check at the top of `deliver`.
 */
const releaseAfterLookupFailure = async (row: Row, now: Date): Promise<Settled | null> => {
  const attempts = (typeof row.attempts === 'number' ? row.attempts : 0) + 1;
  if (attempts >= MAX_LOOKUP_ATTEMPTS) {
    await settle(row, 'skipped', 'lookup_failed', now).catch(() => undefined);
    return 'skipped';
  }
  await ProjectNotification.updateOne(
    { _id: row._id, state: 'claimed' },
    { $set: { state: 'pending', attempts }, $unset: { claimedAt: 1, leaseUntil: 1 } },
  ).catch(() => undefined); // if even this write fails the lease runs out and housekeeping settles the row `unknown`
  return null; // not settled: the next sweep or trigger picks it up again
};

/** `pending` -> `claimed`: one conditional write, so exactly one worker owns a row. null = somebody else has it, or it is no longer pending. */
const claim = (row: Row, now: Date): Promise<Row | null> =>
  ProjectNotification.findOneAndUpdate(
    { _id: row._id, state: 'pending' },
    { $set: { state: 'claimed', claimedAt: now, leaseUntil: new Date(now.getTime() + NOTIFICATION_LEASE_MS) } },
    { returnDocument: 'after' },
  ).lean() as unknown as Promise<Row | null>;

/**
 * Housekeeping, once per sweep: a claim whose lease ran out becomes `unknown` (its worker died, the message may have gone out),
 * and a `pending` row older than the window is `skipped` (expired). Returns how many rows moved.
 */
export const settleExpired = async (now: Date): Promise<number> => {
  const lease = await ProjectNotification.updateMany({ state: 'claimed', leaseUntil: { $lte: now } }, { $set: { state: 'unknown', code: 'lease_expired', settledAt: now } });
  const old = await ProjectNotification.updateMany(
    { state: 'pending', eventAt: { $lt: new Date(now.getTime() - NOTIFY_WINDOW_MS) } },
    { $set: { state: 'skipped', code: 'expired', settledAt: now } },
  );
  return (lease.modifiedCount ?? 0) + (old.modifiedCount ?? 0);
};

// -- Materialization --------------------------------------------------------------------------------------------------------

/** One ledger row from one `task.assigned` activity entry. Idempotent. Returns true when THIS call created it. */
const materializeOne = async (entry: Row, now: Date): Promise<boolean> => {
  const recipient = entry.targetUserId ? String(entry.targetUserId) : null;
  // Self-assignment is not notified (Q1), and an entry without a target has nobody to tell.
  if (!recipient || recipient === String(entry.actorId) || !entry.taskId) return false;
  try {
    const result = await ProjectNotification.updateOne(
      { userId: recipient, eventId: entry.eventId, channel: 'push' },
      {
        $setOnInsert: {
          projectId: entry.projectId,
          taskId: entry.taskId,
          actorId: entry.actorId,
          eventAt: entry.at,
          state: 'pending',
          expireAt: notificationExpiry(now),
        },
      },
      { upsert: true },
    );
    return result.upsertedCount === 1;
  } catch (error) {
    if (isDuplicateKey(error)) return false; // another worker created it between our check and our write: already materialized
    throw error;
  }
};

/**
 * Creates the missing ledger rows for `task.assigned` entries inside the window, newest first, page by page, until the budget or
 * the per-run cap ends it. Returns how many rows it created and whether it looked at everything in the window.
 */
export const materialize = async (scope: PassScope, now: Date, deadline: number): Promise<{ created: number; complete: boolean }> => {
  const since = new Date(now.getTime() - NOTIFY_WINDOW_MS);
  let created = 0;
  let seen = 0;
  let cursor: { at: Date; _id: unknown } | null = null;

  for (;;) {
    if (Date.now() >= deadline || seen >= MATERIALIZE_MAX_PER_RUN) return { created, complete: false };
    const filter: Row = { type: 'task.assigned', at: { $gte: since } };
    if (scope.projectId) filter.projectId = scope.projectId;
    if (scope.taskId) filter.taskId = scope.taskId;
    if (scope.targetUserId) filter.targetUserId = scope.targetUserId;
    if (cursor) filter.$or = [{ at: { $lt: cursor.at } }, { at: cursor.at, _id: { $lt: cursor._id } }];

    const page = (await ProjectActivity.find(filter)
      .sort({ at: -1, _id: -1 })
      .limit(MATERIALIZE_PAGE)
      .select('eventId projectId taskId actorId targetUserId at')
      .lean()) as unknown as Row[];
    for (const entry of page) {
      if (await materializeOne(entry, now)) created += 1;
    }
    seen += page.length;
    if (page.length < MATERIALIZE_PAGE) return { created, complete: true };
    const last = page[page.length - 1];
    cursor = { at: last.at, _id: last._id };
  }
};

// -- The cap ----------------------------------------------------------------------------------------------------------------

/**
 * One reservation of the recipient's hourly push budget, taken BEFORE sending. Every step is one atomic single-document operation:
 *   1. a conditional increment without upsert (the bucket exists and has room)        -> reserved;
 *   2. otherwise create the bucket with count 1                                        -> reserved;
 *   3. a duplicate key on that insert only says another worker created the bucket first, NOT that it is full: try step 1 once more.
 *      If that matches nothing, the bucket exists and is at the cap                    -> capped.
 * A duplicate key is never read as "capped" by itself. A reservation whose send then fails is not returned: the cap bounds attempts.
 */
export const reservePush = async (userId: string, now: Date): Promise<boolean> => {
  const bucket = new Date(Math.floor(now.getTime() / HOUR_MS) * HOUR_MS);
  const take = async () => Boolean(await NotificationCounter.findOneAndUpdate({ userId, bucket, count: { $lt: PUSH_CAP_PER_HOUR } }, { $inc: { count: 1 } }, { returnDocument: 'after' }).lean());

  if (await take()) return true;
  try {
    await NotificationCounter.create({ userId, bucket, count: 1, expireAt: counterExpiry(bucket) });
    return true;
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
  return take();
};

// -- The send-time recheck --------------------------------------------------------------------------------------------------

type Checked = { ok: false; code: string } | { ok: true; payload: string };

const truncate = (value: string, max: number): string => {
  const chars = Array.from(value);
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join('')}…`;
};
const clean = (value: unknown, fallback: string): string => truncate(toSingleLine(typeof value === 'string' ? value : ''), NAME_PART_MAX) || fallback;

/**
 * Everything is read NOW, at delivery time; any miss settles the row `skipped` with the code of the first term that failed. The
 * terms: (1) the assignment row is active, not done, and `assignedEventId` is exactly this event (an old event whose assignment was
 * removed and added again no longer matches); (2) the task is open and not deleted; the project is active; the recipient is an
 * active member and not the actor; (3) the recipient's CURRENT preference is on. Endpoint ownership and the cap follow in `deliver`.
 */
const recheck = async (row: Row): Promise<Checked> => {
  const projectId = String(row.projectId);
  const taskId = String(row.taskId);
  const recipient = String(row.userId);

  if (recipient === String(row.actorId)) return { ok: false, code: 'self' };

  const assignment = await findAssignment(projectId, taskId, recipient);
  if (!assignment || assignment.removedAt != null) return { ok: false, code: 'unassigned' };
  if (assignment.status === 'done') return { ok: false, code: 'done' };
  if (assignment.assignedEventId !== row.eventId) return { ok: false, code: 'superseded' };

  const task = await readTask({ projectId } as TaskContext, taskId);
  if (!task || task.deletedAt != null) return { ok: false, code: 'task_gone' };
  if (task.status !== 'open') return { ok: false, code: 'task_closed' };

  const project = (await Project.findOne({ _id: projectId }).select('name status').lean()) as Row | null;
  if (!project || project.status !== 'active') return { ok: false, code: 'project_archived' };

  if (!(await activeMemberIds(projectId)).has(recipient)) return { ok: false, code: 'not_a_member' };

  const user = (await User.findById(recipient).select('projectNotifications').lean()) as Row | null;
  if (user?.projectNotifications?.push !== true) return { ok: false, code: 'preference_off' };

  const entry = (await ProjectActivity.findOne({ eventId: row.eventId }).select('actorName').lean()) as Row | null;
  const body = `${clean(entry?.actorName, 'Someone')} assigned you "${clean(task.title, 'a task')}" in ${clean(project.name, 'a project')}`;
  const payload = JSON.stringify({ title: ASSIGNED_PUSH_TITLE, body, tag: `halotask-assigned-${taskId}`, url: `/projects/${projectId}/tasks`, renotify: true });
  if (Buffer.byteLength(payload, 'utf8') > NOTIFICATION_PAYLOAD_MAX_BYTES) return { ok: false, code: 'payload_too_large' };
  return { ok: true, payload };
};

// -- Delivery ---------------------------------------------------------------------------------------------------------------

/** Claims one pending row and takes it to a terminal state. null = the row was not ours to deliver. */
export const deliver = async (pending: Row, now: Date): Promise<Settled | null> => {
  const row = await claim(pending, now);
  if (!row) return null;

  if (new Date(row.eventAt).getTime() < now.getTime() - NOTIFY_WINDOW_MS) {
    await settle(row, 'skipped', 'expired', now);
    return 'skipped';
  }

  // Before the first send nothing has left this process, so a throw here is safe to retry (bounded): see releaseAfterLookupFailure.
  let subscriptions: Awaited<ReturnType<typeof ownedSubscriptions>>;
  let payload: string;
  try {
    const checked = await recheck(row);
    if (!checked.ok) {
      await settle(row, 'skipped', checked.code, now);
      return 'skipped';
    }
    payload = checked.payload;
    subscriptions = await ownedSubscriptions(String(row.userId));
    if (subscriptions.length === 0) {
      await settle(row, 'skipped', 'no_endpoint', now);
      return 'skipped';
    }
    if (!(await reservePush(String(row.userId), now))) {
      await settle(row, 'skipped', 'capped', now);
      return 'skipped';
    }
  } catch (error) {
    console.error('[ProjectNotifications] A notification was not sent (lookup failed):', error instanceof Error ? error.message : error);
    return releaseAfterLookupFailure(row, now);
  }

  // From here the message may leave. If the send machinery itself throws, whether anything was accepted is unknown.
  let settlement: ReturnType<typeof aggregateOutcomes>;
  try {
    settlement = aggregateOutcomes(await sendToSubscriptions(String(row.userId), subscriptions, payload));
  } catch {
    settlement = { state: 'unknown', code: 'send_error' };
  }
  await settle(row, settlement.state, settlement.code, now);
  return settlement.state;
};

const count = (summary: NotificationPassSummary, state: Settled | null) => {
  if (state) summary[state] += 1;
};

/** Delivers the `pending` rows inside the window, oldest event first, each at most once per pass. */
const deliverPending = async (scope: PassScope, now: Date, deadline: number, summary: NotificationPassSummary): Promise<void> => {
  const attempted = new Set<string>();
  while (attempted.size < DELIVER_MAX_PER_RUN) {
    if (Date.now() >= deadline) {
      summary.complete = false;
      return;
    }
    const filter: Row = { state: 'pending', eventAt: { $gte: new Date(now.getTime() - NOTIFY_WINDOW_MS) } };
    if (scope.projectId) filter.projectId = scope.projectId;
    if (scope.taskId) filter.taskId = scope.taskId;
    if (scope.targetUserId) filter.userId = scope.targetUserId;
    // rows already tried in this pass that are still pending (their claim write failed) come back first: ask for enough to get past them
    const rows = ((await ProjectNotification.find(filter).sort({ eventAt: 1 }).limit(attempted.size + DELIVER_PAGE).lean()) as unknown as Row[]).filter((row) => !attempted.has(String(row._id))).slice(0, DELIVER_PAGE);
    if (rows.length === 0) return;
    for (const row of rows) {
      if (Date.now() >= deadline) {
        summary.complete = false;
        return;
      }
      attempted.add(String(row._id));
      try {
        count(summary, await deliver(row, now));
      } catch (error) {
        summary.errors += 1;
        console.error('[ProjectNotifications] A row could not be processed:', error instanceof Error ? error.message : error);
      }
    }
  }
  summary.complete = false;
};

// -- Triggers ---------------------------------------------------------------------------------------------------------------

/**
 * The pass the sweeps run (scheduled and startup): housekeeping, then materialize, then deliver. A no-op that touches nothing when
 * push is not configured (no VAPID keys: nothing could be delivered). Never throws.
 */
export async function runNotificationPass(options: { budgetMs?: number; scope?: PassScope; housekeeping?: boolean } = {}): Promise<NotificationPassSummary> {
  if (!vapidConfigured()) return emptySummary(false);
  const summary = emptySummary(true);
  const now = notificationClock.clock();
  const deadline = Date.now() + (options.budgetMs ?? NOTIFICATION_PASS_BUDGET_MS);
  const scope = options.scope ?? {};

  try {
    if (options.housekeeping !== false) summary.expired = await settleExpired(now);
    const made = await materialize(scope, now, deadline);
    summary.materialized = made.created;
    if (!made.complete) summary.complete = false;
    await deliverPending(scope, now, deadline, summary);
  } catch (error) {
    summary.errors += 1;
    summary.complete = false;
    console.error('[ProjectNotifications] The pass failed:', error instanceof Error ? error.message : error);
  }
  return summary;
}

/** Test seam: how the detached call is deferred. */
export const detached = { defer: (run: () => void): void => void setImmediate(run) };

/**
 * The detached trigger after an assignment request has ANSWERED: not awaited, never throws into the request, scoped to that task and
 * target, no housekeeping. It is an optimisation of latency, not the guarantee: if it never runs (a crash) the sweeps find the event.
 */
export function scheduleAssignmentNotification(scope: Required<PassScope>): void {
  if (!vapidConfigured()) return;
  try {
    detached.defer(() => {
      void runNotificationPass({ scope, housekeeping: false, budgetMs: NOTIFICATION_PASS_BUDGET_MS }).catch(() => undefined);
    });
  } catch {
    // nothing may reach the request that has already been answered; the sweeps find the event
  }
}

/** The startup pass: after the database is connected. Never throws. */
export async function runStartupNotificationPass(): Promise<void> {
  const summary = await runNotificationPass();
  if (!summary.enabled) return;
  console.log(`[ProjectNotifications] Startup pass: ${summary.materialized} materialized, ${summary.sent} sent, ${summary.failed} failed, ${summary.unknown} unknown, ${summary.skipped} skipped, ${summary.expired} expired, ${summary.errors} errors${summary.complete ? '' : ' (incomplete)'}`);
}
