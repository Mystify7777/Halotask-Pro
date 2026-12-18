import type { Response } from 'express';
import type { AuthenticatedRequest } from '../middleware/auth.middleware';
import User from '../models/User.model';
import { NOTIFICATION_PREFS_QUERY_MESSAGE, parseNotificationPrefs } from '../utils/projectNotificationValidators';

// GET and PUT /api/me/notifications (P8b, Q9). requireAuth has run; the account is the token's user and nobody else (no id is read from
// the request). The only preference is `push`: absent reads as false (default OFF, an explicit opt-in). Never cached. Enabling it does not
// prompt for browser permission and does not subscribe anything: that stays with the personal reminder code.

type PrefsRow = { projectNotifications?: { push?: boolean } } | null;

export const getNotificationPrefs = async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'no-store');
  if (Object.keys(req.query).length > 0) return res.status(400).json({ message: NOTIFICATION_PREFS_QUERY_MESSAGE });
  const user = (await User.findById(req.user.id).select('projectNotifications').lean()) as PrefsRow;
  if (!user) return res.status(401).json({ message: 'Unauthorized' });
  return res.status(200).json({ push: user.projectNotifications?.push === true });
};

export const putNotificationPrefs = async (req: AuthenticatedRequest, res: Response) => {
  res.set('Cache-Control', 'no-store');
  if (Object.keys(req.query).length > 0) return res.status(400).json({ message: NOTIFICATION_PREFS_QUERY_MESSAGE });
  const parsed = parseNotificationPrefs(req.body);
  if (!parsed.ok) return res.status(400).json({ message: parsed.message });
  const result = await User.updateOne({ _id: req.user.id }, { $set: { 'projectNotifications.push': parsed.value.push } });
  if (result.matchedCount === 0) return res.status(401).json({ message: 'Unauthorized' });
  return res.status(200).json({ push: parsed.value.push });
};
