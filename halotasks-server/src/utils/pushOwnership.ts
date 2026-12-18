import { createHash } from 'node:crypto';
import PushEndpointOwner from '../models/PushEndpointOwner.model';

/**
 * The one rule for "may this account be sent a push at this endpoint" (P8a). Every path that sends or releases a subscription
 * goes through here: subscribe, unsubscribe, the 404/410 prune and the personal relay (and, later, project delivery).
 *
 *   - Ownership is CREATED in exactly one place, `takeOwnership`, called by the authenticated subscribe operation. Whichever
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
