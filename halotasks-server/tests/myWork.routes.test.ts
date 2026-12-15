import { readFileSync } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addMember, addProject, addUser, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, store, UserDouble, type Row } from './helpers/projectDoubles';
import { activityLog, addAssignment, addTask, assignmentStore, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P7a: GET /api/me/work against the REAL app (flag on, requireAuth, controller, services) with strict in-memory models. The
// doubles show the contract and the rules; they CANNOT prove the index or the plan: tests/myWork.realmongo.test.ts is the gate
// for that (CI only). tests/contracts/meWork.json is the canonical contract the P7b client will read.

const contract = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'meWork.json'), 'utf8')) as {
  urls: { work: string };
  operations: { work: { method: string; queryKeys: string[] } };
  response: { keys: string[] };
  item: { keys: string[]; statuses: string[]; priorities: string[] };
  bounds: { assignmentReadCap: number; resultCap: number };
  queryMessage: string;
};

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let app: Express;
let resetAllRateLimiters: () => void;
let work: typeof import('../src/utils/myWork');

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
  work = await import('../src/utils/myWork.js');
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

const sign = (user: Row) => jwt.sign({ userId: user._id, email: user.email, name: user.name, tv: user.tokenVersion }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const get = (user: Row, query = '') => request(app).get(`${contract.urls.work}${query}`).set({ Authorization: `Bearer ${sign(user)}` });
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** A viewer, a project they belong to, and a helper that adds an open task assigned to them. */
const world = () => {
  const owner = addUser('Owner');
  const me = addUser('Me');
  const project = addProject(owner, { name: 'Apollo' });
  const membership = addMember(project, me, 'member');
  const assign = (extra: Row = {}, row: Row = {}, target: Row = project, who: Row = me) => {
    const task = addTask(target._id, owner._id, { title: 'T', ...extra });
    const assignment = addAssignment(target._id, task._id, who._id, row);
    return { task, assignment };
  };
  return { owner, me, project, membership, assign };
};

describe('the canonical contract: tests/contracts/meWork.json', () => {
  it('the contract constants are the server constants', () => {
    expect([contract.bounds.assignmentReadCap, contract.bounds.resultCap]).toEqual([work.MY_WORK_ASSIGNMENT_READ_CAP, work.MY_WORK_RESULT_CAP]);
    expect(contract.queryMessage).toBe(work.MY_WORK_QUERY_MESSAGE);
    expect(contract.operations.work).toEqual({ method: 'GET', queryKeys: [], bodyKeys: [] });
  });

  it('an empty answer is exactly { work: [], truncated: false }', async () => {
    const w = world();
    const res = await get(w.me);
    expect([res.status, res.body]).toEqual([200, { work: [], truncated: false }]);
    expect(Object.keys(res.body).sort()).toEqual(contract.response.keys);
  });

  it('an item has exactly the contract keys and nothing of other people, the description or tags', async () => {
    const w = world();
    const { task } = w.assign({ title: 'Write', priority: 'high', description: 'secret words', tags: ['x'], dueDate: day('2026-12-24'), dueTime: '17:30' }, { status: 'doing' });
    const res = await get(w.me);
    expect(res.status).toBe(200);
    expect(res.body.work).toEqual([{
      taskId: task._id, projectId: w.project._id, projectName: 'Apollo', title: 'Write', priority: 'high',
      dueDate: '2026-12-24T00:00:00.000Z', dueTime: '17:30', myStatus: 'doing',
    }]);
    expect(Object.keys(res.body.work[0]).sort()).toEqual(contract.item.keys);
    expect(contract.item.statuses).toContain(res.body.work[0].myStatus);
    expect(contract.item.priorities).toContain(res.body.work[0].priority);
    expect(JSON.stringify(res.body)).not.toMatch(/secret words|@|createdBy|rev|assignedBy/);
  });

  it('an undated task has null day and time', async () => {
    const w = world();
    w.assign();
    expect((await get(w.me)).body.work[0]).toMatchObject({ dueDate: null, dueTime: null, myStatus: 'todo' });
  });
});

describe('inclusion (D8.2)', () => {
  it('the viewer\'s open assignment, todo and doing, is listed', async () => {
    const w = world();
    w.assign({ title: 'A' });
    w.assign({ title: 'B' }, { status: 'doing' });
    expect((await get(w.me)).body.work.map((i: Row) => i.title).sort()).toEqual(['A', 'B']);
  });

  it.each<[string, (w: ReturnType<typeof world>) => void]>([
    ['a done assignment', (w) => { w.assign({}, { status: 'done', doneAt: new Date() }); }],
    ['a removed assignment', (w) => { w.assign({}, { removedAt: new Date() }); }],
    ['a closed task', (w) => { w.assign({ status: 'closed' }); }],
    ['a deleted task', (w) => { w.assign({ deletedAt: new Date() }); }],
    ['an archived project', (w) => { w.assign(); w.project.status = 'archived'; }],
    ['a project the viewer left', (w) => { w.assign(); w.membership.status = 'left'; }],
    ['a project the viewer was removed from', (w) => { w.assign(); w.membership.status = 'removed'; }],
    ['another member\'s assignment', (w) => { const other = addUser('Other'); addMember(w.project, other, 'member'); w.assign({}, {}, w.project, other); }],
    ['a project the viewer never belonged to', (w) => { const stranger = addProject(addUser('S')); w.assign({}, {}, stranger); }],
    ['an assignment whose row names another project than its task', (w) => { const task = addTask(w.project._id, w.owner._id); const other = addProject(w.owner); addAssignment(other._id, task._id, w.me._id); }],
    ['an assignment of a task that no longer exists', (w) => { addAssignment(w.project._id, 'f'.repeat(24), w.me._id); }],
  ])('not listed: %s', async (_name, arrange) => {
    const w = world();
    arrange(w);
    const res = await get(w.me);
    expect([res.status, res.body]).toEqual([200, { work: [], truncated: false }]);
  });

  it('membership is read now: a removal takes effect on the next request with the same token, and a return brings it back', async () => {
    const w = world();
    w.assign();
    expect((await get(w.me)).body.work).toHaveLength(1);
    w.membership.status = 'removed';
    expect((await get(w.me)).body.work).toHaveLength(0);
    w.membership.status = 'active';
    expect((await get(w.me)).body.work).toHaveLength(1);
  });

  it('archive and unarchive move tasks out of and back into My Work; the project name is the current one', async () => {
    const w = world();
    w.assign();
    w.project.status = 'archived';
    expect((await get(w.me)).body.work).toEqual([]);
    w.project.status = 'active';
    w.project.name = 'Renamed';
    expect((await get(w.me)).body.work[0].projectName).toBe('Renamed');
  });

  it('several projects at once, each with its own name', async () => {
    const w = world();
    const second = addProject(w.owner, { name: 'Zeus' });
    addMember(second, w.me, 'member');
    w.assign({ title: 'one' });
    w.assign({ title: 'two' }, {}, second);
    const items = (await get(w.me)).body.work as Row[];
    expect(items.map((i) => [i.title, i.projectName]).sort()).toEqual([['one', 'Apollo'], ['two', 'Zeus']]);
  });

  it('each viewer sees only their own', async () => {
    const w = world();
    const other = addUser('Other');
    addMember(w.project, other, 'member');
    w.assign({ title: 'mine' });
    w.assign({ title: 'theirs' }, {}, w.project, other);
    expect((await get(w.me)).body.work.map((i: Row) => i.title)).toEqual(['mine']);
    expect((await get(other)).body.work.map((i: Row) => i.title)).toEqual(['theirs']);
  });
});

describe('order (Q3): dated first, the day, timed before date-only, createdAt, id', () => {
  it('sorts as the contract says', async () => {
    const w = world();
    // created in this order so createdAt (the fixture clock) increases
    w.assign({ title: 'undated 1' });
    w.assign({ title: 'dec 25 date-only', dueDate: day('2026-12-25') });
    w.assign({ title: 'dec 24 10:00', dueDate: day('2026-12-24'), dueTime: '10:00' });
    w.assign({ title: 'dec 24 date-only', dueDate: day('2026-12-24') });
    w.assign({ title: 'dec 24 09:00', dueDate: day('2026-12-24'), dueTime: '09:00' });
    w.assign({ title: 'dec 24 09:00 later', dueDate: day('2026-12-24'), dueTime: '09:00' });
    w.assign({ title: 'undated 2' });
    const titles = (await get(w.me)).body.work.map((i: Row) => i.title);
    expect(titles).toEqual(['dec 24 09:00', 'dec 24 09:00 later', 'dec 24 10:00', 'dec 24 date-only', 'dec 25 date-only', 'undated 1', 'undated 2']);
  });

  it('ties on day and time go by createdAt, and only then by id (a higher id created earlier comes first)', async () => {
    const w = world();
    w.assign({ title: 'created later, lower id', dueDate: day('2026-12-24'), createdAt: new Date(Date.UTC(2026, 6, 2)) });
    w.assign({ title: 'created earlier, higher id', dueDate: day('2026-12-24'), createdAt: new Date(Date.UTC(2026, 6, 1)) });
    expect((await get(w.me)).body.work.map((i: Row) => i.title)).toEqual(['created earlier, higher id', 'created later, lower id']);
  });

  it('compareWork is a total order: ties on everything fall to the id', () => {
    const item = { taskId: 'x', projectId: 'p', projectName: 'P', title: 't', priority: 'low', dueDate: null, dueTime: null, myStatus: 'todo' as const };
    expect(work.compareWork({ item, createdAt: 1, id: 'a' }, { item, createdAt: 1, id: 'b' })).toBeLessThan(0);
    expect(work.compareWork({ item, createdAt: 1, id: 'b' }, { item, createdAt: 1, id: 'a' })).toBeGreaterThan(0);
    expect(work.compareWork({ item, createdAt: 1, id: 'a' }, { item, createdAt: 1, id: 'a' })).toBe(0);
  });

  it('the day is read as the stored calendar day whatever TZ the server runs in', async () => {
    const original = process.env.TZ;
    try {
      for (const zone of ['Pacific/Honolulu', 'Asia/Kolkata', 'Pacific/Kiritimati']) {
        process.env.TZ = zone;
        resetTaskStore();
        resetStore();
        const w = world();
        w.assign({ dueDate: day('2026-12-24'), dueTime: '23:30' });
        expect((await get(w.me)).body.work[0]).toMatchObject({ dueDate: '2026-12-24T00:00:00.000Z', dueTime: '23:30' });
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });
});

describe('bounds (Q5)', () => {
  it('more than 200 eligible items: 200 in order, truncated true', async () => {
    const w = world();
    for (let i = 0; i < 201; i += 1) w.assign({ title: `T${String(i).padStart(3, '0')}`, dueDate: day('2026-12-24'), dueTime: `${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}` });
    const res = await get(w.me);
    expect(res.body.work).toHaveLength(200);
    expect(res.body.truncated).toBe(true);
    expect(res.body.work[0].title).toBe('T000');
    expect(res.body.work[199].title).toBe('T199');
  });

  it('exactly 200 eligible items: complete, truncated false', async () => {
    const w = world();
    for (let i = 0; i < 200; i += 1) w.assign({ title: `T${i}` });
    const res = await get(w.me);
    expect([res.body.work.length, res.body.truncated]).toEqual([200, false]);
  });

  it('assignment rows: 1,000 is complete; the 1,001st (by project, then id) is not read and says so', async () => {
    const w = world();
    // 1,000 assignments of tasks that are NOT eligible (closed): none listed, nothing dropped, truncated false
    for (let i = 0; i < 1000; i += 1) w.assign({ status: 'closed' });
    expect((await get(w.me)).body).toEqual({ work: [], truncated: false });
    // one more row: truncated, and the extra (last by id) one is not looked at
    const extra = w.assign({ title: 'beyond the cap' });
    const res = await get(w.me);
    expect(res.body.truncated).toBe(true);
    expect(res.body.work).toEqual([]);
    expect(extra.assignment._id > assignmentStore.assignments[0]._id).toBe(true);
  });

  it('todo and doing rows count together toward the cap, and done rows not at all', async () => {
    const w = world();
    // 1,000 open rows (alternating todo/doing, tasks closed so nothing lists) with 700 done rows mixed in: complete
    for (let i = 0; i < 1000; i += 1) {
      w.assign({ status: 'closed' }, { status: i % 2 === 0 ? 'todo' : 'doing' });
      if (i % 3 === 0) w.assign({ status: 'closed' }, { status: 'done' });
    }
    for (let i = 0; i < 366; i += 1) w.assign({ status: 'closed' }, { status: 'done' });
    expect((await get(w.me)).body).toEqual({ work: [], truncated: false });
    // the 1,001st open row, of either status, makes it truncated
    w.assign({ status: 'closed' }, { status: 'doing' });
    expect((await get(w.me)).body.truncated).toBe(true);
  });

  it('the read merges todo and doing in (projectId, _id) order: the last row by id is the one dropped, whatever its status', async () => {
    const w = world();
    // 1,001 open rows alternating todo/doing; the LAST by id (a todo) is the only eligible task. Read in status order it would
    // be among the first 1,000 of "all todo, then all doing"; read by id it is the 1,001st and is not looked at.
    for (let i = 0; i < 1000; i += 1) w.assign({ status: 'closed' }, { status: i % 2 === 0 ? 'todo' : 'doing' });
    w.assign({ title: 'last by id' }, { status: 'todo' });
    const res = await get(w.me);
    expect([res.body.work, res.body.truncated]).toEqual([[], true]);
  });

  it('the reader returns at most `limit` rows, the first by (projectId, _id) across both statuses', async () => {
    const w = world();
    const made = Array.from({ length: 10 }, (_v, i) => w.assign({}, { status: i % 2 === 0 ? 'todo' : 'doing' }).assignment._id);
    w.assign({}, { status: 'done' });
    const reads = await import('../src/services/projectAssignmentReads.js');
    const rows = await reads.loadMyOpenAssignments(w.me._id, [w.project._id], 5);
    expect(rows.map((row: Row) => String(row._id))).toEqual(made.slice(0, 5));
    expect((await reads.loadMyOpenAssignments(w.me._id, [w.project._id], 100)).map((row: Row) => String(row._id))).toEqual(made);
  });

  it('the selection of the first 1,000 is by (projectId, _id), not by arrival order', async () => {
    const w = world();
    const later = addProject(w.owner, { name: 'Later' });
    addMember(later, w.me, 'member');
    // the project with the LOWER id is read first even though its rows were added last
    const [low, high] = [w.project, later].sort((a, b) => (a._id < b._id ? -1 : 1));
    for (let i = 0; i < 1000; i += 1) w.assign({ status: 'closed' }, {}, high);
    w.assign({ title: 'in the low project' }, {}, low);
    const res = await get(w.me);
    expect(res.body.truncated).toBe(true);
    expect(res.body.work.map((i: Row) => i.title)).toEqual(['in the low project']);
  });
});

describe('a row and its task must agree on the project', () => {
  it('a row naming project A whose task is in project B (both the viewer\'s) lists nothing', async () => {
    const w = world();
    const b = addProject(w.owner, { name: 'Beta' });
    addMember(b, w.me, 'member');
    const task = addTask(b._id, w.owner._id, { title: 'in Beta' });
    addAssignment(w.project._id, task._id, w.me._id, {});
    expect((await get(w.me)).body.work).toEqual([]);
    // and a row naming a project of the viewer whose task is in a project they are not in
    const c = addProject(w.owner, { name: 'Gamma' });
    const stray = addTask(c._id, w.owner._id, { title: 'in Gamma' });
    addAssignment(w.project._id, stray._id, w.me._id, {});
    expect((await get(w.me)).body.work).toEqual([]);
  });
});

describe('the route', () => {
  it('any query parameter is 400 with the pinned message and reads nothing', async () => {
    const w = world();
    w.assign();
    for (const query of ['?limit=5', '?a=1&b=2', '?userId=x', '?x']) {
      taskStore.calls.length = 0;
      const res = await get(w.me, query);
      expect([res.status, res.body]).toEqual([400, { message: contract.queryMessage }]);
      expect(taskStore.calls).toEqual([]);
    }
    expect((await get(w.me, '?')).status).toBe(200); // an empty query string is no parameter
  });

  it('401 without a token, with a bad token and with a revoked session; nothing is read', async () => {
    const w = world();
    w.assign();
    expect((await request(app).get(contract.urls.work)).status).toBe(401);
    expect((await request(app).get(contract.urls.work).set({ Authorization: 'Bearer nope' })).status).toBe(401);
    const token = sign(w.me);
    w.me.tokenVersion = 1;
    const revoked = await request(app).get(contract.urls.work).set({ Authorization: `Bearer ${token}` });
    expect(revoked.status).toBe(401);
    expect(taskStore.calls.filter((c) => /find/.test(c))).toEqual([]);
  });

  it('other methods are not routes', async () => {
    const w = world();
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      const res = await request(app)[method](contract.urls.work).set({ Authorization: `Bearer ${sign(w.me)}` });
      expect(res.status).toBe(404);
    }
  });

  it('a pure read: no store of any kind changes and nothing is written or recorded', async () => {
    const w = world();
    w.assign({ dueDate: day('2026-12-24') });
    const snapshot = () => JSON.stringify([store.users, store.projects, store.members, store.invites, taskStore.tasks, assignmentStore.assignments, activityLog.rows]);
    const before = snapshot();
    taskStore.calls.length = 0;
    await get(w.me);
    await get(w.me);
    expect(snapshot()).toBe(before);
    expect(taskStore.calls.filter((c) => !/\.find$/.test(c))).toEqual([]);
    expect(store.transactions).toEqual([]);
  });
});
