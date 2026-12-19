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

/**
 * Stores the subscription on the caller for a request WITHOUT a client sequence.
 * 'stored'  = written; 'no_user' = the caller's account no longer exists;
 * 'stale'   = the endpoint already has a SEQUENCED copy, which this request cannot be ordered against, so it changes nothing.
 */
export const storeForCaller = async (userId: string, subscription: ValidSubscription): Promise<OrderedStore> => {
  // Dedup and the per-user bound are enforced by single-document conditional updates (Mongo applies
  // each atomically), never by read-then-write or by a $pull followed by a $push:
  //   1. an UNSEQUENCED copy of the endpoint is stored -> refresh its keys/expiry in place (the condition is part of the update,
  //                                  so a sequenced copy, which may appear at any moment, is never overwritten or stripped of its seq);
  //   2. endpoint absent          -> append, keeping only the newest PUSH_SUBSCRIPTIONS_MAX_PER_USER
  //                                  ($slice drops the oldest, so the array can never exceed the bound);
  //   3. step 2 matched nothing   -> another request stored this endpoint in between; refresh it (again only if unsequenced).
  const refresh = () =>
    User.updateOne(
      { _id: userId, pushSubscriptions: { $elemMatch: { endpoint: subscription.endpoint, seq: { $exists: false } } } },
      { $set: { 'pushSubscriptions.$': subscription } },
    );

  if ((await refresh()).matchedCount > 0) return 'stored';

  const appended = await User.updateOne(
    { _id: userId, 'pushSubscriptions.endpoint': { $ne: subscription.endpoint } },
    { $push: { pushSubscriptions: { $each: [subscription], $slice: -PUSH_SUBSCRIPTIONS_MAX_PER_USER } } },
  );
  if (appended.matchedCount > 0 || (await refresh()).matchedCount > 0) return 'stored';

  // Nothing matched: either the account is gone (the token belongs to an account that no longer exists) or the endpoint has a
  // sequenced copy. Only the first is an authorization problem.
  return (await User.exists({ _id: userId })) ? 'stale' : 'no_user';
};
