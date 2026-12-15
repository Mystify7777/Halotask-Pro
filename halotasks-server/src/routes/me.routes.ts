import { Router, type RequestHandler } from 'express';
import { getMyWork } from '../controllers/myWork.controller';
import { authenticated, requireAuth } from '../middleware/auth.middleware';

// /api/me (P7a). Mounted only when PROJECTS_ENABLED is "true" (app.ts), like /api/projects: with the flag off the route is the
// standard 404 and no project model is loaded. It holds the viewer's cross-project views; today only My Work.
// tests/myWork.routes.test.ts reads this router.

export const meRouter = Router();

meRouter.use(requireAuth);
meRouter.get('/work', authenticated(getMyWork));

/** What app.ts mounts. */
export const meHandler: RequestHandler = (req, res, next) => meRouter(req, res, next);

export default meRouter;
