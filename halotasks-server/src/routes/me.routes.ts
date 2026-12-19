import { Router, type RequestHandler } from 'express';
import { getMyWork } from '../controllers/myWork.controller';
import { getNotificationPrefs, putNotificationPrefs } from '../controllers/projectNotificationPrefs.controller';
import { authenticated, requireAuth } from '../middleware/auth.middleware';
import { notificationPrefsLimiter } from '../middleware/rateLimiters';

// /api/me (P7a). Mounted only when PROJECTS_ENABLED is "true" (app.ts), like /api/projects: with the flag off the route is the
// standard 404 and no project model is loaded. It holds the viewer's cross-project views and settings: My Work (P7a) and the
// project notification preference (P8b, push only).
// tests/myWork.routes.test.ts reads this router.

export const meRouter = Router();

meRouter.use(requireAuth);
meRouter.get('/work', authenticated(getMyWork));
meRouter.get('/notifications', notificationPrefsLimiter, authenticated(getNotificationPrefs));
meRouter.put('/notifications', notificationPrefsLimiter, authenticated(putNotificationPrefs));

/** What app.ts mounts. */
export const meHandler: RequestHandler = (req, res, next) => meRouter(req, res, next);

export default meRouter;
