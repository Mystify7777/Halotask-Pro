import { Response } from 'express';
import webpush from 'web-push';
import { createPushAgent } from '../utils/pushNetworkGuard';
import User from '../models/User.model';
import { AuthenticatedRequest } from '../middleware/auth.middleware';
import {
  PUSH_SUBSCRIPTIONS_MAX_PER_USER,
  parsePushSubscription,
  parseRelay,
  parseUnsubscribe,
  type ValidSubscription,
} from '../utils/pushValidators';
import {
  orderedStateExists,
  ownedEndpoints,
  releaseIfOwner,
  releaseIfOwnerUnsequenced,
  releaseOrdered,
  releasedAtOrAfter,
  takeOwnership,
  takeOwnershipOrdered,
} from '../utils/pushOwnership';
import { parsePushSequence } from '../utils/pushSequence';
import { removeOlderCopy, storeForCallerOrdered } from '../utils/pushStoredCopies';

const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_CONTACT_EMAIL } = process.env;

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(
    `mailto:${VAPID_CONTACT_EMAIL ?? 'admin@halotasks.app'}`,
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY,
  );
} else {
  console.warn(
    '[Push] VAPID keys not configured. Run scripts/generate-vapid.js and set VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY in .env',
  );
}

interface StoredSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
}

/** Per-delivery cap so one slow or hostile push endpoint cannot hold a relay request open indefinitely. */
const PUSH_DELIVERY_TIMEOUT_MS = 10_000;
// Shared agent whose DNS lookup refuses non-public addresses (SSRF boundary; see utils/pushNetworkGuard.ts).
const pushAgent = createPushAgent();

// Subscription material (endpoints are capability URLs, p256dh/auth are key material) is never logged.
// When a delivery has to be reported, only the push service's HOST and a status code are.
const hostOf = (endpoint: string): string => {
  try {
    return new URL(endpoint).hostname;
  } catch {
    return 'invalid-endpoint';
  }
};

/** Stores the subscription on the caller. False when the caller's account no longer exists. */
const storeForCaller = async (userId: string, subscription: ValidSubscription): Promise<boolean> => {
  // Dedup and the per-user bound are enforced by single-document conditional updates (Mongo applies
  // each atomically), never by read-then-write or by a $pull followed by a $push:
  //   1. endpoint already stored  -> refresh its keys/expiry in place;
  //   2. endpoint absent          -> append, keeping only the newest PUSH_SUBSCRIPTIONS_MAX_PER_USER
  //                                  ($slice drops the oldest, so the array can never exceed the bound);
  //   3. step 2 matched nothing   -> another request stored this endpoint in between; refresh it.
  const refresh = () =>
    User.updateOne(
      { _id: userId, 'pushSubscriptions.endpoint': subscription.endpoint },
      { $set: { 'pushSubscriptions.$': subscription } },
    );

  if ((await refresh()).matchedCount > 0) return true;

  const appended = await User.updateOne(
    { _id: userId, 'pushSubscriptions.endpoint': { $ne: subscription.endpoint } },
    { $push: { pushSubscriptions: { $each: [subscription], $slice: -PUSH_SUBSCRIPTIONS_MAX_PER_USER } } },
  );

  // When neither branch found the user, the token belongs to an account that no longer exists.
  return appended.matchedCount > 0 || (await refresh()).matchedCount > 0;
};

export const subscribe = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.user.id;

  const parsed = parsePushSubscription(req.body);
  if (!parsed.ok) {
    res.status(400).json({ message: parsed.message });
    return;
  }
  const subscription = parsed.value;

  const sequence = parsePushSequence(req.body);
  if (!sequence.ok) {
    res.status(400).json({ message: sequence.message });
    return;
  }
  const seq = sequence.value;

  // Ordered request (P8a): one that this account's sign-out already released, or that an equal or newer request superseded, is
  // answered as success but changes nothing: the client must not treat an out-of-date request as an error.
  if (seq !== null && (await releasedAtOrAfter(userId, subscription.endpoint, seq))) {
    res.json({ ok: true, applied: false });
    return;
  }

  if (seq !== null) {
    const stored = await storeForCallerOrdered(userId, subscription, seq);
    if (stored === 'no_user') {
      res.status(401).json({ message: 'Unauthorized' });
      return;
    }
    if (stored === 'stale') {
      res.json({ ok: true, applied: false }); // a copy at least as new is already stored
      return;
    }
    const taken = await takeOwnershipOrdered(userId, subscription.endpoint, seq);
    if (taken === 'stale_released') {
      // released between the check above and the write: the record was removed again; remove ONLY this request's own stored copy
      await User.updateOne({ _id: userId }, { $pull: { pushSubscriptions: { endpoint: subscription.endpoint, seq } } });
    }
    res.json({ ok: true, applied: taken === 'applied' });
    return;
  }

  // A request WITHOUT a sequence (an already-open tab on a bundle that predates ordering) cannot be ordered, so it must not change
  // anything where ordered state exists: not replace a sequenced owner, not bypass this account's release tombstone.
  if (await orderedStateExists(userId, subscription.endpoint)) {
    res.json({ ok: true, applied: false });
    return;
  }

  if (!(await storeForCaller(userId, subscription))) {
    res.status(401).json({ message: 'Unauthorized' });
    return;
  }

  // The browser presenting this subscription now belongs to the caller (P8a): the only place ownership is created. The copy
  // another account may still hold in its own array is left alone (removing it races with a simultaneous subscribe by that
  // account and could delete the winner's entry); it is inert, because delivery requires the ownership record.
  const owned = await takeOwnership(userId, subscription.endpoint);

  // false: a sequenced request set the record meanwhile (the atomic guard in takeOwnership); this one is ignored
  res.json(owned ? { ok: true } : { ok: true, applied: false });
};

export const unsubscribe = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.user.id;

  const parsed = parseUnsubscribe(req.body);
  if (!parsed.ok) {
    res.status(400).json({ message: parsed.message });
    return;
  }

  const sequence = parsePushSequence(req.body);
  if (!sequence.ok) {
    res.status(400).json({ message: sequence.message });
    return;
  }

  if (sequence.value !== null) {
    // Ordered release (P8a): the marker and the owner record first, so that a subscribe of this account that was sent earlier and is
    // still on the wire is ignored when it lands. The stored copy is removed with a condition INSIDE the single update (only a copy
    // older than this release), so a newer subscribe landing at any moment is never undone.
    await releaseOrdered(userId, parsed.value.endpoint, sequence.value);
    await removeOlderCopy(userId, parsed.value.endpoint, sequence.value);
    res.json({ ok: true });
    return;
  }

  // WITHOUT a sequence it cannot be ordered, so it removes only what no sequence set: a sequenced copy and a sequenced owner record
  // stay (a stale bundle must not undo newer state). The endpoint is a validated string, so it cannot carry a query operator.
  await User.findByIdAndUpdate(userId, { $pull: { pushSubscriptions: { endpoint: parsed.value.endpoint, seq: { $exists: false } } } });
  // Only an owner releases ownership: a stale client of the previous account cannot remove the new owner's record.
  await releaseIfOwnerUnsequenced(userId, parsed.value.endpoint);

  res.json({ ok: true });
};

/**
 * Relay a notification to every device the caller registered.
 *   200 { sent, failed, pruned }
 *     sent    deliveries the push service accepted
 *     failed  deliveries that failed for any reason other than "gone" (kept; may recover)
 *     pruned  subscriptions the push service reported gone (404/410) and that were removed
 * Deliveries are independent: one failing endpoint never prevents the others, and a failure to prune
 * never turns a completed relay into an error.
 */
export const relay = async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  const userId = req.user.id;

  const parsed = parseRelay(req.body);
  if (!parsed.ok) {
    res.status(400).json({ message: parsed.message });
    return;
  }

  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) {
    res.json({ sent: 0, reason: 'vapid_not_configured' });
    return;
  }

  const user = await User.findById(userId).select('pushSubscriptions').lean();
  const stored = (user?.pushSubscriptions ?? []) as StoredSubscription[];

  // Only endpoints whose ownership record names the caller are sent to (P8a). A subscription without a record (stored before
  // ownership existed) or owned by another account is skipped, never claimed here. A failed lookup throws: nothing is sent.
  const owned = await ownedEndpoints(
    userId,
    stored.map((subscription) => subscription.endpoint),
  );
  const subscriptions = stored.filter((subscription) => owned.has(subscription.endpoint));

  if (subscriptions.length === 0) {
    res.json({ sent: 0 });
    return;
  }

  const staleEndpoints: string[] = [];
  let sent = 0;
  let failed = 0;

  await Promise.allSettled(
    subscriptions.map(async (subscription) => {
      try {
        await webpush.sendNotification(subscription as webpush.PushSubscription, parsed.value.payload, {
          TTL: 3600,
          timeout: PUSH_DELIVERY_TIMEOUT_MS,
          agent: pushAgent,
        });
        sent += 1;
      } catch (error: unknown) {
        const statusCode = (error as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          staleEndpoints.push(subscription.endpoint);
        } else {
          failed += 1;
          console.warn(
            `[Push] Delivery failed (host ${hostOf(subscription.endpoint)}, ${
              typeof statusCode === 'number' ? `status ${statusCode}` : 'no status'
            })`,
          );
        }
      }
    }),
  );

  let pruned = 0;
  if (staleEndpoints.length > 0) {
    try {
      await User.findByIdAndUpdate(userId, {
        $pull: { pushSubscriptions: { endpoint: { $in: staleEndpoints } } },
      });
      pruned = staleEndpoints.length;
    } catch {
      console.warn('[Push] Could not prune stale subscriptions; they will be retried on the next relay.');
    }
    // Released only once the subscriptions are really gone: after a failed prune the endpoints must stay owned, or the next
    // relay would skip them and never retry the prune.
    if (pruned > 0) {
      try {
        await releaseIfOwner(userId, staleEndpoints);
      } catch {
        // The records are inert once the endpoints are out of the array; a later subscribe overwrites them.
        console.warn('[Push] Could not release ownership of pruned subscriptions.');
      }
    }
  }

  res.json({ sent, failed, pruned });
};
