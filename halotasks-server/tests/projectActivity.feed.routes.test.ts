import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMember, addProject, addUser, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, store, UserDouble, type Row,
} from './helpers/projectDoubles';
import { activityLog, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';
import contract from './contracts/projectActivity.json';
import * as feedUtils from '../src/utils/projectActivityFeed'; // pure: no models

// P6d: GET /api/projects/:projectId/activity against the REAL app with strict in-memory models: the contract file, keyset paging,
// query validation, access, purity (a read changes nothing and drains nothing), privacy of what an entry carries. What the doubles
// cannot show (the index serving the sort, the $or keyset condition on a real collection, ObjectId casting of projectId):
// tests/projectActivity.feed.realmongo.test.ts (CI only).

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let app: Express;
let resetAllRateLimiters: () => void;
let outbox: typeof import('../src/services/projectActivityOutbox');
let limits: typeof import('../src/config/projectLimits');

beforeAll(async () => {
  vi.resetModules();
  process.env.JWT_SECRET = SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  delete process.env.TRUST_PROXY_HOPS;
  delete process.env.MCP_ENABLED;
  vi.doMock('../src/models/Project.model', () => ({ default: ProjectDouble }));
  vi.doMock('../src/models/ProjectMember.model', () => ({ default: ProjectMemberDouble }));
  vi.doMock('../src/models/ProjectInvite.model', () => ({ default: ProjectInviteDouble }));
  vi.doMock('../src/models/ProjectTask.model', () => ({ default: ProjectTaskDouble }));
  vi.doMock('../src/models/TaskAssignment.model', () => ({ default: TaskAssignmentDouble }));
  vi.doMock('../src/models/ProjectActivity.model', () => ({ default: ProjectActivityDouble }));
  vi.doMock('../src/models/User.model', () => ({ default: UserDouble }));
  for (const model of ['Task', 'CompletionRecord', 'DayHistory']) vi.doMock(`../src/models/${model}.model`, () => ({ default: {} }));
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  const mongoose = (await import('mongoose')).default;
  vi.spyOn(mongoose, 'startSession').mockImplementation(startSessionDouble as never);
  resetAllRateLimiters = (await import('../src/middleware/rateLimit.js')).resetAllRateLimiters;
  outbox = await import('../src/services/projectActivityOutbox.js');
  limits = await import('../src/config/projectLimits.js');
});

afterAll(() => {
  vi.resetModules();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

beforeEach(() => {
  resetStore();
  resetTaskStore();
  resetAllRateLimiters();
});
const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

const sign = (user: Row) => jwt.sign({ userId: user._id, email: user.email, name: user.name, tv: user.tokenVersion }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, url: string, user: Row, body?: object) => {
  const test = request(app)[method](url).set({ Authorization: `Bearer ${sign(user)}` });
  return body === undefined ? test : test.send(body);
};
let counter = 0;
const mid = () => `m-${String((counter += 1)).padStart(8, '0')}`;

const world = () => {
  const owner = addUser('Owner');
  const project = addProject(owner);
  const a = addUser('Ann');
  addMember(project, a, 'member');
  const base = `/api/projects/${project._id}/tasks`;
  return { owner, a, project, base };
};
type World = ReturnType<typeof world>;
const make = async (w: World, title = 'Write the report') => (await call('post', w.base, w.owner, { mutationId: mid(), title })).body.task as Row;
const feed = () => activityLog.rows.map((row) => row.type);
const hostOf = (task: Row) => taskStore.tasks.find((t) => t._id === task.id)!;
const pendingOf = (task: Row) => (hostOf(task).outbox ?? []) as Row[];
const crash = () => {
  const spy = vi.spyOn(outbox.activityStore, 'insert').mockRejectedValue(new Error('projection down'));
  spies.push(spy);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  spies.push(vi.mocked(console.error) as never);
  return spy;
};


const ORIGINAL_BASE = process.env.APP_BASE_URL;
beforeAll(async () => {
  process.env.APP_BASE_URL = 'http://localhost:5173';
  (await import('../src/services/emailService.js')).setEmailService({ isConfigured: () => true, send: async () => ({ status: 'sent', provider: 'smtp' }) });
});
afterAll(() => {
  if (ORIGINAL_BASE === undefined) delete process.env.APP_BASE_URL;
  else process.env.APP_BASE_URL = ORIGINAL_BASE;
});

const ID = (n: number) => n.toString(16).padStart(24, '0');
const url = (w: { project: Row }, query = '') => `/api/projects/${w.project._id}/activity${query}`;
const get = (w: { project: Row }, user: Row, query = '') => call('get', url(w, query), user);
/** Puts one entry straight into the feed (the projector already ran): the feed is a read of what is there. */
const put = (projectId: unknown, n: number, at: number, extra: Row = {}) =>
  activityLog.rows.push({ eventId: ID(n), projectId, type: 'task.edited', at: new Date(at), actorId: 'actor-1', actorName: 'Ann', data: { title: `T${n}`, fields: ['title'] }, ...extra });
const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);

describe('the canonical contract: tests/contracts/projectActivity.json', () => {
  it('the contract constants are the server constants', async () => {
    const { ACTIVITY_TYPES } = await import('../src/utils/projectActivityTypes.js');
    expect(contract.types).toEqual([...ACTIVITY_TYPES]);
    expect([contract.paging.defaultLimit, contract.paging.maxLimit]).toEqual([feedUtils.ACTIVITY_PAGE_DEFAULT, feedUtils.ACTIVITY_PAGE_MAX]);
    expect(contract.operations.feed.queryKeys).toEqual(['limit', 'before']);
  });

  it('an empty feed is exactly { activity: [], nextCursor: null }', async () => {
    const w = world();
    const res = await get(w, w.owner);
    expect([res.status, res.body]).toEqual([200, { activity: [], nextCursor: null }]);
    expect(Object.keys(res.body).sort()).toEqual([...contract.response.keys].sort());
  });

  it('every kind of entry the server really produces has exactly the keys the contract says, and its data keys', async () => {
    const w = world();
    const task = await make(w, 'Write the report');
    await call('patch', `${w.base}/${task.id}`, w.owner, { mutationId: mid(), title: 'Write the final report' });
    await call('put', `${w.base}/${task.id}/assignees/${w.a._id}`, w.owner);
    await call('patch', `${w.base}/${task.id}/assignees/${w.a._id}`, w.a, { status: 'doing' });
    await call('delete', `${w.base}/${task.id}/assignees/${w.a._id}`, w.owner);
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    await call('post', `${w.base}/${task.id}/reopen`, w.owner, { mutationId: mid() });
    await call('post', `${w.base}/${task.id}/delete`, w.owner, { mutationId: mid() });
    await call('post', `${w.base}/${task.id}/restore`, w.owner, { mutationId: mid() });
    await call('patch', `/api/projects/${w.project._id}`, w.owner, { name: 'Renamed' });
    await call('post', `/api/projects/${w.project._id}/archive`, w.owner);
    await call('post', `/api/projects/${w.project._id}/unarchive`, w.owner);
    await call('post', `/api/projects/${w.project._id}/invitations`, w.owner, { email: 'new@x.test' });
    const res = await get(w, w.owner, '?limit=50');
    expect(res.status).toBe(200);
    const seen = new Set<string>();
    for (const entry of res.body.activity as Row[]) {
      const keys = Object.keys(entry).sort();
      expect(keys.filter((k) => !contract.entry.optionalKeys.includes(k))).toEqual([...contract.entry.keys].sort());
      expect(keys.every((k) => [...contract.entry.keys, ...contract.entry.optionalKeys].includes(k))).toBe(true);
      expect(Object.keys(entry.actor as Row).sort()).toEqual([...contract.entry.personKeys].sort());
      if (entry.target) expect(Object.keys(entry.target as Row).sort()).toEqual([...contract.entry.personKeys].sort());
      expect(entry.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(typeof entry.data).toBe('object');
      expect(Object.keys(entry.data as Row).sort()).toEqual([...(contract.dataByType as Record<string, { keys: string[] }>)[entry.type as string].keys].sort());
      seen.add(entry.type as string);
    }
    expect([...seen].sort()).toEqual(['assignment.status', 'invite.sent', 'project.archived', 'project.unarchived', 'project.updated', 'task.assigned', 'task.closed', 'task.created', 'task.deleted', 'task.edited', 'task.reopened', 'task.restored', 'task.unassigned'].sort());
  });

  it('entries carry names as recorded, the target of an assignment, the task id, and never a description or an address', async () => {
    const w = world();
    const task = (await call('post', w.base, w.owner, { mutationId: mid(), title: 'Plan', description: 'SECRET-DESCRIPTION-TEXT' })).body.task as Row;
    await call('patch', `${w.base}/${task.id}`, w.owner, { mutationId: mid(), description: 'SECRET-NEW-DESCRIPTION' });
    await call('put', `${w.base}/${task.id}/assignees/${w.a._id}`, w.owner);
    await call('post', `/api/projects/${w.project._id}/invitations`, w.owner, { email: 'private.person@x.test' });
    const res = await get(w, w.owner, '?limit=50');
    const text = JSON.stringify(res.body);
    expect(text).not.toMatch(/SECRET|private\.person|@x\.test/);
    const assigned = (res.body.activity as Row[]).find((e) => e.type === 'task.assigned')!;
    expect(assigned).toMatchObject({ actor: { id: String(w.owner._id), name: 'Owner' }, target: { id: String(w.a._id), name: 'Ann' }, taskId: task.id });
    const edited = (res.body.activity as Row[]).find((e) => e.type === 'task.edited')!;
    expect(edited.data).toEqual({ title: 'Plan', fields: ['description'] });
    expect((res.body.activity as Row[]).find((e) => e.type === 'invite.sent')!.target).toBeUndefined();
  });

  it('a name that was empty when recorded (an account that no longer existed) is returned as an empty string', async () => {
    const w = world();
    put(w.project._id, 1, T0, { actorName: '' });
    const res = await get(w, w.owner);
    expect((res.body.activity[0] as Row).actor).toEqual({ id: 'actor-1', name: '' });
  });
});

describe('order and keyset paging', () => {
  it('newest first; entries with the same time come larger id first', async () => {
    const w = world();
    put(w.project._id, 1, T0);
    put(w.project._id, 2, T0 + 1000);
    put(w.project._id, 3, T0 + 1000);
    put(w.project._id, 4, T0 + 500);
    const res = await get(w, w.owner);
    expect((res.body.activity as Row[]).map((e) => e.id)).toEqual([ID(3), ID(2), ID(4), ID(1)]);
  });

  it('walks every entry exactly once, in order, whatever the page size, and a page ending at the oldest has no cursor', async () => {
    const w = world();
    for (let i = 1; i <= 7; i += 1) put(w.project._id, i, T0 + Math.floor(i / 2) * 1000); // pairs share a time
    const all = (await get(w, w.owner, '?limit=50')).body.activity.map((e: Row) => e.id);
    expect(all.length).toBe(7);
    for (const size of [1, 2, 3, 6, 7, 8]) {
      const got: string[] = [];
      let cursor: string | null = null;
      for (let pages = 0; pages < 20; pages += 1) {
        const res: Awaited<ReturnType<typeof get>> = await get(w, w.owner, `?limit=${size}${cursor ? `&before=${cursor}` : ''}`);
        expect(res.status).toBe(200);
        expect(res.body.activity.length).toBeLessThanOrEqual(size);
        got.push(...res.body.activity.map((e: Row) => e.id));
        cursor = res.body.nextCursor;
        if (cursor === null) break;
        expect(res.body.activity.length).toBe(size);
      }
      expect(got).toEqual(all);
    }
    const exact = await get(w, w.owner, '?limit=7');
    expect(exact.body.nextCursor).toBeNull(); // exactly the oldest: nothing after it
    expect((await get(w, w.owner, '?limit=6')).body.nextCursor).toEqual(expect.any(String));
  });

  it('entries recorded while a client pages never shift or repeat a page', async () => {
    const w = world();
    for (let i = 1; i <= 6; i += 1) put(w.project._id, i, T0 + i * 1000);
    const first = await get(w, w.owner, '?limit=3');
    expect(first.body.activity.map((e: Row) => e.id)).toEqual([ID(6), ID(5), ID(4)]);
    put(w.project._id, 7, T0 + 9000);
    put(w.project._id, 8, T0 + 9500);
    const second = await get(w, w.owner, `?limit=3&before=${first.body.nextCursor}`);
    expect(second.body.activity.map((e: Row) => e.id)).toEqual([ID(3), ID(2), ID(1)]);
    expect(second.body.nextCursor).toBeNull();
  });

  it('defaults to 30 and caps at 50', async () => {
    const w = world();
    for (let i = 1; i <= 60; i += 1) put(w.project._id, i, T0 + i);
    expect((await get(w, w.owner)).body.activity.length).toBe(30);
    expect((await get(w, w.owner, '?limit=50')).body.activity.length).toBe(50);
    expect((await get(w, w.owner, '?limit=1')).body.activity.length).toBe(1);
  });

  it("another project's entries never appear, even with this project's cursor", async () => {
    const w = world();
    const other = addProject(addUser('Other owner'));
    for (let i = 1; i <= 4; i += 1) {
      put(w.project._id, i, T0 + i * 1000);
      put(other._id, i + 10, T0 + i * 1000 + 500);
    }
    const first = await get(w, w.owner, '?limit=2');
    const second = await get(w, w.owner, `?limit=10&before=${first.body.nextCursor}`);
    const ids = [...first.body.activity, ...second.body.activity].map((e: Row) => e.id);
    expect(ids).toEqual([ID(4), ID(3), ID(2), ID(1)]);
  });
});

describe('query validation: 400 with a message, nothing read', () => {
  it.each([
    ['?limit=0'], ['?limit=51'], ['?limit=-1'], ['?limit=1.5'], ['?limit='], ['?limit=abc'], ['?limit=1e1'], ['?limit=0x10'], ['?limit=%2B5'], ['?limit=0005'.replace('0005', '1000')],
    ['?limit=1&limit=2'], ['?limit[]=1'], ['?limit[a]=1'],
    ['?page=2'], ['?status=open'], ['?before=&limit=1'], ['?before=garbage'], ['?before=not*base64'], ['?before[]=x'],
    [`?before=${Buffer.from('nope', 'utf8').toString('base64url')}`],
    [`?before=${Buffer.from(`${T0}.zzzzzzzzzzzzzzzzzzzzzzzz`, 'utf8').toString('base64url')}`],
    [`?before=${Buffer.from(`-5.${ID(1)}`, 'utf8').toString('base64url')}`],
    [`?before=${Buffer.from(`99999999999999999.${ID(1)}`, 'utf8').toString('base64url')}`],
    [`?before=${Buffer.from(`${T0}.${ID(10).toUpperCase()}`, 'utf8').toString('base64url')}`],
    [`?before=${feedUtils.encodeCursor(new Date(T0), ID(1))}=`],
    [`?before=${'A'.repeat(100)}`],
  ])('%s', async (query) => {
    const w = world();
    put(w.project._id, 1, T0);
    const res = await get(w, w.owner, query);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ message: expect.any(String) });
  });

  it('a cursor this server issued is accepted; one with a leading zero in the time (an alternative spelling) is not', async () => {
    const w = world();
    put(w.project._id, 1, T0);
    const good = feedUtils.encodeCursor(new Date(T0 + 1), ID(9));
    expect((await get(w, w.owner, `?before=${good}`)).status).toBe(200);
    const padded = Buffer.from(`0${T0 + 1}.${ID(9)}`, 'utf8').toString('base64url');
    expect((await get(w, w.owner, `?before=${padded}`)).status).toBe(400);
  });

  it('cursor round trip and rejection of every altered form', () => {
    const at = new Date(T0 + 123);
    const raw = feedUtils.encodeCursor(at, ID(255));
    expect(feedUtils.decodeCursor(raw)).toEqual({ at, eventId: ID(255) });
    expect(feedUtils.decodeCursor(`${raw}x`)).toBeNull();
    expect(feedUtils.decodeCursor(raw.slice(1))).toBeNull();
    expect(feedUtils.decodeCursor('')).toBeNull();
    expect(feedUtils.decodeCursor(Buffer.from(`${T0}.${ID(1)} `, 'utf8').toString('base64url'))).toBeNull();
    expect(feedUtils.parseActivityQuery({})).toEqual({ ok: true, value: { limit: 30, before: null } });
    expect(feedUtils.parseActivityQuery({ limit: '50' })).toMatchObject({ ok: true, value: { limit: 50 } });
  });
});

describe('access', () => {
  it('anonymous: 401; a non-member, a former member (left or removed) and an unknown project: the same 404', async () => {
    const w = world();
    put(w.project._id, 1, T0);
    expect((await request(app).get(url(w))).status).toBe(401);
    const stranger = addUser('Stranger');
    const body404 = (await get(w, stranger)).body;
    expect((await get(w, stranger)).status).toBe(404);
    for (const status of ['left', 'removed'] as const) {
      const gone = addUser(`Gone ${status}`);
      addMember(w.project, gone, 'member', status);
      const res = await get(w, gone);
      expect([res.status, res.body]).toEqual([404, body404]);
    }
    const missing = await call('get', `/api/projects/${ID(999)}/activity`, w.owner);
    expect([missing.status, missing.body]).toEqual([404, body404]);
    const malformed = await call('get', '/api/projects/not-an-id/activity', w.owner);
    expect([malformed.status, malformed.body]).toEqual([404, body404]);
  });

  it('a member and the Owner can read it, while the project is active and while it is archived', async () => {
    const w = world();
    put(w.project._id, 1, T0);
    for (const user of [w.owner, w.a]) expect((await get(w, user)).status).toBe(200);
    w.project.status = 'archived';
    for (const user of [w.owner, w.a]) {
      const res = await get(w, user);
      expect([res.status, res.body.activity.length]).toEqual([200, 1]);
    }
  });

  it('a project that is not mine never shows its feed to me: I get the 404, not its entries', async () => {
    const mine = world();
    const theirs = addProject(addUser('Their owner'));
    put(theirs._id, 1, T0);
    const res = await call('get', `/api/projects/${theirs._id}/activity`, mine.owner);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(ID(1));
  });
});

describe('a read is only a read', () => {
  it('writes nothing, drains nothing and changes no row', async () => {
    const w = world();
    const task = await make(w);
    // An event that is still in the outbox (the projection was down): the feed must NOT drain it.
    const spy = vi.spyOn(outbox.activityStore, 'insert').mockRejectedValue(new Error('down'));
    spies.push(spy, vi.spyOn(console, 'error').mockImplementation(() => undefined));
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    spy.mockRestore();
    const pending = () => JSON.stringify((taskStore.tasks.find((t) => t._id === task.id)!.outbox ?? []));
    const before = JSON.stringify([store.projects, store.members, store.invites, taskStore.tasks, activityLog.rows]);
    const pendingBefore = pending();
    expect(JSON.parse(pendingBefore).length).toBe(1);
    taskStore.calls.length = 0;
    const res = await get(w, w.owner, '?limit=50');
    expect(res.status).toBe(200);
    expect(res.body.activity.map((e: Row) => e.type)).toEqual(['task.created']); // the closed entry is not in the feed yet
    expect(JSON.stringify([store.projects, store.members, store.invites, taskStore.tasks, activityLog.rows])).toBe(before);
    expect(pending()).toBe(pendingBefore);
    expect(taskStore.calls.filter((c) => !/\.find$|\.findOne$|\.countDocuments$/.test(c))).toEqual([]);
  });

  it('the feed route reads only ProjectActivity (structure of the call log)', async () => {
    const w = world();
    put(w.project._id, 1, T0);
    taskStore.calls.length = 0;
    await get(w, w.owner);
    expect(taskStore.calls.filter((c) => c.startsWith('ProjectActivity.'))).toEqual(['ProjectActivity.find']);
    expect(taskStore.calls.filter((c) => /^(ProjectTask|TaskAssignment)\./.test(c))).toEqual([]);
  });

  it('a change appears in the feed in the request that made it (the inline drain), with the right actor', async () => {
    const w = world();
    expect((await get(w, w.owner)).body.activity).toEqual([]);
    await make(w, 'First');
    const res = await get(w, w.a); // a member reads what the Owner did
    expect(res.body.activity).toHaveLength(1);
    expect(res.body.activity[0]).toMatchObject({ type: 'task.created', actor: { name: 'Owner' }, data: { title: 'First' } });
  });
});
