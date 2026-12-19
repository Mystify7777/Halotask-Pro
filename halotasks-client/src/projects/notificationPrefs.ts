import { apiClient, type BoundSession, type SessionRequestConfig } from '../services/api';
import { isObject, keysOf } from './projectResponses';
import { ME_NOTIFICATIONS_URL } from './projectUrls';

/**
 * The project notification preference (P8c): GET and PUT /api/me/notifications, exactly `{ push: boolean }` in both directions.
 * halotasks-server/tests/contracts/notificationPrefs.json is the canonical copy; notificationPrefs.contract.test.ts proves these
 * constants equal it. An answer that is not exactly that shape is NOT believed (the caller shows a failure, never a guessed value).
 * Online only, never cached, never queued. Every request is bound to the session that asked, so nothing is sent if the account
 * changed first. There is no email control: email is P8d.
 */
export const NOTIFICATION_PREFS_KEYS = ['push'] as const;

export type NotificationPrefs = { push: boolean };

export const asNotificationPrefs = (data: unknown): NotificationPrefs | null =>
  isObject(data) && keysOf(data) === NOTIFICATION_PREFS_KEYS.join(',') && typeof data.push === 'boolean' ? { push: data.push } : null;

const bound = (session: BoundSession): SessionRequestConfig => ({ session });

export const notificationPrefsService = {
  read: async (session: BoundSession): Promise<NotificationPrefs | null> => {
    const response = await apiClient.get<unknown>(ME_NOTIFICATIONS_URL, bound(session));
    return asNotificationPrefs(response.data);
  },
  write: async (session: BoundSession, push: boolean): Promise<NotificationPrefs | null> => {
    const response = await apiClient.put<unknown>(ME_NOTIFICATIONS_URL, { push }, bound(session));
    return asNotificationPrefs(response.data);
  },
};
