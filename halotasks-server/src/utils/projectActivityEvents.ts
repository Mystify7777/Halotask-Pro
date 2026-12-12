import mongoose from 'mongoose';
import { ACTIVITY_DATA_MAX_BYTES, ACTIVITY_OUTBOX_CAPACITY } from '../config/projectLimits';
import { ACTIVITY_TYPES, type ActivityType } from './projectActivityTypes';

// The pure part of the activity outbox (P6, D10): the shape of an event, building one, and the capacity condition. No database.

/** What a write tells the outbox: who did what. Ids are strings; the write module turns them into the stored event. */
export type ActivityInput = {
  type: ActivityType;
  actorId: string;
  taskId?: string;
  targetUserId?: string;
  /** Small validated facts only (a title snapshot, changed field names, a status). */
  data?: Record<string, unknown>;
};

export type OutboxEvent = {
  eventId: string;
  type: ActivityType;
  at: Date;
  actorId: mongoose.Types.ObjectId;
  taskId?: mongoose.Types.ObjectId;
  targetUserId?: mongoose.Types.ObjectId;
  data?: Record<string, unknown>;
};

/** Thrown by a write when the document's outbox is full and could not be drained: nothing was written (G5). */
export class ActivityBacklogError extends Error {
  /** The project whose own outbox is full, when the full outbox is the Project document's (membership and project events). */
  constructor(readonly projectId?: string) {
    super('The activity outbox is full');
  }
}
export const ACTIVITY_BACKLOG = 'ACTIVITY_BACKLOG';
export const ACTIVITY_BACKLOG_MESSAGE = 'The change could not be recorded right now; nothing was changed. Try again in a moment.';

const isId = (value: string) => /^[a-f0-9]{24}$/i.test(value);

/** A stored event: a fresh unique id and the server's clock, once. Refuses an unknown type, a bad id or oversized data. */
export const buildEvent = (input: ActivityInput, at: Date = new Date()): OutboxEvent => {
  if (!(ACTIVITY_TYPES as readonly string[]).includes(input.type)) throw new Error(`Unknown activity type ${String(input.type)}`);
  for (const id of [input.actorId, input.taskId, input.targetUserId]) if (id !== undefined && !isId(id)) throw new Error('Activity ids must be object ids');
  if (input.data !== undefined && Buffer.byteLength(JSON.stringify(input.data)) > ACTIVITY_DATA_MAX_BYTES) throw new Error('Activity data is too large');
  return {
    eventId: new mongoose.Types.ObjectId().toHexString(),
    type: input.type,
    at,
    actorId: new mongoose.Types.ObjectId(input.actorId),
    ...(input.taskId ? { taskId: new mongoose.Types.ObjectId(input.taskId) } : {}),
    ...(input.targetUserId ? { targetUserId: new mongoose.Types.ObjectId(input.targetUserId) } : {}),
    ...(input.data ? { data: input.data } : {}),
  };
};

/** The one condition that makes "room for one more event" part of a write's own filter: a full outbox matches nothing. */
export const ROOM_FILTER = { [`outbox.${ACTIVITY_OUTBOX_CAPACITY - 1}`]: { $exists: false } } as const;

export const isDuplicateKey = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 11000;
