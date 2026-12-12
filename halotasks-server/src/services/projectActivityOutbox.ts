import { Types } from 'mongoose';
import ProjectActivity from '../models/ProjectActivity.model';
import User from '../models/User.model';
import { isDuplicateKey } from '../utils/projectActivityEvents';
import { pullOutbox, readOutbox, type OutboxHost } from './projectTaskWrites';

// The activity outbox and its projector (P6, D10 = C). A state change appends one event to the outbox of the document it
// changes, in the SAME single-document write (G1, built in services/projectTaskWrites.ts). This module:
//   - (the event itself, its id and its size check are built in utils/projectActivityEvents.ts);
//   - projects outbox events into ProjectActivity, idempotently: the unique `eventId` index turns a second projection of one
//     event into "already done" (G2), so any number of concurrent or repeated drains yield one entry per event;
//   - removes an event from the outbox only AFTER its entry exists, so a failure anywhere leaves it to be drained later (G3).
// A drain never throws into a request and never touches `rev`, `updatedAt` or anything a client can see. The background sweeper (services/projectActivitySweeper.ts, P6c) is the
// trigger when no further write ever comes; the feed route is P6d. Nothing here authorizes anyone.

/**
 * The seams a test may replace (`vi.spyOn(activityStore, 'insert')`) to make the projection fail between a write and its drain.
 * Production code always goes through this object.
 */
export const activityStore = {
  insert: (row: Record<string, unknown>) => ProjectActivity.create(row),
  names: async (ids: string[]): Promise<Map<string, string>> => {
    if (ids.length === 0) return new Map();
    const users = (await User.find({ _id: { $in: ids } }).select('name').lean()) as unknown as Array<{ _id: unknown; name?: string }>;
    return new Map(users.map((user) => [String(user._id), user.name ?? '']));
  },
  /** Projects whose feed holds more than `max` entries (an index-only group), at most `limit` of them. For the sweeper (P6c). */
  overLimit: async (max: number, limit: number): Promise<string[]> => {
    const rows = (await ProjectActivity.aggregate([{ $group: { _id: '$projectId', n: { $sum: 1 } } }, { $match: { n: { $gt: max } } }, { $limit: limit }])) as Array<{ _id: unknown }>;
    return rows.map((row) => String(row._id));
  },
  /** Deletes a project's entries beyond its `max` newest (by the feed order (at, eventId)). Returns how many. The one delete path (D13). */
  trim: async (projectId: string, max: number): Promise<number> => {
    const edge = (await ProjectActivity.find({ projectId }).sort({ at: -1, eventId: -1 }).skip(max).limit(1).select('at eventId').lean()) as unknown as Array<{ at: Date; eventId: string }>;
    if (edge.length === 0) return 0;
    const { at, eventId } = edge[0];
    const result = await ProjectActivity.collection.deleteMany({
      projectId: new Types.ObjectId(projectId),
      $or: [{ at: { $lt: at } }, { at, eventId: { $lte: eventId } }],
    });
    return result.deletedCount;
  },
};

/**
 * Projects the outbox of one host document, oldest event first, then removes the projected events from it. Idempotent and safe to
 * run concurrently with itself: a duplicate `eventId` means another drain already wrote that entry. Stops at the first failure and
 * still removes what it did project. Returns how many events were removed from the outbox.
 */
export const drainHost = async (host: OutboxHost): Promise<number> => {
  const found = await readOutbox(host);
  if (!found || found.events.length === 0) return 0;

  const wanted = new Set<string>();
  for (const event of found.events) {
    wanted.add(String(event.actorId));
    if (event.targetUserId) wanted.add(String(event.targetUserId));
  }
  const names = await activityStore.names([...wanted]);

  const done: string[] = [];
  let failure: unknown = null;
  for (const event of found.events) {
    try {
      await activityStore.insert({
        eventId: event.eventId,
        projectId: found.projectId,
        type: event.type,
        at: event.at,
        actorId: event.actorId,
        actorName: names.get(String(event.actorId)) ?? '',
        ...(event.taskId ? { taskId: event.taskId } : {}),
        ...(event.targetUserId ? { targetUserId: event.targetUserId, targetName: names.get(String(event.targetUserId)) ?? '' } : {}),
        ...(event.data ? { data: event.data } : {}),
      });
    } catch (error) {
      // Already projected by another drain: the entry exists, so the event may leave the outbox.
      if (!isDuplicateKey(error)) {
        failure = error;
        break;
      }
    }
    done.push(event.eventId);
  }

  if (done.length > 0) await pullOutbox(host, found.id, done);
  if (failure) throw failure;
  return done.length;
};

/** The inline trigger: after a commit, never throws and never changes the answer. A failure leaves the event for the next trigger. */
export const drainQuietly = async (host: OutboxHost): Promise<void> => {
  try {
    await drainHost(host);
  } catch (error) {
    console.error('[ProjectActivity] Drain failed; the event stays in the outbox:', error instanceof Error ? error.message : error);
  }
};
