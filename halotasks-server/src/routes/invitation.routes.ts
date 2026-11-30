import { Router } from 'express';
import { acceptInvitation } from '../controllers/projectMembership.controller';
import { authenticated, requireAuth } from '../middleware/auth.middleware';
import { invitationAcceptLimiter } from '../middleware/rateLimiters';

// /api/invitations (P3). Mounted only when PROJECTS_ENABLED is "true" (app.ts). It is outside /api/projects because the
// caller is not a member yet: the token, in the BODY so that it reaches no URL or access log, names the project.
// There is deliberately no preview route. tests/projectInvitations.routes.test.ts reads this router.

export const invitationRouter = Router();

invitationRouter.use(requireAuth);
// After requireAuth, so the limiter can key on the user.
invitationRouter.post('/accept', invitationAcceptLimiter, authenticated(acceptInvitation));

export default invitationRouter;
