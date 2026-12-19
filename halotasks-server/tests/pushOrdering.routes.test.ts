import { createHash } from 'node:crypto';
import express, { type Express } from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P8a ordering: requests that carry a client sequence are applied by sequence, not by arrival. The real push router, controller,
// validators and utils/pushOwnership.ts run against in-memory User, PushEndpointOwner and PushEndpointRelease doubles that emulate
// ONLY the operations the code is expected to issue (anything else throws), including the unique-index behaviour an upsert with a
// non-matching filter has (a duplicate-key error). What this cannot prove is MongoDB's own behaviour under simultaneous writers;
// tests/pushOrdering.realmongo.test.ts does. Requests WITHOUT a sequence must keep the old behaviour: tests/pushOwnership.routes.test.ts.

type Sub = { endpoint: string; expirationTime: number | null; keys: { p256dh: string; auth: string } };
type UserRow = { _id: string; pushSubscriptions: Sub[] };
type Owner = { userId: string; seq?: number };

const users = new Map<string, UserRow>();
const owners = new Map<string, Owner>();
const releases = new Map<string, number>(); // `${hash}|${userId}` -> highest released sequence
const log: string[] = [];
const hooks: { beforeOwnerUpdate: null | (() => Promise<void>); beforeUserStore: null | (() => Promise<void>) } = { beforeOwnerUpdate: null, beforeUserStore: null };
const sendCalls: string[] = [];

const sha = (endpoint: string) => createHash('sha256').update(endpoint, 'utf8').digest('hex');
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const dup = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
type Filter = { endpointHash: string | { $in: string[] }; userId?: string; seq?: number | { $gt: number }; $or?: Record<string, unknown>[] };
const hashes = (f: Filter) => (typeof f.endpointHash === 'string' ? [f.endpointHash] : f.endpointHash.$in);
/** The `$or` of the ordered operations: "no seq on the record, or a lower one". */
const olderThan = (record: Owner, or: Record<string, unknown>[], seq: number) =>
  or.some((clause) => {
    const cond = clause.seq as { $exists?: boolean; $lt?: number; $lte?: number };
    if (cond.$exists === false) return record.seq === undefined;
    if (cond.$lt !== undefined) return record.seq !== undefined && record.seq < seq;
    if (cond.$lte !== undefined) return record.seq !== undefined && record.seq <= seq;
    throw new Error('unexpected clause');
  });

function installModels() {
  vi.doMock('../src/models/User.model', () => ({
    default: {
      updateOne: async (filter: Record<string, unknown>, update: Record<string, unknown>) => {
        await Promise.resolve();
        if (hooks.beforeUserStore) {
          const run = hooks.beforeUserStore;
          hooks.beforeUserStore = null;
          await run();
        }
        const row = users.get(String(filter._id));
        const cond = filter['pushSubscriptions.endpoint'];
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
      updateOne: async (filter: Filter, update: { $set: { userId: string; seq?: number } }, options: { upsert?: boolean }) => {
        await Promise.resolve();
        if (hooks.beforeOwnerUpdate) {
          const run = hooks.beforeOwnerUpdate;
          hooks.beforeOwnerUpdate = null;
          await run();
        }
        const hash = filter.endpointHash as string;
        const existing = owners.get(hash);
        if (existing && filter.$or) {
          const seq = update.$set.seq as number;
          if (!olderThan(existing, filter.$or, seq)) throw dup(); // the filter does not match, the upsert hits the unique index
        }
        if (!existing && !options.upsert) return { matchedCount: 0 };
        log.push(`owner-set ${update.$set.seq ?? 'legacy'}`);
        owners.set(hash, { userId: String(update.$set.userId), ...(update.$set.seq !== undefined ? { seq: update.$set.seq } : {}) });
        return { matchedCount: 1 };
      },
      deleteMany: async (filter: Filter) => {
        await Promise.resolve();
        for (const h of hashes(filter)) {
          const record = owners.get(h);
          if (!record || record.userId !== String(filter.userId)) continue;
          if (filter.seq !== undefined && typeof filter.seq === 'number' && record.seq !== filter.seq) continue;
          if (filter.$or && !olderThan(record, filter.$or, (filter.$or.find((c) => (c.seq as { $lt?: number }).$lt !== undefined)?.seq as { $lt: number }).$lt)) continue;
          log.push('owner-delete ok');
          owners.delete(h);
        }
        return { deletedCount: 0 };
      },
      exists: async (filter: Filter) => {
        await Promise.resolve();
        const record = owners.get(filter.endpointHash as string);
        const gt = (filter.seq as { $gt: number }).$gt;
        return record && record.userId === String(filter.userId) && record.seq !== undefined && record.seq > gt ? { _id: 'x' } : null;
      },
      find: (filter: Filter) => ({
        select: () => ({
          lean: async () => {
            await Promise.resolve();
            return hashes(filter).filter((h) => owners.get(h)?.userId === String(filter.userId)).map((endpointHash) => ({ endpointHash }));
          },
        }),
      }),
    },
  }));

  vi.doMock('../src/models/PushEndpointRelease.model', () => ({
    releaseMarkExpiry: (now: Date) => now,
    default: {
      findOne: (filter: { endpointHash: string; userId: string }) => ({
        select: () => ({
          lean: async () => {
            await Promise.resolve();
            const seq = releases.get(`${filter.endpointHash}|${filter.userId}`);
            return seq === undefined ? null : { seq };
          },
        }),
      }),
      updateOne: async (filter: { endpointHash: string; userId: string }, update: { $max: { seq: number } }, options: { upsert: boolean }) => {
        await Promise.resolve();
        if (Object.keys(update).sort().join() !== '$max,$set' || !options.upsert) throw new Error('unexpected marker write');
        const key = `${filter.endpointHash}|${filter.userId}`;
        log.push(`mark ${update.$max.seq}`);
        releases.set(key, Math.max(releases.get(key) ?? 0, update.$max.seq));
        return { matchedCount: 1 };
      },
    },
  }));

  vi.doMock('web-push', () => ({
    default: { setVapidDetails: () => undefined, sendNotification: async (s: Sub) => (sendCalls.push(s.endpoint), { statusCode: 201 }) },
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
const subscribe = (app: Express, s: Sub, user: string, seq?: number) => post(app, 'subscribe', seq === undefined ? s : { ...s, seq }, user);
const release = (app: Express, endpoint: string, user: string, seq?: number) => post(app, 'unsubscribe', seq === undefined ? { endpoint } : { endpoint, seq }, user);
const relay = (app: Express, user: string) => post(app, 'relay', { title: 'T', body: 'B', tag: 'tag-1' }, user);
const stored = (user: string) => users.get(user)?.pushSubscriptions.map((s) => s.endpoint) ?? [];
const ownerOf = (endpoint: string) => owners.get(sha(endpoint))?.userId;
const markOf = (endpoint: string, user: string) => releases.get(`${sha(endpoint)}|${user}`);

beforeEach(() => {
  users.clear();
  owners.clear();
  releases.clear();
  log.length = 0;
  sendCalls.length = 0;
  hooks.beforeOwnerUpdate = null;
  hooks.beforeUserStore = null;
  users.set('A', { _id: 'A', pushSubscriptions: [] });
  users.set('B', { _id: 'B', pushSubscriptions: [] });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.doUnmock('../src/models/User.model');
  vi.doUnmock('../src/models/PushEndpointOwner.model');
  vi.doUnmock('../src/models/PushEndpointRelease.model');
  vi.doUnmock('web-push');
});

describe('a subscribe that was sent BEFORE the release but arrives AFTER it is ignored (the residual of P8a fix 4)', () => {
  it('release(11) arrives first with nothing to delete, then the late subscribe(10): nobody owns the endpoint, nothing is stored', async () => {
    const app = await loadApp();
    expect((await release(app, ep(1), 'A', 11)).status).toBe(200);
    expect(markOf(ep(1), 'A')).toBe(11);

    const late = await subscribe(app, sub(1), 'A', 10);
    expect(late.status).toBe(200);
    expect(late.body).toEqual({ ok: true, applied: false });
    expect(ownerOf(ep(1))).toBeUndefined();
    expect(stored('A')).toEqual([]);
    expect((await relay(app, 'A')).body).toEqual({ sent: 0 });
    expect(sendCalls).toEqual([]);
  });

  it('the ordinary order still works: subscribe(10) then release(11)', async () => {
    const app = await loadApp();
    expect((await subscribe(app, sub(1), 'A', 10)).body).toEqual({ ok: true, applied: true });
    expect(ownerOf(ep(1))).toBe('A');
    await release(app, ep(1), 'A', 11);
    expect(ownerOf(ep(1))).toBeUndefined();
    expect(stored('A')).toEqual([]);
  });

  it('then the next account takes the endpoint with a higher sequence, and the signed-out account\'s late subscribe cannot take it back', async () => {
    const app = await loadApp();
    await release(app, ep(1), 'A', 11);
    await subscribe(app, sub(1), 'B', 12);
    expect(ownerOf(ep(1))).toBe('B');
    expect((await subscribe(app, sub(1), 'A', 10)).body).toEqual({ ok: true, applied: false });
    expect(ownerOf(ep(1))).toBe('B');
    expect((await relay(app, 'B')).body).toMatchObject({ sent: 1 });
    expect((await relay(app, 'A')).body).toEqual({ sent: 0 });
  });

  it('a stale subscribe from another account (older than the current owner) is also ignored', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'B', 12);
    const late = await subscribe(app, sub(1), 'A', 10);
    expect(late.body).toEqual({ ok: true, applied: false });
    expect(ownerOf(ep(1))).toBe('B');
  });

  it('an account that releases and then subscribes AGAIN (higher sequence) owns the endpoint, and a replay of the old release changes nothing', async () => {
    const app = await loadApp();
    await release(app, ep(1), 'A', 11);
    expect((await subscribe(app, sub(1), 'A', 20)).body).toEqual({ ok: true, applied: true });
    await release(app, ep(1), 'A', 11); // a retry of the old release
    expect(ownerOf(ep(1))).toBe('A');
    expect(stored('A')).toEqual([ep(1)]); // the stored copy stays too
    expect(markOf(ep(1), 'A')).toBe(11); // the marker keeps the highest
  });

  it('a release by an account that does not own the endpoint changes nothing about the owner, but still marks its own release', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'B', 12);
    await release(app, ep(1), 'A', 13);
    expect(ownerOf(ep(1))).toBe('B');
    expect(markOf(ep(1), 'A')).toBe(13);
    expect(markOf(ep(1), 'B')).toBeUndefined();
    // and A's subscribe sent before that release is ignored, while B is unaffected
    expect((await subscribe(app, sub(1), 'A', 12.5 as number | undefined as number)).status).toBe(400);
    expect((await subscribe(app, sub(1), 'A', 12)).body).toEqual({ ok: true, applied: false });
  });

  it('an equal sequence is a replay: the second is not applied over the first', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A', 10);
    expect((await subscribe(app, sub(1), 'B', 10)).body).toEqual({ ok: true, applied: false });
    expect(ownerOf(ep(1))).toBe('A');
    expect((await subscribe(app, sub(1), 'A', 10)).body).toEqual({ ok: true, applied: false });
    expect(ownerOf(ep(1))).toBe('A');
  });

  it('a record written before sequences existed (no seq) is replaced by any sequenced subscribe', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A'); // legacy: no sequence
    expect(owners.get(sha(ep(1)))).toEqual({ userId: 'A' });
    expect((await subscribe(app, sub(1), 'B', 5)).body).toEqual({ ok: true, applied: true });
    expect(ownerOf(ep(1))).toBe('B');
  });
});

describe('the release marker is written before the owner record is deleted, and the subscribe re-checks it after writing', () => {
  it('release order: marker first, then the owner delete', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A', 10);
    log.length = 0;
    await release(app, ep(1), 'A', 11);
    expect(log).toEqual(['mark 11', 'owner-delete ok']);
  });

  it('a release that lands BETWEEN the subscribe\'s check and its owner write: the record is removed again and so is the stored copy', async () => {
    const app = await loadApp();
    hooks.beforeOwnerUpdate = async () => {
      await release(app, ep(1), 'A', 11); // sign-out arrives while the subscribe is between its check and its write
    };
    const res = await subscribe(app, sub(1), 'A', 10);
    expect(res.body).toEqual({ ok: true, applied: false });
    expect(ownerOf(ep(1))).toBeUndefined();
    expect(stored('A')).toEqual([]);
    expect((await relay(app, 'A')).body).toEqual({ sent: 0 });
  });
});

describe('a release that lands after the subscribe\'s check but BEFORE its stored copy is written', () => {
  it('the owner write finds the marker, and the stored copy written meanwhile is removed again', async () => {
    const app = await loadApp();
    hooks.beforeUserStore = async () => {
      await release(app, ep(1), 'A', 11);
    };
    const res = await subscribe(app, sub(1), 'A', 10);
    expect(res.body).toEqual({ ok: true, applied: false });
    expect(ownerOf(ep(1))).toBeUndefined();
    expect(stored('A')).toEqual([]);
  });
});

describe('what the server accepts as a sequence, and requests that carry none', () => {
  it.each([[0], [-1], [1.5], ['10'], [null], [Number.MAX_SAFE_INTEGER], [Date.now() + 3 * 24 * 3600 * 1000]])('rejects seq %j with 400 on both operations and changes nothing', async (seq) => {
    const app = await loadApp();
    const s1 = await post(app, 'subscribe', { ...sub(1), seq }, 'A');
    const s2 = await post(app, 'unsubscribe', { endpoint: ep(1), seq }, 'A');
    expect([s1.status, s2.status]).toEqual([400, 400]);
    expect(owners.size + releases.size + stored('A').length).toBe(0);
  });

  it('a request without a sequence behaves as before: arrival order, no marker, no seq on the record', async () => {
    const app = await loadApp();
    await subscribe(app, sub(1), 'A');
    expect(owners.get(sha(ep(1)))).toEqual({ userId: 'A' });
    await subscribe(app, sub(1), 'B');
    expect(ownerOf(ep(1))).toBe('B');
    await release(app, ep(1), 'B');
    expect(releases.size).toBe(0);
    expect(ownerOf(ep(1))).toBeUndefined();
  });

  it('the subscribe response for an applied request is still a success the client treats as such', async () => {
    const app = await loadApp();
    const res = await subscribe(app, sub(1), 'A', Date.now());
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });
});
