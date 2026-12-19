import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addUser, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, type Row } from './helpers/projectDoubles';
import { ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P8b, Q9: GET and PUT /api/me/notifications against the REAL app (flag on, requireAuth, limiter, controller) with an in-memory User.
// Exactly { push: boolean }; default off; the account is the token's user; never cached; 404 with the flag off.

const accounts = new Map<string, Row>();
const writes: { filter: Row; update: Row }[] = [];
const userDouble = {
  findById: (id: string) => {
    const query = {
      select: () => query,
      lean: async () => {
        const account = accounts.get(id);
        return account ? { ...account } : null;
      },
    };
    return query;
  },
  updateOne: async (filter: Row, update: Row) => {
    writes.push({ filter, update });
    const account = accounts.get(String(filter._id));
    if (!account) return { matchedCount: 0, modifiedCount: 0 };
    const keys = Object.keys(update.$set);
    if (keys.join() !== 'projectNotifications.push') throw new Error('unexpected user update');
    account.projectNotifications = { ...(account.projectNotifications ?? {}), push: update.$set['projectNotifications.push'] };
    return { matchedCount: 1, modifiedCount: 1 };
  },
};

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let app: Express;
let resetAllRateLimiters: () => void;

const load = async (flag: 'true' | 'false') => {
  vi.resetModules();
  process.env.JWT_SECRET = SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = flag;
  delete process.env.TRUST_PROXY_HOPS;
  delete process.env.MCP_ENABLED;
  vi.doMock('../src/models/Project.model', () => ({ default: ProjectDouble }));
  vi.doMock('../src/models/ProjectMember.model', () => ({ default: ProjectMemberDouble }));
  vi.doMock('../src/models/ProjectInvite.model', () => ({ default: ProjectInviteDouble }));
  vi.doMock('../src/models/ProjectTask.model', () => ({ default: ProjectTaskDouble }));
  vi.doMock('../src/models/TaskAssignment.model', () => ({ default: TaskAssignmentDouble }));
  vi.doMock('../src/models/ProjectActivity.model', () => ({ default: ProjectActivityDouble }));
  vi.doMock('../src/models/User.model', () => ({ default: userDouble }));
  for (const model of ['Task', 'CompletionRecord', 'DayHistory']) vi.doMock(`../src/models/${model}.model`, () => ({ default: {} }));
  const loaded = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  const mongoose = (await import('mongoose')).default;
  vi.spyOn(mongoose, 'startSession').mockImplementation(startSessionDouble as never);
  resetAllRateLimiters = (await import('../src/middleware/rateLimit.js')).resetAllRateLimiters;
  return loaded;
};

beforeAll(async () => {
  app = await load('true');
});
afterAll(() => {
  vi.resetModules();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

let me: Row;
let other: Row;
beforeEach(() => {
  resetStore();
  resetTaskStore();
  resetAllRateLimiters();
  accounts.clear();
  writes.length = 0;
  me = addUser('Me');
  other = addUser('Other');
  accounts.set(me._id, { _id: me._id, tokenVersion: 0 });
  accounts.set(other._id, { _id: other._id, tokenVersion: 0 });
});

const sign = (user: Row) => jwt.sign({ userId: user._id, email: user.email, name: user.name, tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const get = (user: Row = me, query = '') => request(app).get(`/api/me/notifications${query}`).set({ Authorization: `Bearer ${sign(user)}` });
const put = (body: unknown, user: Row = me, query = '') => request(app).put(`/api/me/notifications${query}`).set({ Authorization: `Bearer ${sign(user)}` }).send(body as object);

describe('GET /api/me/notifications', () => {
  it('defaults to push OFF: a preference that was never set reads false (no migration, nobody is enrolled by a deploy)', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ push: false });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('reads the stored value for the token user only', async () => {
    accounts.get(me._id)!.projectNotifications = { push: true };
    expect((await get(me)).body).toEqual({ push: true });
    expect((await get(other)).body).toEqual({ push: false });
  });

  it('only a literal true counts as on', async () => {
    for (const stored of [false, 'true', 1, null]) {
      accounts.get(me._id)!.projectNotifications = { push: stored };
      expect((await get()).body).toEqual({ push: false });
    }
  });

  it('takes no query parameters', async () => {
    const res = await get(me, '?userId=' + other._id);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/query/i);
  });

  it('requires a signed-in user', async () => {
    expect((await request(app).get('/api/me/notifications')).status).toBe(401);
    expect((await request(app).get('/api/me/notifications').set({ Authorization: 'Bearer nonsense' })).status).toBe(401);
  });
});

describe('PUT /api/me/notifications', () => {
  it('turns it on and off, answers with the stored value, and writes exactly that one field of the token user', async () => {
    let res = await put({ push: true });
    expect([res.status, res.body]).toEqual([200, { push: true }]);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(writes).toEqual([{ filter: { _id: me._id }, update: { $set: { 'projectNotifications.push': true } } }]);
    expect((await get()).body).toEqual({ push: true });
    res = await put({ push: false });
    expect([res.status, res.body]).toEqual([200, { push: false }]);
    expect((await get()).body).toEqual({ push: false });
    expect(accounts.get(other._id)!.projectNotifications).toBeUndefined();
  });

  it('is idempotent', async () => {
    await put({ push: true });
    expect((await put({ push: true })).body).toEqual({ push: true });
  });

  it.each([
    ['an empty body', {}],
    ['an unknown key', { push: true, extra: 1 }],
    ['an email control (email is P8d)', { push: true, email: true }],
    ['only an email control', { email: true }],
    ['push as a string', { push: 'true' }],
    ['push as a number', { push: 1 }],
    ['push as null', { push: null }],
    ['an array', [true]],
    ['a nested object', { projectNotifications: { push: true } }],
    ['a user id', { push: true, userId: 'u0000000000000000000000x' }],
  ])('refuses %s with 400 and writes nothing', async (_name, body) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(writes).toEqual([]);
  });

  it('refuses a body that is not JSON-object shaped, and a missing body', async () => {
    expect((await request(app).put('/api/me/notifications').set({ Authorization: `Bearer ${sign(me)}` })).status).toBe(400);
    expect((await put('true')).status).toBe(400);
    expect(writes).toEqual([]);
  });

  it('takes no query parameters and never lets a request pick the account', async () => {
    expect((await put({ push: true }, me, `?userId=${other._id}`)).status).toBe(400);
    expect(writes).toEqual([]);
  });

  it('requires a signed-in user and an existing account', async () => {
    expect((await request(app).put('/api/me/notifications').send({ push: true })).status).toBe(401);
    accounts.delete(me._id);
    expect((await put({ push: true })).status).toBe(401);
  });

  it('is rate limited per user: other accounts are not affected', async () => {
    let limited = 0;
    for (let i = 0; i < 40; i += 1) if ((await get(me)).status === 429) limited += 1;
    expect(limited).toBeGreaterThan(0);
    expect((await get(other)).status).toBe(200);
  });
});

describe('with PROJECTS_ENABLED off', () => {
  it('the routes do not exist: the standard 404 and no preference is read or written', async () => {
    const off = await load('false');
    const token = { Authorization: `Bearer ${sign(me)}` };
    expect((await request(off).get('/api/me/notifications').set(token)).status).toBe(404);
    expect((await request(off).put('/api/me/notifications').set(token).send({ push: true })).status).toBe(404);
    expect(writes).toEqual([]);
    app = await load('true');
  });
});
