import { createHash } from 'node:crypto';
import PushEndpointOwner from '../models/PushEndpointOwner.model';
import PushEndpointRelease, { releaseMarkExpiry } from '../models/PushEndpointRelease.model';

/**
 * The one rule for "may this account be sent a push at this endpoint" (P8a). Every path that sends or releases a subscription
 * goes through here: subscribe, unsubscribe, the 404/410 prune and the personal relay (and, later, project delivery).
 *
 *   - Ownership is CREATED only by the authenticated subscribe operation: `takeOwnership` (a request without a client sequence) or
 *     `takeOwnershipOrdered` (a request with one, see the end of this file); the two are the same rule, the second adds ordering. Whichever
 *     account's browser presents the subscription is the owner; the last writer wins and exactly one record exists.
 *   - Nothing else creates or claims a record. `ownedEndpoints` only reads.
 *   - Every function throws when the database does; callers must not send on an error (fail closed).
 */

export const endpointHash = (endpoint: string): string => createHash('sha256').update(endpoint, 'utf8').digest('hex');

const DUPLICATE_KEY = 11000;
const isDuplicateKey = (error: unknown): boolean => (error as { code?: number } | null)?.code === DUPLICATE_KEY;

/** Makes `userId` the one owner of `endpoint`: one atomic upsert. Two simultaneous callers can collide on the unique index; the loser repeats once. */
export async function takeOwnership(userId: string, endpoint: string): Promise<void> {
  const filter = { endpointHash: endpointHash(endpoint) };
  const attempt = () => PushEndpointOwner.updateOne(filter, { $set: { userId, updatedAt: new Date() } }, { upsert: true });

  try {
    await attempt();
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    await attempt();
  }
}

/** Deletes the records for these endpoints, but only those naming `userId`: a stale client can never release someone else's ownership. */
export async function releaseIfOwner(userId: string, endpoints: string[]): Promise<void> {
  if (endpoints.length === 0) return;
  await PushEndpointOwner.deleteMany({ endpointHash: { $in: endpoints.map(endpointHash) }, userId });
}

/** The subset of `endpoints` whose record names `userId`. A missing record means NOT owned. */
export async function ownedEndpoints(userId: string, endpoints: string[]): Promise<Set<string>> {
  if (endpoints.length === 0) return new Set();
  const byHash = new Map(endpoints.map((endpoint) => [endpointHash(endpoint), endpoint]));
  const rows = (await PushEndpointOwner.find({ endpointHash: { $in: [...byHash.keys()] }, userId })
    .select('endpointHash')
    .lean()) as { endpointHash: string }[];

  const owned = new Set<string>();
  for (const row of rows) {
    const endpoint = byHash.get(row.endpointHash);
    if (endpoint !== undefined) owned.add(endpoint);
  }
  return owned;
}

// -- Ordering (P8a): requests that carry a client sequence ---------------------------------------------------------------------
//
// A subscribe or unsubscribe stamped with a sequence is applied only if it is NEWER than what the server already applied for that
// endpoint, whatever order the requests arrive in. Two things carry the state:
//   - the owner record's `seq`: the sequence of the request that made the current owner (a stale subscribe cannot replace it);
//   - the release marker (PushEndpointRelease): "this account released this endpoint at sequence S", kept even when there was
//     nothing to delete, so a subscribe of that account that was sent BEFORE the release but arrives after it is ignored.
// Requests without a sequence use the functions above, unchanged.

export type OrderedTake = 'applied' | 'stale_owner' | 'stale_released';

const releaseSeq = async (userId: string, hash: string): Promise<number | null> => {
  const mark = (await PushEndpointRelease.findOne({ endpointHash: hash, userId }).select('seq').lean()) as { seq: number } | null;
  return mark ? mark.seq : null;
};

/** True when this account released the endpoint at or after `seq`: a subscribe with this sequence must not be applied. */
export async function releasedAtOrAfter(userId: string, endpoint: string, seq: number): Promise<boolean> {
  const marked = await releaseSeq(userId, endpointHash(endpoint));
  return marked !== null && marked >= seq;
}

/**
 * Ordered `takeOwnership`. One atomic upsert whose filter only matches a record that is older than `seq` (or has none), so a stale
 * request finds the unique index occupied and changes nothing. After it, the release marker is read again: a release that landed
 * between the caller's check and this write has already run its delete, so the record just written is removed here (compensation).
 * Whatever the interleaving, the end state is "released".
 */
export async function takeOwnershipOrdered(userId: string, endpoint: string, seq: number): Promise<OrderedTake> {
  const hash = endpointHash(endpoint);
  const attempt = () =>
    PushEndpointOwner.updateOne(
      { endpointHash: hash, $or: [{ seq: { $exists: false } }, { seq: { $lt: seq } }] },
      { $set: { userId, seq, updatedAt: new Date() } },
      { upsert: true },
    );

  try {
    await attempt();
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    try {
      await attempt(); // a simultaneous first writer may have been older: look again once
    } catch (second) {
      if (!isDuplicateKey(second)) throw second;
      return 'stale_owner'; // the record exists and is not older than this request
    }
  }

  const marked = await releaseSeq(userId, hash);
  if (marked !== null && marked >= seq) {
    await PushEndpointOwner.deleteMany({ endpointHash: hash, userId, seq });
    return 'stale_released';
  }
  return 'applied';
}

/**
 * Ordered release: first the marker (so a subscribe still on the wire is ignored when it lands), then the owner record, which is
 * deleted only if it names this account AND was set by an older request (a re-subscribe by this account after the release stays).
 * Returns whether this account still owns the endpoint through a NEWER request (the caller then keeps its stored copy).
 */
export async function releaseOrdered(userId: string, endpoint: string, seq: number): Promise<{ stillOwnedBySubscribeAfter: boolean }> {
  const hash = endpointHash(endpoint);
  const mark = () =>
    PushEndpointRelease.updateOne({ endpointHash: hash, userId }, { $max: { seq }, $set: { expireAt: releaseMarkExpiry(new Date()) } }, { upsert: true });
  try {
    await mark();
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    await mark();
  }

  await PushEndpointOwner.deleteMany({ endpointHash: hash, userId, $or: [{ seq: { $exists: false } }, { seq: { $lt: seq } }] });
  const newer = await PushEndpointOwner.exists({ endpointHash: hash, userId, seq: { $gt: seq } });
  return { stillOwnedBySubscribeAfter: Boolean(newer) };
}
