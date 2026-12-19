import { Schema, model, models } from 'mongoose';
import { PUSH_RELEASE_MARK_TTL_DAYS } from '../utils/pushSequence';

/**
 * The tombstone of a sign-out release (P8a ordering): "account U released endpoint E at client sequence S". One document per
 * (endpoint, account), enforced by the UNIQUE index, holding the HIGHEST sequence seen (`$max`).
 *
 * Why it exists: a release can reach the server BEFORE a subscribe request of the same account that was sent earlier but is still
 * on the wire. With no owner record yet there is nothing for the release to delete, so without this marker the late subscribe
 * would then make the signed-out account the owner. A subscribe by U with a sequence not above this marker is stale and ignored.
 *
 * It is written ONLY by the authenticated unsubscribe operation (utils/pushOwnership.ts), holds only the hash of the endpoint (the
 * raw URL is a capability), and expires by TTL: the race it covers lasts as long as a request can stay in flight.
 */
const pushEndpointReleaseSchema = new Schema({
  endpointHash: { type: String, required: true, minlength: 64, maxlength: 64 },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  seq: { type: Number, required: true },
  expireAt: { type: Date, required: true },
});

pushEndpointReleaseSchema.index({ endpointHash: 1, userId: 1 }, { unique: true });
pushEndpointReleaseSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const releaseMarkExpiry = (now: Date): Date => new Date(now.getTime() + PUSH_RELEASE_MARK_TTL_DAYS * 24 * 60 * 60 * 1000);

const compile = () => model('PushEndpointRelease', pushEndpointReleaseSchema);
const PushEndpointRelease = (models.PushEndpointRelease as ReturnType<typeof compile> | undefined) ?? compile();

export default PushEndpointRelease;
