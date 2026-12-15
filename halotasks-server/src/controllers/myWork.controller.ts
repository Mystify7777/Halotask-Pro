import type { Response } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth.middleware';
import { listMyWork } from '../services/myWork';
import { MY_WORK_QUERY_MESSAGE } from '../utils/myWork';

// GET /api/me/work (P7a). requireAuth has run; the viewer is the token's user and nobody else (no id is read from the request).
export const getMyWork = async (req: AuthenticatedRequest, res: Response) => {
  if (Object.keys(req.query).length > 0) return res.status(400).json({ message: MY_WORK_QUERY_MESSAGE });
  const result = await listMyWork(req.user.id);
  return res.status(result.status).json(result.body);
};
