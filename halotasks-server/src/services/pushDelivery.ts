import webpush from 'web-push';
import User from '../models/User.model';
import { PUSH_MESSAGE_TTL_SECONDS } from '../config/projectNotifications';
import { createPushAgent } from '../utils/pushNetworkGuard';
import { classifyPushError, classifyPushSuccess, type PushOutcome } from '../utils/pushOutcome';
import { ownedEndpoints, releaseIfOwner } from '../utils/pushOwnership';

/**
 * Server-initiated push to ONE user's own browsers (P8b, Q7). It is the sending loop of controllers/push.controller.ts `relay`,
 * copied rather than extracted (copy-then-unify): the same SSRF-guarded agent, the same per-delivery timeout, the same 404/410
 * pruning, but each endpoint is CLASSIFIED (utils/pushOutcome.ts) instead of counted. A drift test pins that the two senders keep
 * the same guard, timeout and prune statuses, and that neither logs an endpoint, a key or a payload.
 *
 * It sends only to endpoints whose ownership record (P8a, utils/pushOwnership.ts) names the recipient and that are in the
 * recipient's own array. It never creates or claims an ownership record. A failed ownership lookup throws: nothing is sent.
 */

export const PUSH_DELIVERY_TIMEOUT_MS = 10_000;
const pushAgent = createPushAgent();

type StoredSubscription = { endpoint: string; expirationTime?: number | null; keys: { p256dh: string; auth: string } };

export const vapidConfigured = (): boolean => Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

// Only the push service's HOST and a short code are ever reported; endpoints, keys and payloads are capability material.
const hostOf = (endpoint: string): string => {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'invalid-endpoint';
  }
};

/** The recipient's stored subscriptions that they currently own. Throws when a lookup fails. */
export async function ownedSubscriptions(userId: string): Promise<StoredSubscription[]> {
  const user = (await User.findById(userId).select('pushSubscriptions').lean()) as { pushSubscriptions?: StoredSubscription[] } | null;
  const stored = user?.pushSubscriptions ?? [];
  if (stored.length === 0) return [];
  const owned = await ownedEndpoints(
    userId,
    stored.map((subscription) => subscription.endpoint),
  );
  return stored.filter((subscription) => owned.has(subscription.endpoint));
}

/**
 * Sends `payload` to each of these subscriptions (already filtered to the owned ones) and reports one outcome per endpoint, in
 * order. Endpoints reported gone (404/410) are removed from the recipient's array and, only after that succeeded, their
 * ownership records are released (owner-checked). A failure to prune never changes the outcomes.
 */
export async function sendToSubscriptions(userId: string, subscriptions: StoredSubscription[], payload: string): Promise<PushOutcome[]> {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_CONTACT_EMAIL } = process.env;
  const vapidDetails = { subject: `mailto:${VAPID_CONTACT_EMAIL ?? 'admin@halotasks.app'}`, publicKey: VAPID_PUBLIC_KEY ?? '', privateKey: VAPID_PRIVATE_KEY ?? '' };

  const outcomes: PushOutcome[] = await Promise.all(
    subscriptions.map(async (subscription): Promise<PushOutcome> => {
      try {
        const response = await webpush.sendNotification(subscription as webpush.PushSubscription, payload, {
          TTL: PUSH_MESSAGE_TTL_SECONDS,
          timeout: PUSH_DELIVERY_TIMEOUT_MS,
          agent: pushAgent,
          vapidDetails,
        });
        return classifyPushSuccess(response);
      } catch (error: unknown) {
        const outcome = classifyPushError(error);
        const statusCode = (error as { statusCode?: number } | null)?.statusCode;
        console.warn(`[Push] Project delivery not accepted (host ${hostOf(subscription.endpoint)}, ${typeof statusCode === 'number' ? `status ${statusCode}` : 'no status'}, ${outcome})`);
        return outcome;
      }
    }),
  );

  const gone = subscriptions.filter((_, index) => outcomes[index] === 'gone').map((subscription) => subscription.endpoint);
  if (gone.length > 0) {
    let pruned = false;
    try {
      await User.findByIdAndUpdate(userId, { $pull: { pushSubscriptions: { endpoint: { $in: gone } } } });
      pruned = true;
    } catch {
      console.warn('[Push] Could not prune gone project-push subscriptions.');
    }
    if (pruned) {
      try {
        await releaseIfOwner(userId, gone);
      } catch {
        console.warn('[Push] Could not release ownership of pruned subscriptions.');
      }
    }
  }
  return outcomes;
}
