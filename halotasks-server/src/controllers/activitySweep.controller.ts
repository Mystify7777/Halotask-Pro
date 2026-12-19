import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { getActivitySweepCronSecret } from '../config/env';

// -- POST /api/internal/activity/sweep (Team/Projects P6c) --
// The trigger an EXTERNAL scheduler calls (Render cron job, GitHub Actions, any cron service) so activity events whose projection
// failed are never stranded; the production host may be asleep, so there is no timer in this process (a sweep also runs once at
// startup). Same rules as the email-reminder trigger: `Authorization: Bearer <ACTIVITY_SWEEP_CRON_SECRET>`, compared in constant
// time on SHA-256 digests; a DIFFERENT secret from the email one; no user token is accepted; with the secret unset the route does not
// exist (404); the body and query are ignored. It exists only when PROJECTS_ENABLED=true (the route is not registered otherwise).
// The 25 s budget of the sweep is soft (checked between operations), so an overlong database call can run past it.
// Idempotent: a repeated or concurrent call is harmless (drains are idempotent). At most one sweep runs per process at a time; an
// overlapping call gets 409 and can be retried. Answers counts only (no project, user, title or address).

const NOT_FOUND = { message: 'Not found' };
const digest = (value: string) => crypto.createHash('sha256').update(value).digest();

let running = false;

export const runActivitySweepHandler = async (req: Request, res: Response): Promise<void> => {
  res.set('Cache-Control', 'no-store');

  const secret = getActivitySweepCronSecret();
  if (!secret) {
    res.status(404).json(NOT_FOUND);
    return;
  }

  const header = req.get('authorization') ?? '';
  const presented = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  if (presented.length === 0 || !crypto.timingSafeEqual(digest(presented), digest(secret))) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }

  if (running) {
    res.status(409).json({ message: 'A sweep is already in progress' });
    return;
  }

  running = true;
  try {
    // Loaded here, not at the top: the models behind it register only when the projects feature is on.
    const { sweepActivity } = await import('../services/projectActivitySweeper.js');
    const summary = await sweepActivity();
    // P8b: assignment notifications follow the drain, so an event stranded in an outbox is projected and then notified in the same run.
    // The answer is unchanged (counts of the activity sweep only); the notification pass reports to the log and never throws.
    const { runNotificationPass } = await import('../services/projectNotifications.js');
    const notified = await runNotificationPass();
    if (notified.enabled) console.log(`[ProjectNotifications] Sweep pass: ${notified.materialized} materialized, ${notified.sent} sent, ${notified.failed} failed, ${notified.unknown} unknown, ${notified.skipped} skipped, ${notified.expired} expired, ${notified.errors} errors${notified.complete ? '' : ' (incomplete)'}`);
    res.status(200).json(summary);
  } catch (error) {
    console.error('[ProjectActivity] Sweep failed:', error instanceof Error ? error.message : error);
    res.status(500).json({ message: 'The sweep failed' });
  } finally {
    running = false;
  }
};
