import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMongoMemoryServer } from './helpers/mongoMemory';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// P8a against a REAL MongoDB (MongoMemoryServer) through the real Express app, models and indexes. tests/pushOwnership.routes.test.ts
// proves the routing logic against in-memory doubles; this file proves what only the database can: that the unique index on
// the endpoint hash exists and rejects a second owner, that SIMULTANEOUS subscriptions of one endpoint by two accounts leave
// exactly one owner (repeated, so a lost race would show), that a collision on the index is absorbed by the single retry, and
// that delivery follows the winner. Needs a MongoDB binary (like the other *.realmongo tests); it is not skipped without one.

const sent = vi.hoisted(() => [] as string[]);
vi.hoisted(() => {
  process.env.VAPID_PUBLIC_KEY = 'pub';
  process.env.VAPID_PRIVATE_KEY = 'priv';
});

vi.mock('web-push', () => ({
  default: {
    setVapidDetails: () => undefined,
    sendNotification: async (subscription: { endpoint: string }) => {
      sent.push(subscription.endpoint);
      return { statusCode: 201 };
    },
  },
}));

import app from '../src/app';
import PushEndpointOwner from '../src/models/PushEndpointOwner.model';
import User from '../src/models/User.model';
import { resetAllRateLimiters } from '../src/middleware/rateLimit';
import { endpointHash, ownedEndpoints, takeOwnership } from '../src/utils/pushOwnership';
import { TEST_JWT_SECRET } from './testConfig';

type Account = { id: string; token: string };

let mongoServer: MongoMemoryServer;

const sha = (endpoint: string) => createHash('sha256').update(endpoint, 'utf8').digest('hex');
const b64 = (bytes: number, first?: number) => {
  const buf = Buffer.alloc(bytes, 7);
  if (first !== undefined) buf[0] = first;
  return buf.toString('base64url');
};
const ep = (id: string | number) => `https://fcm.googleapis.com/fcm/send/${id}`;
const sub = (id: string | number) => ({
  endpoint: ep(id),
  expirationTime: null,
  keys: { p256dh: b64(65, 4), auth: b64(16) },
});

const makeAccount = async (label: string): Promise<Account> => {
  const email = `${label}-${new mongoose.Types.ObjectId()}@mail.com`;
  const { insertedId } = await User.collection.insertOne({
    name: label,
    email,
    passwordHash: 'x',
    tokenVersion: 0,
    pushSubscriptions: [],
  });
  const id = insertedId.toString();
  const token = jwt.sign({ userId: id, email, name: label, tv: 0 }, TEST_JWT_SECRET, { expiresIn: '1h', algorithm: 'HS256' });
  return { id, token };
};

const auth = (a: Account) => ({ Authorization: `Bearer ${a.token}` });
const subscribe = (a: Account, endpointId: string | number) =>
  request(app).post('/api/push/subscribe').set(auth(a)).send(sub(endpointId));
const unsubscribe = (a: Account, endpointId: string | number) =>
  request(app).post('/api/push/unsubscribe').set(auth(a)).send({ endpoint: ep(endpointId) });
const relay = (a: Account) =>
  request(app).post('/api/push/relay').set(auth(a)).send({ title: 'T', body: 'B', tag: 'tag-1' });
const records = (endpointId: string | number) => PushEndpointOwner.collection.find({ endpointHash: sha(ep(endpointId)) }).toArray();

beforeAll(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await PushEndpointOwner.init();
});

beforeEach(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  resetAllRateLimiters();
  sent.length = 0;
  await Promise.all([User.deleteMany({}), PushEndpointOwner.deleteMany({})]);
});

afterAll(async () => {
  try {
    await mongoose.disconnect();
  } finally {
    await mongoServer?.stop();
  }
});

describe('the ownership index', () => {
  it('is unique on the endpoint hash, so a second owner of one endpoint cannot exist', async () => {
    const indexes = await PushEndpointOwner.collection.indexes();
    const owner = indexes.find((i) => JSON.stringify(i.key) === JSON.stringify({ endpointHash: 1 }));
    expect(owner?.unique).toBe(true);
    // No TTL: an expiring record would silently stop delivery to a healthy subscription.
    expect(indexes.some((i) => i.expireAfterSeconds !== undefined)).toBe(false);

    const a = new mongoose.Types.ObjectId();
    const b = new mongoose.Types.ObjectId();
    await PushEndpointOwner.collection.insertOne({ endpointHash: sha(ep(1)), userId: a, updatedAt: new Date() });
    await expect(
      PushEndpointOwner.collection.insertOne({ endpointHash: sha(ep(1)), userId: b, updatedAt: new Date() }),
    ).rejects.toMatchObject({ code: 11000 });
  });

  it('stores the hash and an ObjectId owner, not the endpoint', async () => {
    const a = await makeAccount('A');
    await subscribe(a, 1).expect(200);
    const [doc] = await records(1);
    expect(Object.keys(doc).filter((k) => k !== '_id' && k !== '__v').sort()).toEqual(['endpointHash', 'updatedAt', 'userId']);
    expect(doc.endpointHash).toBe(endpointHash(ep(1)));
    expect(doc.userId.toString()).toBe(a.id);
    expect(JSON.stringify(doc)).not.toContain('fcm.googleapis.com');
  });
});

describe('simultaneous subscriptions of one endpoint', () => {
  it('leave exactly one owner, and delivery goes to that owner only (repeated rounds)', async () => {
    const a = await makeAccount('A');
    const b = await makeAccount('B');

    for (let round = 0; round < 25; round += 1) {
      const id = `race-${round}`;
      const [ra, rb] = await Promise.all([subscribe(a, id), subscribe(b, id)]);
      expect(ra.status).toBe(200);
      expect(rb.status).toBe(200);

      const docs = await records(id);
      expect(docs, `round ${round}`).toHaveLength(1);
      const winner = docs[0].userId.toString();
      expect([a.id, b.id]).toContain(winner);

      // Both accounts hold the endpoint in their arrays (the other copy is inert); only the owner may be sent to.
      sent.length = 0;
      const loser = winner === a.id ? b : a;
      const winnerAccount = winner === a.id ? a : b;
      expect((await relay(loser)).body).toEqual({ sent: 0 });
      expect(sent).toEqual([]);
      expect((await relay(winnerAccount)).body).toEqual({ sent: 1, failed: 0, pruned: 0 });
      expect(sent).toEqual([ep(id)]);

      // Leave nothing behind that would make the next round send more than one endpoint.
      await Promise.all([unsubscribe(a, id), unsubscribe(b, id)]);
    }
  });

  it('many callers of the shared module at once still leave one record naming one of them', async () => {
    const ids = Array.from({ length: 12 }, () => new mongoose.Types.ObjectId().toString());
    await Promise.all(ids.map((id) => takeOwnership(id, ep('shared'))));
    const docs = await records('shared');
    expect(docs).toHaveLength(1);
    expect(ids).toContain(docs[0].userId.toString());
  });

  it('collisions on the unique index never reach the caller (repeated rounds of simultaneous first claims)', async () => {
    for (let round = 0; round < 20; round += 1) {
      const ids = Array.from({ length: 8 }, () => new mongoose.Types.ObjectId().toString());
      const settled = await Promise.allSettled(ids.map((id) => takeOwnership(id, ep(`first-${round}`))));
      expect(settled.filter((r) => r.status === 'rejected'), `round ${round}`).toEqual([]);
      const docs = await records(`first-${round}`);
      expect(docs).toHaveLength(1);
      expect(ids).toContain(docs[0].userId.toString());
    }
  });
});

describe('what the database does with the ownership lookups', () => {
  it('ownedEndpoints returns only the endpoints whose record names the account, and legacy ones are absent', async () => {
    const a = await makeAccount('A');
    const b = await makeAccount('B');
    await takeOwnership(a.id, ep(1));
    await takeOwnership(b.id, ep(2));
    expect([...(await ownedEndpoints(a.id, [ep(1), ep(2), ep(3)]))]).toEqual([ep(1)]);
    expect([...(await ownedEndpoints(b.id, [ep(1), ep(2), ep(3)]))]).toEqual([ep(2)]);
    expect((await ownedEndpoints(a.id, [])).size).toBe(0);
  });

  it('a legacy subscription (raw array entry, no record) is never sent to and the relay creates no record', async () => {
    const a = await makeAccount('A');
    await User.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(a.id) },
      { $set: { pushSubscriptions: [sub('legacy')] } },
    );
    for (let i = 0; i < 3; i += 1) expect((await relay(a)).body).toEqual({ sent: 0 });
    expect(sent).toEqual([]);
    expect(await PushEndpointOwner.countDocuments({})).toBe(0);

    await subscribe(a, 'legacy').expect(200);
    expect((await relay(a)).body).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(sent).toEqual([ep('legacy')]);
  });

  it('a stale client of the previous account cannot release the new owner', async () => {
    const a = await makeAccount('A');
    const b = await makeAccount('B');
    await subscribe(a, 1).expect(200);
    await subscribe(b, 1).expect(200);
    await unsubscribe(a, 1).expect(200);
    const docs = await records(1);
    expect(docs).toHaveLength(1);
    expect(docs[0].userId.toString()).toBe(b.id);
    expect((await relay(b)).body).toEqual({ sent: 1, failed: 0, pruned: 0 });
  });

  it('the owner unsubscribing removes the record', async () => {
    const a = await makeAccount('A');
    await subscribe(a, 1).expect(200);
    await unsubscribe(a, 1).expect(200);
    expect(await records(1)).toHaveLength(0);
  });
});
