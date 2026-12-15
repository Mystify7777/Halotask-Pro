import cors from 'cors';
import express from 'express';
import aiRoutes from './routes/ai.routes';
import authRoutes from './routes/auth.routes';
import healthRoutes from './routes/health.routes';
import pushRoutes from './routes/push.routes';
import taskRoutes from './routes/task.routes';
import treeRoutes from './routes/tree.routes';
import userRoutes from './routes/user.routes';
import historyRoutes from './routes/history.routes';
import internalRoutes from './routes/internal.routes';
import completionEventRoutes from './routes/completionEvent.routes';
import { resolveOrigin } from './config/cors';
import { getTrustProxyHops, isMcpEnabled, isProjectsEnabled } from './config/env';
import { securityHeaders } from './middleware/securityHeaders';
import { isMalformedJsonBodyError, isPayloadTooLargeError } from './utils/httpErrors';

const app = express();

// What req.ip means (and so every IP-keyed rate limit) depends on how many reverse proxies sit in
// front of this process. Explicit and conservative: 0 hops (forwarded headers ignored) unless
// TRUST_PROXY_HOPS says otherwise. See docs/context.md "Rate Limiting".
app.set('trust proxy', getTrustProxyHops());

// Don't advertise the framework (X-Powered-By: Express).
app.disable('x-powered-by');

// Security headers go FIRST, before cors(): cors() answers preflights itself without calling next(), so
// anything mounted after it would miss those responses. See docs/context.md "API Security Headers".
app.use(securityHeaders());

app.use(cors({ origin: resolveOrigin(), credentials: true }));

// Limit JSON body size to prevent large-payload memory exhaustion attacks
app.use(express.json({ limit: '1mb' }));

// ── Routes ──────────────────────────────────────────────────────────────────────
app.get('/', (_req, res) => {
  res.send('HaloTasks API running');
});

// Public readiness probe for the pre-login cold-start experience (Issue #12). Mounted before every authenticated route.
app.use('/api/health', healthRoutes);

app.use('/api/auth',  authRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/push', pushRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/tree',  treeRoutes);
app.use('/api/history', historyRoutes);
app.use('/api/completion-events', completionEventRoutes);
app.use('/api/user', userRoutes);
app.use('/api/internal', internalRoutes);

// MCP Phase 1 (Issue #66): authenticated, read-only Model Context Protocol endpoint, OPT-IN (MCP_ENABLED=true).
// Authentication remains the existing HaloTask JWT/session-generation check; MCP has no shared server secret.
// Loaded lazily so a deployment that has not enabled it (or runs a Node too old to require() the ESM-only SDK) never
// touches the SDK and cannot be broken by it.
if (isMcpEnabled()) {
  const loadMcp = import('./routes/mcp.routes.js').then((module) => module.mcpRouter);
  loadMcp.catch((error: unknown) => {
    // Visible at startup; every /mcp request then fails closed with the generic 500 below, and the rest of the API is unaffected.
    console.error('[MCP] The MCP endpoint could not be loaded:', error instanceof Error ? error.message : error);
  });
  app.use('/mcp', (req, res, next) => {
    loadMcp.then((router) => router(req, res, next), next);
  });
}

// Team/Projects foundation (Issue #70), OPT-IN (PROJECTS_ENABLED=true). Off: nothing is mounted, so /api/projects gets the
// standard 404 below. Loaded lazily so that with the flag off the project models are never even registered (Mongoose would
// otherwise create their collections and indexes).
if (isProjectsEnabled()) {
  // The require() fallback is for `npm run dev`: ts-node-dev cannot resolve the ".js" name to the .ts source through
  // import(), but its require hook can. The compiled build and the tests use the import().
  const loadProjects = import('./routes/project.routes.js')
    .catch((error: NodeJS.ErrnoException): typeof import('./routes/project.routes.js') => {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' && error.code !== 'MODULE_NOT_FOUND') throw error;
      return require('./routes/project.routes');
    })
    .then((module) => module.projectsHandler);
  loadProjects.catch((error: unknown) => {
    // Visible at startup; every /api/projects request then fails closed with the generic 500, and the rest of the API is unaffected.
    console.error('[Projects] The project routes could not be loaded:', error instanceof Error ? error.message : error);
  });
  app.use('/api/projects', (req, res, next) => {
    loadProjects.then((handler) => handler(req, res, next), next);
  });

  // The viewer's cross-project views (P7a, My Work): /api/me, outside /api/projects because no single project is named.
  const loadMe = import('./routes/me.routes.js')
    .catch((error: NodeJS.ErrnoException): typeof import('./routes/me.routes.js') => {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' && error.code !== 'MODULE_NOT_FOUND') throw error;
      return require('./routes/me.routes');
    })
    .then((module) => module.meHandler);
  loadMe.catch((error: unknown) => {
    console.error('[Projects] The /api/me routes could not be loaded:', error instanceof Error ? error.message : error);
  });
  app.use('/api/me', (req, res, next) => {
    loadMe.then((handler) => handler(req, res, next), next);
  });

  // Accepting an invitation (P3): outside /api/projects because the caller is not a member yet.
  const loadInvitations = import('./routes/invitation.routes.js')
    .catch((error: NodeJS.ErrnoException): typeof import('./routes/invitation.routes.js') => {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' && error.code !== 'MODULE_NOT_FOUND') throw error;
      return require('./routes/invitation.routes');
    })
    .then((module) => module.invitationRouter);
  loadInvitations.catch((error: unknown) => {
    console.error('[Projects] The invitation routes could not be loaded:', error instanceof Error ? error.message : error);
  });
  app.use('/api/invitations', (req, res, next) => {
    loadInvitations.then((router) => router(req, res, next), next);
  });
}

// ── 404 handler ───────────────────────────────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ message: `Route ${req.originalUrl} not found` });
});

// ── Global error handler ───────────────────────────────────────────────────────────────────────
// In production: log the full error internally, return a generic message to
// the client — raw error.message can leak DB details, file paths, etc.
// In development: surface the message for easier debugging.
//
// express.json() (body-parser) already determines the correct status for
// request-body problems — 413 for an oversized body, 400 for malformed
// JSON — but throws a regular Error, so without an explicit check here
// those would fall through to a misleading generic 500.
app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (isPayloadTooLargeError(error)) {
      res.status(413).json({ message: 'Request body is too large' });
      return;
    }

    if (isMalformedJsonBodyError(error)) {
      res.status(400).json({ message: 'Request body is not valid JSON' });
      return;
    }

    const isDev = process.env.NODE_ENV !== 'production';
    console.error('[Server] Unhandled error:', error);
    const message =
      isDev && error instanceof Error ? error.message : 'Internal server error';
    res.status(500).json({ message });
  },
);

export default app;
