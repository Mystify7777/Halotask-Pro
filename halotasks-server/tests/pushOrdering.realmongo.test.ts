import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMongoMemoryServer } from './helpers/mongoMemory';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// P8a ordering against a REAL MongoDB (MongoMemoryServer): what only the database can prove. The unique indexes exist; an upsert whose
// filter does not match an existing newer record is rejected by the unique index (the stale-request path); and, for EVERY order in
// which a subscribe(10), a release(11) and a later subscribe by another account (12) can arrive, even all at once, the end state is
// the one the sequence dictates. tests/pushOrdering.routes.test.ts covers the routing and the response shapes against in-memory
// doubles. Needs a MongoDB binary (like the other *.realmongo tests); it is not skipped without one.

import PushEndpointOwner from '../src/models/PushEndpointOwner.model';
import PushEndpointRelease from '../src/models/PushEndpointRelease.model';
import User from '../src/models/User.model';
import { endpointHash, orderedStateExists, releaseIfOwnerUnsequenced, releaseOrdered, releasedAtOrAfter, takeOwnership, takeOwnershipOrdered } from '../src/utils/pushOwnership';
import { removeOlderCopy, storeForCaller, storeForCallerOrdered } from '../src/utils/pushStoredCopies';

let mongoServer: MongoMemoryServer;
const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/ordering-1';
const A = new mongoose.Types.ObjectId().toString();
const B = new mongoose.Types.ObjectId().toString();

const owner = async () => (await PushEndpointOwner.findOne({ endpointHash: endpointHash(ENDPOINT) }).lean()) as { userId: mongoose.Types.ObjectId; seq?: number } | null;
// The controller's subscribe: the pre-check, then the ordered write (which re-checks the marker itself).
const subscribe = async (user: string, seq: number) => ((await releasedAtOrAfter(user, ENDPOINT, seq)) ? 'stale_released' : takeOwnershipOrdered(user, ENDPOINT, seq));
const releaseOp = (user: string, seq: number) => releaseOrdered(user, ENDPOINT, seq);

const permutations = <T,>(items: T[]): T[][] => (items.length <= 1 ? [items] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest])));

beforeAll(async () => {
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([PushEndpointOwner.init(), PushEndpointRelease.init()]);
});
beforeEach(async () => {
  await Promise.all([PushEndpointOwner.deleteMany({}), PushEndpointRelease.deleteMany({}), User.deleteMany({})]);
});
afterAll(async () => {
  try {
    await mongoose.disconnect();
  } finally {
    await mongoServer?.stop();
  }
});

describe('the indexes', () => {
  it('one owner per endpoint hash; one marker per (endpoint hash, account) that expires by TTL', async () => {
    const owners = await PushEndpointOwner.collection.indexes();
    expect(owners.find((i) => JSON.stringify(i.key) === JSON.stringify({ endpointHash: 1 }))?.unique).toBe(true);
    const marks = await PushEndpointRelease.collection.indexes();
    expect(marks.find((i) => JSON.stringify(i.key) === JSON.stringify({ endpointHash: 1, userId: 1 }))?.unique).toBe(true);
    expect(marks.find((i) => JSON.stringify(i.key) === JSON.stringify({ expireAt: 1 }))?.expireAfterSeconds).toBe(0);
  });
});

describe('every arrival order of subscribe(A,10), release(A,11), subscribe(B,12) ends the same way: B owns, A is released', () => {
  it.each(permutations(['subA', 'releaseA', 'subB']).map((order) => [order]))('sequential order %j', async (order) => {
    for (const step of order) {
      if (step === 'subA') await subscribe(A, 10);
      if (step === 'releaseA') await releaseOp(A, 11);
      if (step === 'subB') await subscribe(B, 12);
    }
    expect(String((await owner())?.userId)).toBe(B);
    expect((await owner())?.seq).toBe(12);
  });

  it('the same three, all at once, repeated so a lost race would show', async () => {
    for (let round = 0; round < 30; round += 1) {
      await Promise.all([PushEndpointOwner.deleteMany({}), PushEndpointRelease.deleteMany({})]);
      await Promise.all([subscribe(A, 10), releaseOp(A, 11), subscribe(B, 12)]);
      expect(String((await owner())?.userId)).toBe(B);
    }
  });

  it('without B: subscribe(A,10) and release(A,11), in either order or at once, never leave A as the owner', async () => {
    for (let round = 0; round < 30; round += 1) {
      await Promise.all([PushEndpointOwner.deleteMany({}), PushEndpointRelease.deleteMany({})]);
      if (round % 3 === 0) {
        await subscribe(A, 10);
        await releaseOp(A, 11);
      } else if (round % 3 === 1) {
        await releaseOp(A, 11);
        await subscribe(A, 10);
      } else {
        await Promise.all([subscribe(A, 10), releaseOp(A, 11)]);
      }
      expect(await owner()).toBeNull();
    }
  });
});

describe('the stale paths', () => {
  it('a subscribe not newer than the current owner changes nothing and reports stale_owner', async () => {
    await subscribe(B, 12);
    expect(await subscribe(A, 12)).toBe('stale_owner');
    expect(await subscribe(A, 10)).toBe('stale_owner');
    expect(String((await owner())?.userId)).toBe(B);
  });

  it('a re-subscribe by the same account after its release survives a replay of the old release', async () => {
    await releaseOp(A, 11);
    expect(await subscribe(A, 20)).toBe('applied');
    await releaseOp(A, 11);
    expect(String((await owner())?.userId)).toBe(A);
    expect((await PushEndpointRelease.findOne({}).lean())?.seq).toBe(11);
  });

  it('two simultaneous FIRST subscribes of different accounts: the higher sequence wins, whatever the interleaving', async () => {
    for (let round = 0; round < 30; round += 1) {
      await PushEndpointOwner.deleteMany({});
      await Promise.all([subscribe(A, 10), subscribe(B, 12)]);
      expect(String((await owner())?.userId)).toBe(B);
    }
  });

  it('a record written before sequences existed (no seq) is replaced by a sequenced subscribe', async () => {
    await PushEndpointOwner.collection.insertOne({ endpointHash: endpointHash(ENDPOINT), userId: new mongoose.Types.ObjectId(A), updatedAt: new Date() });
    expect(await subscribe(B, 5)).toBe('applied');
    expect(String((await owner())?.userId)).toBe(B);
  });

  it('the marker keeps the highest sequence ($max), never a lower one', async () => {
    await releaseOp(A, 20);
    await releaseOp(A, 11);
    expect((await PushEndpointRelease.findOne({}).lean())?.seq).toBe(20);
  });
});

// -- the stored copy (User.pushSubscriptions): real $elemMatch / $or / $pull-with-conditions semantics --------------------------------

const b64 = (bytes: number, first?: number) => {
  const buf = Buffer.alloc(bytes, 7);
  if (first !== undefined) buf[0] = first;
  return buf.toString('base64url');
};
const copyOf = (auth = 16) => ({ endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: b64(65, 4), auth: b64(auth) } });
const makeUser = async (): Promise<string> => {
  const { insertedId } = await User.collection.insertOne({ name: 'U', email: `u-${new mongoose.Types.ObjectId()}@mail.com`, passwordHash: 'x', tokenVersion: 0, pushSubscriptions: [] });
  return String(insertedId);
};
const copies = async (user: string) => ((await User.findById(user).lean())?.pushSubscriptions ?? []) as { endpoint: string; seq?: number; keys: { auth: string } }[];

describe('the stored copy follows the sequence (real operators)', () => {
  it('append, then a newer request replaces it, an older or equal one does not', async () => {
    const user = await makeUser();
    expect(await storeForCallerOrdered(user, copyOf(16), 10)).toBe('stored');
    expect(await storeForCallerOrdered(user, copyOf(17), 20)).toBe('stored');
    expect(await storeForCallerOrdered(user, copyOf(18), 15)).toBe('stale');
    expect(await storeForCallerOrdered(user, copyOf(19), 20)).toBe('stale');
    const [only, ...rest] = await copies(user);
    expect(rest).toEqual([]);
    expect([only.seq, only.keys.auth]).toEqual([20, b64(17)]);
  });

  it('a user that no longer exists is reported as such, not as stale', async () => {
    expect(await storeForCallerOrdered(new mongoose.Types.ObjectId().toString(), copyOf(), 10)).toBe('no_user');
  });

  it('a copy with no sequence (stored before ordering) is replaced by any sequenced request', async () => {
    const user = await makeUser();
    await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(user) }, { $push: { pushSubscriptions: copyOf(16) as never } });
    expect(await storeForCallerOrdered(user, copyOf(17), 5)).toBe('stored');
    expect((await copies(user))[0].seq).toBe(5);
  });

  it('removeOlderCopy removes a copy older than the release or without a sequence, never a newer or equal one', async () => {
    const user = await makeUser();
    await storeForCallerOrdered(user, copyOf(), 20);
    await removeOlderCopy(user, ENDPOINT, 11);
    expect((await copies(user)).length).toBe(1);
    await removeOlderCopy(user, ENDPOINT, 20);
    expect((await copies(user)).length).toBe(1);
    await removeOlderCopy(user, ENDPOINT, 21);
    expect((await copies(user)).length).toBe(0);

    await User.collection.updateOne({ _id: new mongoose.Types.ObjectId(user) }, { $push: { pushSubscriptions: copyOf() as never } });
    await removeOlderCopy(user, ENDPOINT, 1);
    expect((await copies(user)).length).toBe(0);
  });

  it('a newer subscribe and an older release at the same time: the newer copy and the newer owner record always survive, repeated', async () => {
    const user = await makeUser();
    for (let round = 0; round < 40; round += 1) {
      await Promise.all([PushEndpointOwner.deleteMany({}), PushEndpointRelease.deleteMany({}), User.updateOne({ _id: user }, { $set: { pushSubscriptions: [] } })]);
      await storeForCallerOrdered(user, copyOf(), 10);
      await takeOwnershipOrdered(user, ENDPOINT, 10);
      await Promise.all([
        (async () => {
          if ((await storeForCallerOrdered(user, copyOf(), 20)) === 'stored') await takeOwnershipOrdered(user, ENDPOINT, 20);
        })(),
        (async () => {
          await releaseOp(user, 11);
          await removeOlderCopy(user, ENDPOINT, 11);
        })(),
      ]);
      expect((await copies(user)).map((c) => c.seq)).toEqual([20]);
      expect(String((await owner())?.userId)).toBe(user);
    }
  });

  it('a subscribe sent BEFORE the release and landing after it leaves neither a copy nor an owner, repeated', async () => {
    const user = await makeUser();
    for (let round = 0; round < 40; round += 1) {
      await Promise.all([PushEndpointOwner.deleteMany({}), PushEndpointRelease.deleteMany({}), User.updateOne({ _id: user }, { $set: { pushSubscriptions: [] } })]);
      await Promise.all([
        (async () => {
          if (await releasedAtOrAfter(user, ENDPOINT, 10)) return;
          if ((await storeForCallerOrdered(user, copyOf(), 10)) !== 'stored') return;
          if ((await takeOwnershipOrdered(user, ENDPOINT, 10)) === 'stale_released') await User.updateOne({ _id: user }, { $pull: { pushSubscriptions: { endpoint: ENDPOINT, seq: 10 } } });
        })(),
        (async () => {
          await releaseOp(user, 11);
          await removeOlderCopy(user, ENDPOINT, 11);
        })(),
      ]);
      expect(await copies(user)).toEqual([]);
      expect(await owner()).toBeNull();
    }
  });
});

describe('a sequence-less stored-copy write never touches a sequenced copy (real $elemMatch)', () => {
  it('refreshes an unsequenced copy, appends a new endpoint, reports stale for a sequenced copy and no_user for a missing account', async () => {
    const user = await makeUser();
    expect(await storeForCaller(user, copyOf(16))).toBe('stored'); // append
    expect(await storeForCaller(user, copyOf(17))).toBe('stored'); // refresh of an unsequenced copy
    expect((await copies(user)).map((c) => [c.seq, c.keys.auth])).toEqual([[undefined, b64(17)]]);

    expect(await storeForCallerOrdered(user, copyOf(18), 20)).toBe('stored'); // a sequenced request replaces it
    expect(await storeForCaller(user, copyOf(19))).toBe('stale');
    expect((await copies(user)).map((c) => [c.seq, c.keys.auth])).toEqual([[20, b64(18)]]);

    expect(await storeForCaller(new mongoose.Types.ObjectId().toString(), copyOf())).toBe('no_user');
  });

  it('the review interleaving: a sequenced copy, a sequence-less subscribe, then an OLDER release: the copy and the owner survive', async () => {
    const user = await makeUser();
    await storeForCallerOrdered(user, copyOf(), 20);
    expect(await storeForCaller(user, copyOf(19))).toBe('stale'); // between the sequenced store and its owner write
    await takeOwnershipOrdered(user, ENDPOINT, 20);
    await releaseOp(user, 11);
    await removeOlderCopy(user, ENDPOINT, 11);
    expect((await copies(user)).map((c) => c.seq)).toEqual([20]);
    expect(String((await owner())?.userId)).toBe(user);
  });

  it('a sequenced store and a sequence-less one at once, repeated: the copy always ends sequenced (20)', async () => {
    const user = await makeUser();
    for (let round = 0; round < 40; round += 1) {
      await User.updateOne({ _id: user }, { $set: { pushSubscriptions: [] } });
      if (round % 2 === 0) await storeForCaller(user, copyOf(16)); // an unsequenced copy to start from on half of the rounds
      await Promise.all([storeForCallerOrdered(user, copyOf(17), 20), storeForCaller(user, copyOf(18))]);
      const stored = await copies(user);
      expect(stored).toHaveLength(1);
      expect(stored[0].seq).toBe(20);
    }
  });
});

describe('requests without a sequence cannot undo ordered state (real unique index)', () => {
  it('takeOwnership refuses to replace a sequenced record (and a simultaneous first writer is absorbed)', async () => {
    await takeOwnershipOrdered(A, ENDPOINT, 10);
    expect(await takeOwnership(B, ENDPOINT)).toBe(false);
    expect(String((await owner())?.userId)).toBe(A);
    await PushEndpointOwner.deleteMany({});
    expect(await takeOwnership(B, ENDPOINT)).toBe(true);
    expect(await takeOwnership(A, ENDPOINT)).toBe(true); // an unsequenced record is replaced as before
    expect(String((await owner())?.userId)).toBe(A);
    expect((await owner())?.seq).toBeUndefined();
  });

  it('a sequenced subscribe and a sequence-less one at once: the sequenced one always ends as the owner', async () => {
    for (let round = 0; round < 30; round += 1) {
      await PushEndpointOwner.deleteMany({});
      await Promise.all([takeOwnership(A, ENDPOINT), takeOwnershipOrdered(B, ENDPOINT, 12)]);
      expect(String((await owner())?.userId)).toBe(B);
    }
  });

  it('orderedStateExists sees a sequenced owner (anyone\'s) and this account\'s tombstone, and nothing else', async () => {
    expect(await orderedStateExists(A, ENDPOINT)).toBe(false);
    await takeOwnershipOrdered(B, ENDPOINT, 12);
    expect(await orderedStateExists(A, ENDPOINT)).toBe(true);
    await PushEndpointOwner.deleteMany({});
    await takeOwnership(B, ENDPOINT);
    expect(await orderedStateExists(A, ENDPOINT)).toBe(false);
    await releaseOp(A, 11);
    expect(await orderedStateExists(A, ENDPOINT)).toBe(true);
    expect(await orderedStateExists(B, ENDPOINT)).toBe(false);
  });

  it('releaseIfOwnerUnsequenced deletes only a record no sequence set', async () => {
    await takeOwnershipOrdered(A, ENDPOINT, 10);
    await releaseIfOwnerUnsequenced(A, ENDPOINT);
    expect(await owner()).not.toBeNull();
    await PushEndpointOwner.deleteMany({});
    await takeOwnership(A, ENDPOINT);
    await releaseIfOwnerUnsequenced(A, ENDPOINT);
    expect(await owner()).toBeNull();
  });
});
