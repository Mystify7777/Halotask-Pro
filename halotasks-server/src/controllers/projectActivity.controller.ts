import type { Response } from 'express';
import type { ProjectRequest } from '../middleware/projectAccess.middleware';
import { listActivity } from '../services/projectActivityFeed';
import { parseActivityQuery } from '../utils/projectActivityFeed';

// GET /api/projects/:projectId/activity (P6d). Membership and `activity.read` have already run (routes/project.routes.ts).
export const getProjectActivity = async (req: ProjectRequest, res: Response) => {
  const parsed = parseActivityQuery(req.query as Record<string, unknown>);
  if (!parsed.ok) return res.status(400).json({ message: parsed.message });
  const result = await listActivity(String(req.projectAccess.project._id), parsed.value);
  return res.status(result.status).json(result.body);
};
