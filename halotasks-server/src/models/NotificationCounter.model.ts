import { Schema, model, models } from 'mongoose';
import { NOTIFICATION_COUNTER_RETENTION_DAYS } from '../config/projectNotifications';

/**
 * How many project pushes one recipient has been sent in one clock hour (P8b, Q3). One document per (userId, bucket) where
 * `bucket` is the start of the hour; the UNIQUE index lets exactly one concurrent caller create it. Reservations are single-
 * document atomic operations (services/projectNotifications.ts `reservePush`). Holds ids, a count and times only. TTL.
 */
const counterSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  bucket: { type: Date, required: true },
  count: { type: Number, required: true, min: 0 },
  expireAt: { type: Date, required: true },
});

counterSchema.index({ userId: 1, bucket: 1 }, { unique: true });
counterSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const counterExpiry = (bucket: Date): Date => new Date(bucket.getTime() + NOTIFICATION_COUNTER_RETENTION_DAYS * 24 * 60 * 60 * 1000);

// Route tests reload the app with vi.resetModules() while mongoose keeps its registry, so a second evaluation of this file must
// reuse the compiled model.
const compile = () => model('NotificationCounter', counterSchema);
const NotificationCounter = (models.NotificationCounter as ReturnType<typeof compile> | undefined) ?? compile();

export default NotificationCounter;
