import { Schema, model, models } from 'mongoose';
import { NOTIFICATION_RETENTION_DAYS } from '../config/projectNotifications';

/**
 * The durable record of one assignment notification (P8b): the idempotency ledger and the delivery log in one. One document per
 * (recipient, event, channel), enforced by a UNIQUE index, so the database decides that an event is materialized once across
 * repeated sweeps, the startup sweep, the detached trigger and concurrent workers.
 *
 * It holds identity, state and timestamps only: no title, no project or user name, no endpoint, no provider text. The wording
 * is composed at delivery time from the current records.
 *
 * States (services/projectNotifications.ts): pending -> claimed (conditional write, lease) -> exactly one of
 *   sent     at least one endpoint accepted
 *   failed   no endpoint accepted and every attempted one ended definitely (gone or rejected); `code` all_gone | rejected
 *   unknown  acceptance may have happened (an ambiguous outcome) or the claiming worker died: a lease that ran out
 *   skipped  intentionally not sent (a recheck failed, the cap, no owned endpoint, expired)
 * Every settled state is TERMINAL. The ONE exception to "never returns to pending": a failure BEFORE anything could be sent (a lookup
 * threw) releases the claim back to `pending`, at most MAX_LOOKUP_ATTEMPTS times in total, because nothing was attempted and a
 * retry cannot duplicate a message. Once the send may have started, nothing is ever retried.
 * Rows expire by themselves (TTL on `expireAt`).
 */
export const NOTIFICATION_CHANNELS = ['push'] as const;
export const NOTIFICATION_STATES = ['pending', 'claimed', 'sent', 'failed', 'unknown', 'skipped'] as const;
export type NotificationState = (typeof NOTIFICATION_STATES)[number];

const notificationSchema = new Schema(
  {
    /** The RECIPIENT: always the event's `targetUserId`, never taken from a request. */
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    eventId: { type: String, required: true, immutable: true },
    channel: { type: String, enum: NOTIFICATION_CHANNELS, required: true, immutable: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true, immutable: true },
    taskId: { type: Schema.Types.ObjectId, ref: 'ProjectTask', required: true, immutable: true },
    actorId: { type: Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
    /** The time of the assignment event (not of materialization): the notification window is measured from it. */
    eventAt: { type: Date, required: true, immutable: true },
    state: { type: String, enum: NOTIFICATION_STATES, required: true, default: 'pending' },
    /** How many times the pre-send checks threw and the row went back to `pending` (bounded by MAX_LOOKUP_ATTEMPTS). */
    attempts: { type: Number, min: 0, max: 10 },
    claimedAt: { type: Date },
    leaseUntil: { type: Date },
    settledAt: { type: Date },
    /** A short code for a settled row (all_gone, rejected, ambiguous, lease_expired, capped, expired, ...). Never provider text. */
    code: { type: String, maxlength: 40 },
    expireAt: { type: Date, required: true },
  },
  { timestamps: true },
);

notificationSchema.index({ userId: 1, eventId: 1, channel: 1 }, { unique: true });
// Delivery and recovery find rows by state, oldest event first. A quiet system has few `pending` or `claimed` rows.
notificationSchema.index({ state: 1, eventAt: 1 });
notificationSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const notificationExpiry = (now: Date): Date => new Date(now.getTime() + NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 * 1000);

// Route tests reload the app with vi.resetModules() while mongoose keeps its registry, so a second evaluation of this file must
// reuse the compiled model.
const compile = () => model('ProjectNotification', notificationSchema);
const ProjectNotification = (models.ProjectNotification as ReturnType<typeof compile> | undefined) ?? compile();

export default ProjectNotification;
