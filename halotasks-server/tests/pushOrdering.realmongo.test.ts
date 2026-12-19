import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// P8a ordering against a REAL MongoDB (MongoMemoryServer): what only the database can prove. The unique indexes exist; an upsert whose
// filter does not match an existing newer record is rejected by the unique index (the stale-request path); and, for EVERY order in
// which a subscribe(10), a release(11) and a later subscribe by another account (12) can arrive, even all at once, the end state is
// the one the sequence dictates. tests/pushOrdering.routes.test.ts covers the routing and the response shapes against in-memory
// doubles. Needs a MongoDB binary (like the other *.realmongo tests); it is not skipped without one.

import PushEndpointOwner from '../src/models/PushEndpointOwner.model';
import PushEndpointRelease from '../src/models/PushEndpointRelease.model';
import { endpointHash, releaseOrdered, releasedAtOrAfter, takeOwnershipOrdered } from '../src/utils/pushOwnership';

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
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([PushEndpointOwner.init(), PushEndpointRelease.init()]);
});
beforeEach(async () => {
  await Promise.all([PushEndpointOwner.deleteMany({}), PushEndpointRelease.deleteMany({})]);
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
    const result = await releaseOp(A, 11);
    expect(result.stillOwnedBySubscribeAfter).toBe(true);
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
