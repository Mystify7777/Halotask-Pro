import { Schema } from 'mongoose';
import { ACTIVITY_TYPES } from '../utils/projectActivityTypes';

/**
 * One pending activity event inside a host document's `outbox` (P6, D10 = C). Appended in the same write as the change it describes,
 * removed by the projector once its ProjectActivity entry exists. Never returned by any route (the field is `select: false`).
 */
export const outboxEventSchema = new Schema(
  {
    eventId: { type: String, required: true },
    type: { type: String, enum: ACTIVITY_TYPES, required: true },
    at: { type: Date, required: true },
    actorId: { type: Schema.Types.ObjectId, required: true },
    taskId: { type: Schema.Types.ObjectId },
    targetUserId: { type: Schema.Types.ObjectId },
    data: { type: Schema.Types.Mixed },
  },
  { _id: false, minimize: false },
);

/** The host field definition, shared by every model that carries an outbox. */
export const outboxField = { type: [outboxEventSchema], select: false, default: undefined } as const;
