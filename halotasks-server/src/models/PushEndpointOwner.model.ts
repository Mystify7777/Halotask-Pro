import { Schema, model, models } from 'mongoose';

/**
 * Which account owns a push endpoint (P8a). An endpoint identifies a browser profile, not an account, and the same endpoint can
 * sit in two users' `pushSubscriptions` arrays (A signed out, B signed in on the same browser). This collection is the single
 * place that decides who a server-initiated push may go to: ONE document per endpoint, enforced by the UNIQUE index, so two
 * simultaneous claims cannot both win.
 *
 * It is written ONLY by the authenticated subscribe call (utils/pushOwnership.ts). Nothing else ever creates or claims a record:
 * a subscription with no record is "unowned" and nothing is sent to it until its browser subscribes again.
 *
 * The raw endpoint is a capability URL, so it is not copied here: only its sha-256. No TTL: a record that expired by itself
 * would silently stop delivery to a healthy subscription. A record is inert unless the endpoint is also in the owner's array,
 * so leftovers (a password change empties the array) are harmless.
 */
const pushEndpointOwnerSchema = new Schema({
  endpointHash: { type: String, required: true, minlength: 64, maxlength: 64 },
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  /** The client sequence of the request that set this owner (P8a ordering). Absent on records written before it or by a client that sends none. */
  seq: { type: Number },
  updatedAt: { type: Date, required: true },
});

pushEndpointOwnerSchema.index({ endpointHash: 1 }, { unique: true });

// Route tests reload the app with vi.resetModules() while mongoose keeps its registry.
const compile = () => model('PushEndpointOwner', pushEndpointOwnerSchema);
const PushEndpointOwner = (models.PushEndpointOwner as ReturnType<typeof compile> | undefined) ?? compile();

export default PushEndpointOwner;
