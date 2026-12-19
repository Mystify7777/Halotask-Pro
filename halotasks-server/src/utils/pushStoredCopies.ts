import User from '../models/User.model';
import { PUSH_SUBSCRIPTIONS_MAX_PER_USER, type ValidSubscription } from './pushValidators';

// The stored copy of a subscription (User.pushSubscriptions) for requests that carry a client sequence (P8a ordering). Each copy keeps
// the `seq` of the request that stored it, and every write here is ONE conditional single-document update, so an older request can
// never replace or remove a newer copy, whatever the interleaving.

export type OrderedStore = 'stored' | 'stale' | 'no_user';

/**
 * Stores the subscription for an ORDERED request: the same three single-document steps as `storeForCaller` (controllers/push.controller.ts), each additionally
 * conditional on the stored copy being older than this request (or having no sequence), so an older request never replaces a newer
 * copy. 'stale' = a copy at least as new is already stored; 'no_user' = the account no longer exists.
 */
export const storeForCallerOrdered = async (userId: string, subscription: ValidSubscription, seq: number): Promise<OrderedStore> => {
  const copy = { ...subscription, seq };
  const older = { $or: [{ seq: { $exists: false } }, { seq: { $lt: seq } }] };
  const refresh = () =>
    User.updateOne(
      { _id: userId, pushSubscriptions: { $elemMatch: { endpoint: subscription.endpoint, ...older } } },
      { $set: { 'pushSubscriptions.$': copy } },
    );

  if ((await refresh()).matchedCount > 0) return 'stored';

  const appended = await User.updateOne(
    { _id: userId, 'pushSubscriptions.endpoint': { $ne: subscription.endpoint } },
    { $push: { pushSubscriptions: { $each: [copy], $slice: -PUSH_SUBSCRIPTIONS_MAX_PER_USER } } },
  );
  if (appended.matchedCount > 0 || (await refresh()).matchedCount > 0) return 'stored';

  return (await User.exists({ _id: userId })) ? 'stale' : 'no_user';
};

/** Removes this account's stored copy of the endpoint, but only a copy older than `seq` or without one (never a newer one). */
export const removeOlderCopy = async (userId: string, endpoint: string, seq: number): Promise<void> => {
  await User.updateOne({ _id: userId }, { $pull: { pushSubscriptions: { endpoint, seq: { $lt: seq } } } });
  await User.updateOne({ _id: userId }, { $pull: { pushSubscriptions: { endpoint, seq: { $exists: false } } } });
};
