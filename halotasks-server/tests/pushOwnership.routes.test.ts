import { createHash } from 'node:crypto';
import express, { type Express } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P8a: who may be sent a push at an endpoint. Mongo-independent: the real push router, controller, validators and
// utils/pushOwnership.ts run against in-memory User and PushEndpointOwner doubles that emulate ONLY the operations the code is
// expected to issue (anything else throws). What this cannot prove is MongoDB's own unique-index and upsert behaviour under
// simultaneous writers; tests/pushOwnership.realmongo.test.ts does.

type Sub = { endpoint: string; expirationTime: number | null; keys: { p256dh: string; auth: string } };
type UserRow = { _id: string; pushSubscriptions: Sub[] };

const users = new Map<string, UserRow>();
const owners = new Map<string, { userId: string; updatedAt: Date }>();
const ownerCalls = { updateOne: [] as { filter: unknown; update: unknown; options: unknown }[], deleteMany: 0, find: 0 };
const ownerFailure = { find: false, updateOne: null as null | (() => unknown), deleteMany: false };
const sendCalls: { endpoint: string }[] = [];
const delivery = new Map<string, { statusCode: number }>();

const sha = (endpoint: string) => createHash('sha256').update(endpoint, 'utf8').digest('hex');
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));

function installModels() {
  vi.doMock('../src/models/User.model', () => ({
    default: {
      exists: async (filter: { _id: string }) => (users.has(String(filter._id)) ? { _id: filter._id } : null),
      updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
        await Promise.resolve();
        const row = users.get(String(filter._id));
        // the refresh of an UNSEQUENCED copy is an $elemMatch (the condition is part of the update); every copy in these tests is unsequenced
        const elem = (filter.pushSubscriptions as { $elemMatch?: { endpoint: string; seq: unknown } } | undefined)?.$elemMatch;
        if (elem && JSON.stringify(elem.seq) !== '{"$exists":false}') throw new Error('unexpected elemMatch');
        const cond = elem ? elem.endpoint : filter['pushSubscriptions.endpoint'];
        const has = (r: UserRow) =>
          typeof cond === 'string'
            ? r.pushSubscriptions.some((s) => s.endpoint === cond)
            : !r.pushSubscriptions.some((s) => s.endpoint === (cond as { $ne: string }).$ne);
        if (!row || !has(row)) return { matchedCount: 0, modifiedCount: 0 };
        if ('$set' in update) {
          const i = row.pushSubscriptions.findIndex((s) => s.endpoint === cond);
          row.pushSubscriptions[i] = clone((update.$set as Record<string, Sub>)['pushSubscriptions.$']);
        } else {
          const spec = (update.$push as { pushSubscriptions: { $each: Sub[]; $slice: number } }).pushSubscriptions;
          row.pushSubscriptions = [...row.pushSubscriptions, ...clone(spec.$each)].slice(spec.$slice);
        }
        return { matchedCount: 1, modifiedCount: 1 };
      },
      findByIdAndUpdate: async (id: string, update: { $pull: { pushSubscriptions: { endpoint: unknown } } }) => {
        await Promise.resolve();
        const cond = update.$pull.pushSubscriptions.endpoint;
        const row = users.get(id);
        if (!row) return null;
        const gone = typeof cond === 'string' ? new Set([cond]) : new Set((cond as { $in: string[] }).$in);
        row.pushSubscriptions = row.pushSubscriptions.filter((s) => !gone.has(s.endpoint));
        return row;
      },
      findById: (id: string) => ({
        select: (fields: string) => ({
          lean: async () => {
            await Promise.resolve();
            if (fields === 'tokenVersion') return { tokenVersion: 0 };
            const row = users.get(id);
            return row ? { pushSubscriptions: clone(row.pushSubscriptions) } : null;
          },
        }),
      }),
    },
  }));

  vi.doMock('../src/models/PushEndpointOwner.model', () => ({
    default: {
      exists: async () => null, // no ordered (sequenced) state in these tests
      updateOne: async (filter: unknown, update: { $set: { userId: string; updatedAt: Date } }, options: unknown) => {
        await Promise.resolve();
        ownerCalls.updateOne.push({ filter, update, options });
        if (ownerFailure.updateOne) {
          const fail = ownerFailure.updateOne;
          ownerFailure.updateOne = null;
          fail();
        }
        owners.set((filter as { endpointHash: string }).endpointHash, {
          userId: String(update.$set.userId),
          updatedAt: update.$set.updatedAt,
        });
        return { matchedCount: 1, modifiedCount: 1 };
      },
      deleteMany: async (filter: { endpointHash: { $in: string[] }; userId: string }) => {
        await Promise.resolve();
        ownerCalls.deleteMany += 1;
        if (ownerFailure.deleteMany) throw new Error('db down');
        for (const h of filter.endpointHash.$in) if (owners.get(h)?.userId === String(filter.userId)) owners.delete(h);
        return { deletedCount: 0 };
      },
      find: (filter: { endpointHash: { $in: string[] }; userId: string }) => ({
        select: () => ({
          lean: async () => {
            await Promise.resolve();
            ownerCalls.find += 1;
            if (ownerFailure.find) throw new Error('db down');
            return filter.endpointHash.$in
              .filter((h) => owners.get(h)?.userId === String(filter.userId))
              .map((endpointHash) => ({ endpointHash }));
          },
        }),
      }),
    },
  }));

  vi.doMock('../src/models/PushEndpointRelease.model', () => ({
    releaseMarkExpiry: (now: Date) => now,
    default: { exists: async () => null },
  }));

  vi.doMock('web-push', () => ({
    default: {
      setVapidDetails: () => undefined,
      sendNotification: async (sub: Sub) => {
        sendCalls.push({ endpoint: sub.endpoint });
        const failure = delivery.get(sub.endpoint);
        if (failure) throw Object.assign(new Error('push failed'), failure);
        return { statusCode: 201 };
      },
    },
  }));
}

async function loadApp(): Promise<Express> {
  vi.resetModules();
  process.env.JWT_SECRET = SECRET;
  process.env.VAPID_PUBLIC_KEY = 'pub';
  process.env.VAPID_PRIVATE_KEY = 'priv';
  installModels();
  const routes = ((await import('../src/routes/push.routes.js')) as unknown as { default: express.Router }).default;
  const rl = (await import('../src/middleware/rateLimit.js')) as unknown as { resetAllRateLimiters: () => void };
  rl.resetAllRateLimiters();
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/push', routes);
  return app;
}

const bearer = (userId: string) => ({
  Authorization: `Bearer ${jwt.sign({ userId, email: `${userId}@x.test`, name: userId }, SECRET)}`,
});
const b64 = (bytes: number, first?: number) => {
  const buf = Buffer.alloc(bytes, 7);
  if (first !== undefined) buf[0] = first;
  return buf.toString('base64url');
};
const ep = (id: string | number) => `https://fcm.googleapis.com/fcm/send/${id}`;
const sub = (id: string | number = 1): Sub => ({
  endpoint: ep(id),
  expirationTime: null,
  keys: { p256dh: b64(65, 4), auth: b64(16) },
});

const post = (app: Express, path: string, body: unknown, user: string) =>
  request(app).post(`/api/push/${path}`).set(bearer(user)).send(body as object);
const subscribe = (app: Express, s: Sub, user: string) => post(app, 'subscribe', s, user);
const unsubscribe = (app: Express, endpoint: string, user: string) => post(app, 'unsubscribe', { endpoint }, user);
const relay = (app: Express, user: string) =>
  post(app, 'relay', { title: 'T', body: 'B', tag: 'tag-1' }, user);
const stored = (user: string) => users.get(user)?.pushSubscriptions.map((s) => s.endpoint) ?? [];
const ownerOf = (endpoint: string) => owners.get(sha(endpoint))?.userId;
/** A subscription stored before ownership existed: in the array, no owner record. */
const legacy = (user: string, s: Sub) => users.get(user)!.pushSubscriptions.push(s);

beforeEach(() => {
  users.clear();
  owners.clear();
  delivery.clear();
  sendCalls.length = 0;
  ownerCalls.updateOne.length = 0;
  ownerCalls.deleteMany = 0;
  ownerCalls.find = 0;
  ownerFailure.find = false;
  ownerFailure.updateOne = null;
  ownerFailure.deleteMany = false;
  users.set('A', { _id: 'A', pushSubscriptions: [] });
  users.set('B', { _id: 'B', pushSubscriptions: [] });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('../src/models/User.model');
  vi.doUnmock('../src/models/PushEndpointOwner.model');
  vi.doUnmock('../src/models/PushEndpointRelease.model');
  vi.doUnmock('web-push');
});

describe('ownership is created only by an authenticated subscribe', () => {
  it('subscribe makes the caller the owner and keeps its response', async () => {
    const app = await loadApp();
    const res = await subscribe(app, sub(1), 'A');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(ownerOf(ep(1))).toBe('A');
    expect(stored('A')).toEqual([ep(1)]);
  });

  it('stores only the sha-256 of the endpoint, never the endpoint, keys or anything else', async () => {
    const app = await loadApp();
    await subscribe(app, sub('Mixed-Case_1'), 'A');
    expect(ownerCalls.updateOne).toHaveLength(1);
    const call = ownerCalls.updateOne[0];
    // Endpoints are case-sensitive capability URLs: the hash is of the endpoint exactly as sent.
    expect(call.filter).toEqual({ endpointHash: sha(ep('Mixed-Case_1')), seq: { $exists: false } }); // never replaces a sequenced record
    expect(sha(ep('Mixed-Case_1'))).not.toBe(sha(ep('mixed-case_1')));
    expect(Object.keys((call.update as { $set: object }).$set).sort()).toEqual(['updatedAt', 'userId']);
    expect(Object.keys(call.update as object)).toEqual(['$set']);
    expect(call.options).toEqual({ upsert: true });
    expect(JSON.stringify(call)).not.toContain('fcm.googleapis.com');
    expect(JSON.stringify(call)).not.toContain('Mixed-Case_1');
  });

  it('a second account subscribing the same endpoint takes it over (last writer wins, one record)', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    await subscribe(app, sub(1), 'B');
    expect(ownerOf(ep(1))).toBe('B');
    expect(owners.size).toBe(1);
    // The previous account's array is not edited by a subscribe of someone else.
    expect(stored('A')).toEqual([ep(1)]);
    expect(stored('B')).toEqual([ep(1)]);
  });

  it('a subscribe for an account that no longer exists is 401 and creates no record', async () => {
    const app = await loadApp();
    users.delete('A');
    const res = await subscribe(app, sub(1), 'A');
    expect(res.status).toBe(401);
    expect(owners.size).toBe(0);
  });

  it('an invalid subscription creates no record', async () => {
    const app = await loadApp();
    const res = await post(app, 'subscribe', { endpoint: 'http://insecure.example/x' }, 'A');
    expect(res.status).toBe(400);
    expect(owners.size).toBe(0);
    expect(ownerCalls.updateOne).toHaveLength(0);
  });

  it('retries once when two claims collide on the unique index, and not for another error', async () => {
    let app = await loadApp();
    ownerFailure.updateOne = () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    };
    expect((await subscribe(app, sub(1), 'A')).status).toBe(200);
    expect(ownerCalls.updateOne).toHaveLength(2);
    expect(ownerOf(ep(1))).toBe('A');

    ownerCalls.updateOne.length = 0;
    ownerFailure.updateOne = () => {
      throw new Error('connection lost');
    };
    expect((await subscribe(app, sub(2), 'A')).status).toBe(500);
    expect(ownerCalls.updateOne).toHaveLength(1);
    expect(ownerOf(ep(2))).toBeUndefined();

    // A second duplicate key in a row means a SEQUENCED record is there (the filter only matches an unsequenced one): the request is
    // ignored, answered as success without applying, and nothing is claimed.
    app = await loadApp();
    ownerCalls.updateOne.length = 0;
    let n = 0;
    const alwaysDuplicate = () => {
      n += 1;
      ownerFailure.updateOne = alwaysDuplicate;
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    };
    ownerFailure.updateOne = alwaysDuplicate;
    const ignored = await subscribe(app, sub(3), 'A');
    expect([ignored.status, ignored.body]).toEqual([200, { ok: true, applied: false }]);
    expect(n).toBe(2);
    expect(ownerOf(ep(3))).toBeUndefined();
  });
});

describe('the personal relay sends only to endpoints the caller owns', () => {
  it('after B takes the endpoint over, A relays nothing to it and B does', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    await subscribe(app, sub(1), 'B');

    const asA = await relay(app, 'A');
    expect(asA.status).toBe(200);
    expect(asA.body).toEqual({ sent: 0 });
    expect(sendCalls).toEqual([]);

    const asB = await relay(app, 'B');
    expect(asB.body).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(sendCalls).toEqual([{ endpoint: ep(1) }]);
  });

  it('keeps working for the current owner, endpoint by endpoint', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    await subscribe(app, sub(2), 'A');
    await subscribe(app, sub(2), 'B'); // B takes only the second

    const res = await relay(app, 'A');
    expect(res.body).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(sendCalls).toEqual([{ endpoint: ep(1) }]);
  });

  it('a legacy subscription (stored, no record) is NOT sent to, by either account, and no record is created', async () => {
    const app = await loadApp();
    legacy('A', sub(1));
    legacy('B', sub(1));

    for (const user of ['A', 'B', 'A', 'B']) {
      const res = await relay(app, user);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ sent: 0 });
    }
    expect(sendCalls).toEqual([]);
    expect(owners.size).toBe(0);
    expect(ownerCalls.updateOne).toHaveLength(0);
  });

  it('a legacy subscription becomes usable once its browser subscribes again, and only for that account', async () => {
    const app = await loadApp();
    legacy('A', sub(1));
    legacy('B', sub(1));
    expect((await relay(app, 'A')).body).toEqual({ sent: 0 });

    await subscribe(app, sub(1), 'B');
    expect((await relay(app, 'A')).body).toEqual({ sent: 0 });
    expect((await relay(app, 'B')).body).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(sendCalls).toEqual([{ endpoint: ep(1) }]);
  });

  it('the owned subscription is found whichever position the unowned ones take', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    await subscribe(app, sub(2), 'A');
    await subscribe(app, sub(1), 'B'); // the FIRST of A's two now belongs to B
    const res = await relay(app, 'A');
    expect(res.body).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(sendCalls).toEqual([{ endpoint: ep(2) }]);
  });

  it('sends to the owned subscriptions and skips the unowned ones in the same array', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    legacy('A', sub(2));
    const res = await relay(app, 'A');
    expect(res.body).toEqual({ sent: 1, failed: 0, pruned: 0 });
    expect(sendCalls).toEqual([{ endpoint: ep(1) }]);
  });

  it('fails closed when the ownership lookup fails: nothing is sent and the request is an error', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    ownerFailure.find = true;
    const res = await relay(app, 'A');
    expect(res.status).toBe(500);
    expect(sendCalls).toEqual([]);
  });

  it('does not look ownership up when VAPID is missing or the account has no subscriptions', async () => {
    const app = await loadApp();
    expect((await relay(app, 'A')).body).toEqual({ sent: 0 });
    expect(ownerCalls.find).toBe(0);
  });

  it('an invalid relay body is refused before any lookup', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    const res = await post(app, 'relay', { title: '' }, 'A');
    expect(res.status).toBe(400);
    expect(ownerCalls.find).toBe(0);
  });
});

describe('unsubscribe and prune release ownership only for the owner', () => {
  it('the owner unsubscribing removes the subscription and the record', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    const res = await unsubscribe(app, ep(1), 'A');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(stored('A')).toEqual([]);
    expect(ownerOf(ep(1))).toBeUndefined();
  });

  it('a stale client of the previous account cannot release the new owner', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    await subscribe(app, sub(1), 'B');
    const res = await unsubscribe(app, ep(1), 'A');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(stored('A')).toEqual([]);
    expect(stored('B')).toEqual([ep(1)]);
    expect(ownerOf(ep(1))).toBe('B');
    expect((await relay(app, 'B')).body).toEqual({ sent: 1, failed: 0, pruned: 0 });
  });

  it('unsubscribing an endpoint nobody owns changes no record', async () => {
    const app = await loadApp();
    await subscribe(app, sub(2), 'B');
    await unsubscribe(app, ep(1), 'A');
    expect(owners.size).toBe(1);
    expect(ownerOf(ep(2))).toBe('B');
  });

  it('a 404/410 prune removes the subscription and releases the record', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    await subscribe(app, sub(2), 'A');
    delivery.set(ep(1), { statusCode: 410 });
    const res = await relay(app, 'A');
    expect(res.body).toEqual({ sent: 1, failed: 0, pruned: 1 });
    expect(stored('A')).toEqual([ep(2)]);
    expect(ownerOf(ep(1))).toBeUndefined();
    expect(ownerOf(ep(2))).toBe('A');
  });

  it('a failed release after a completed relay does not fail the relay', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    delivery.set(ep(1), { statusCode: 410 });
    ownerFailure.deleteMany = true;
    const res = await relay(app, 'A');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ sent: 0, failed: 0, pruned: 1 });
    expect(stored('A')).toEqual([]);
  });
});

describe('endpointHash', () => {
  it('is the lower-case hex sha-256 of the UTF-8 endpoint', async () => {
    vi.resetModules();
    vi.doMock('../src/models/PushEndpointOwner.model', () => ({ default: {} }));
    const { endpointHash } = await import('../src/utils/pushOwnership.js');
    expect(endpointHash(ep(1))).toBe(sha(ep(1)));
    expect(endpointHash(ep(1))).toMatch(/^[0-9a-f]{64}$/);
    expect(endpointHash(ep('AbC'))).toBe(sha(ep('AbC')));
    expect(endpointHash(ep('AbC'))).not.toBe(endpointHash(ep('abc')));
    expect(endpointHash('https://push.example/é')).toBe(createHash('sha256').update(Buffer.from('https://push.example/é', 'utf8')).digest('hex'));
    expect(endpointHash(ep(1))).not.toBe(endpointHash(ep(2)));
    vi.doUnmock('../src/models/PushEndpointOwner.model');
  });
});
