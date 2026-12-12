import { Router } from 'express';
import { runEmailRemindersHandler } from '../controllers/emailReminders.controller';
import { runActivitySweepHandler } from '../controllers/activitySweep.controller';
import { isProjectsEnabled } from '../config/env';
import { internalRunLimiter } from '../middleware/rateLimiters';

const router = Router();

// Deliberately NOT behind requireAuth: callers are schedulers, not users. The controller authenticates the shared secret.
router.post('/email-reminders/run', internalRunLimiter, runEmailRemindersHandler);

// Team/Projects P6c: only with PROJECTS_ENABLED=true (D17); off, the path does not exist. Its own secret (ACTIVITY_SWEEP_CRON_SECRET).
if (isProjectsEnabled()) router.post('/activity/sweep', internalRunLimiter, runActivitySweepHandler);

export default router;
