import { readFileSync } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMember, addProject, addUser, nextId, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, store, UserDouble, type Row,
} from './helpers/projectDoubles';
import { addTask, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P5a: /api/projects/:projectId/tasks against the REAL app (flag on, requireAuth, limiters, middleware, controller, service)
// with strict in-memory models. The doubles show the contract and the rules; they CANNOT prove conditional-write, unique-index
// or concurrency behaviour: tests/projectTasks.realmongo.test.ts is the gate for that (CI only).

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let app: Express;
let resetAllRateLimiters: () => void;
let limits: typeof import('../src/config/projectLimits');
let rateLimits: typeof import('../src/config/rateLimits');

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
  limits = await import('../src/config/projectLimits.js');
  rateLimits = await import('../src/config/rateLimits.js');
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

const world = (extra: Row = {}) => {
  const owner = addUser('Owner');
  const project = addProject(owner, extra);
  const member = addUser('Member');
  addMember(project, member, 'member');
  return { owner, member, project, base: `/api/projects/${project._id}/tasks` };
};
let counter = 0;
const mid = (label = 'm') => `${label}-${String((counter += 1)).padStart(8, '0')}`;
const TASK_KEYS = ['assignees', 'closedAt', 'closedBy', 'createdAt', 'createdBy', 'deletedAt', 'deletedBy', 'description', 'dueDate', 'dueTime', 'id', 'priority', 'projectId', 'status', 'tags', 'title', 'updatedAt'];
const taskWrites = () => taskStore.calls.filter((c) => c === 'ProjectTask.create' || c === 'ProjectTask.findOneAndUpdate');
const create = async (w: ReturnType<typeof world>, user: Row, body: Row = {}) => call('post', w.base, user, { mutationId: mid('create'), title: 'A task', ...body });

describe('create', () => {
  it('201 with the exact task shape; creator and project come from the token and the URL; defaults applied', async () => {
    const w = world();
    const res = await create(w, w.member, { title: '  Write spec  ', description: ' d ', tags: [' a ', 'b'] });
    expect(res.status).toBe(201);
    expect(Object.keys(res.body)).toEqual(['task']);
    expect(Object.keys(res.body.task).sort()).toEqual(TASK_KEYS);
    expect(res.body.task).toMatchObject({
      title: 'Write spec', description: 'd', priority: 'medium', tags: ['a', 'b'], status: 'open', dueDate: null, dueTime: null,
      closedAt: null, closedBy: null, deletedAt: null, deletedBy: null, createdBy: w.member._id, projectId: w.project._id,
    });
    expect(taskStore.tasks).toHaveLength(1);
    expect(taskStore.tasks[0].userId).toBeUndefined();
    expect(taskStore.tasks[0].rev).toBe(0);
    expect(JSON.stringify(res.body)).not.toMatch(/appliedMutations|createFp|createMutationId|"rev"/);
  });

  it('is strict: unknown keys, a missing or malformed mutationId, and invalid fields are 400 and write nothing', async () => {
    const w = world();
    const bad: Array<[Row, RegExp]> = [
      [{ status: 'closed' }, /^Only mutationId, title/],
      [{ createdBy: w.owner._id }, /^Only /],
      [{ rev: 5 }, /^Only /],
      [{ subtasks: [] }, /^Only /],
      [{ startTime: '2026-01-01T10:00:00Z' }, /^Only /],
      [{ mutationId: undefined }, /mutationId is required/],
      [{ mutationId: 'short' }, /mutationId is required/],
      [{ mutationId: 'has space in it' }, /mutationId is required/],
      [{ title: undefined }, /title is required/],
      [{ title: '   ' }, /title must be a non-empty string/],
      [{ title: 'x'.repeat(201) }, /at most 200/],
      [{ description: 3 }, /description must be a string/],
      [{ priority: 'urgent' }, /priority must be one of/],
      [{ tags: 'a' }, /tags must be an array/],
      [{ tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }, /more than 20/],
      [{ dueDate: 'banana' }, /dueDate must be a calendar date in YYYY-MM-DD form/],
      [{ dueDate: '2026-02-30' }, /calendar date/],
      [{ dueDate: '2026-12-01T23:00:00-05:00' }, /calendar date/],
      [{ dueDate: '2026-12-01T00:00:00.000Z' }, /calendar date/],
      [{ dueDate: 20261201 }, /calendar date/],
      [{ dueTime: '25:00', dueDate: '2026-12-01' }, /HH:mm/],
      [{ dueTime: '17:30' }, /dueTime requires a dueDate/],
    ];
    for (const [patch, message] of bad) {
      const res = await call('post', w.base, w.owner, { mutationId: mid(), title: 'ok', ...patch });
      expect([res.status, res.body.message]).toEqual([400, expect.stringMatching(message)]);
    }
    expect((await call('post', w.base, w.owner, [] as unknown as object)).status).toBe(400);
    expect(taskWrites()).toEqual([]);
  });

  it('a due date and a floating due time are stored and returned exactly as validated', async () => {
    const w = world();
    const res = await create(w, w.owner, { dueDate: '2026-12-01', dueTime: '17:30' });
    expect(res.status).toBe(201);
    expect(res.body.task.dueDate).toBe('2026-12-01T00:00:00.000Z');
    expect(res.body.task.dueTime).toBe('17:30');
  });

  it('a retry with the same mutationId and payload is a 200 replay of the same task, with no second write', async () => {
    const w = world();
    const body = { mutationId: mid('create'), title: 'Once', tags: ['x'] };
    const first = await call('post', w.base, w.owner, body);
    const writes = taskWrites().length;
    const second = await call('post', w.base, w.owner, { tags: ['x'], title: 'Once', mutationId: body.mutationId });
    expect([first.status, second.status]).toEqual([201, 200]);
    expect(second.body.task.id).toBe(first.body.task.id);
    expect(taskStore.tasks).toHaveLength(1);
    expect(taskWrites()).toHaveLength(writes);
  });

  it('the same id with another payload is 409 MUTATION_ID_REUSED; another member may use the same id for their own task', async () => {
    const w = world();
    const id = mid('create');
    expect((await call('post', w.base, w.owner, { mutationId: id, title: 'One' })).status).toBe(201);
    const reuse = await call('post', w.base, w.owner, { mutationId: id, title: 'Two' });
    expect([reuse.status, reuse.body.code]).toEqual([409, 'MUTATION_ID_REUSED']);
    expect((await call('post', w.base, w.member, { mutationId: id, title: 'One' })).status).toBe(201);
    expect(taskStore.tasks).toHaveLength(2);
  });

  it('two creates racing on the unique index: the loser answers with the winner’s task (200)', async () => {
    const w = world();
    const id = mid('create');
    const seed = await call('post', w.base, w.owner, { mutationId: id, title: 'Race' });
    const [winner] = taskStore.tasks.splice(0); // forget it: the next create "does not see" it...
    let inserted = false;
    taskStore.hooks.afterRead = () => {
      if (!inserted) {
        inserted = true;
        taskStore.tasks.push(winner); // ...until another request lands it between the read and the insert
      }
    };
    const res = await call('post', w.base, w.owner, { mutationId: id, title: 'Race' });
    expect([res.status, res.body.task.id]).toEqual([200, seed.body.task.id]);
    expect(taskStore.tasks).toHaveLength(1);
  });

  it('the limit counts OPEN tasks only: 499 open plus any number of closed or deleted ones still allows one more, then not another', async () => {
    const w = world();
    for (let i = 0; i < limits.MAX_OPEN_PROJECT_TASKS - 1; i += 1) addTask(w.project._id, w.owner._id);
    for (let i = 0; i < 10; i += 1) addTask(w.project._id, w.owner._id, { status: 'closed' });
    for (let i = 0; i < 10; i += 1) addTask(w.project._id, w.owner._id, { deletedAt: new Date() });
    expect((await create(w, w.member)).status).toBe(201);
    expect((await create(w, w.member)).status).toBe(409);
  });

  it(`refuses the ${500}th+1 open task with 409 PROJECT_TASK_LIMIT_REACHED; closed and deleted tasks do not count`, async () => {
    const w = world();
    for (let i = 0; i < limits.MAX_OPEN_PROJECT_TASKS; i += 1) addTask(w.project._id, w.owner._id);
    addTask(w.project._id, w.owner._id, { status: 'closed' });
    addTask(w.project._id, w.owner._id, { deletedAt: new Date() });
    const res = await create(w, w.member);
    expect([res.status, res.body.code]).toEqual([409, 'PROJECT_TASK_LIMIT_REACHED']);
    // a replay of an earlier create still answers
    taskStore.tasks.pop();
    taskStore.tasks.pop();
    taskStore.tasks.pop();
    expect((await create(w, w.member)).status).toBe(201);
  });
});

describe('lists, and reading one task', () => {
  it('open: newest first, only open and not deleted, with a version; closed and deleted tasks are not in it', async () => {
    const w = world();
    const a = (await create(w, w.owner, { title: 'A' })).body.task;
    const b = (await create(w, w.owner, { title: 'B' })).body.task;
    const closed = (await create(w, w.owner, { title: 'C' })).body.task;
    const gone = (await create(w, w.owner, { title: 'D' })).body.task;
    await call('post', `${w.base}/${closed.id}/close`, w.owner, { mutationId: mid() });
    await call('post', `${w.base}/${gone.id}/delete`, w.owner, { mutationId: mid() });
    const res = await call('get', w.base, w.member);
    expect(res.status).toBe(200);
    expect(res.body.tasks.map((t: Row) => t.title)).toEqual(['B', 'A']);
    expect(res.body.tasks.map((t: Row) => t.id)).toEqual([b.id, a.id]);
    expect(res.body.version).toMatch(/^2\.\d+\.\d+\.\d+\.\d+\.\d+$/);
  });

  it('closed and deleted lists are paged; the deleted list is Owner only (403 for a member)', async () => {
    const w = world();
    for (let i = 0; i < 3; i += 1) addTask(w.project._id, w.owner._id, { status: 'closed', title: `C${i}` });
    for (let i = 0; i < 2; i += 1) addTask(w.project._id, w.owner._id, { deletedAt: new Date(), title: `D${i}` });
    const page = await call('get', `${w.base}?status=closed&limit=2&page=2`, w.member);
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ page: 2, limit: 2, total: 3, hasMore: false });
    expect(page.body.tasks).toHaveLength(1);
    const deleted = await call('get', `${w.base}?status=deleted`, w.owner);
    expect(deleted.body.tasks).toHaveLength(2);
    expect(deleted.body.tasks.every((t: Row) => t.deletedAt !== null)).toBe(true);
    const refused = await call('get', `${w.base}?status=deleted`, w.member);
    expect([refused.status, refused.body.code]).toEqual([403, 'FORBIDDEN']);
  });

  it('query validation: unknown keys, bad status, known with a non-open list, paging the open list, bad page', async () => {
    const w = world();
    for (const query of ['?foo=1', '?status=all', '?known=1.0.0.0&status=closed', '?known=bad token', '?page=2', '?status=closed&page=0', '?status=closed&limit=x']) {
      expect((await call('get', `${w.base}${query}`, w.owner)).status).toBe(400);
    }
  });

  it('?known=<version> answers {unchanged, version} while nothing changed, and the full list after a change', async () => {
    const w = world();
    await create(w, w.owner);
    const first = await call('get', w.base, w.owner);
    const same = await call('get', `${w.base}?known=${first.body.version}`, w.owner);
    expect(same.body).toEqual({ unchanged: true, version: first.body.version });
    await create(w, w.owner, { title: 'Another' });
    const after = await call('get', `${w.base}?known=${first.body.version}`, w.owner);
    expect(after.body.unchanged).toBeUndefined();
    expect(after.body.tasks).toHaveLength(2);
    expect(after.body.version).not.toBe(first.body.version);
  });

  it('GET one: the task; 404 for a malformed id, an unknown id, and a task of ANOTHER project; a deleted one only for the Owner', async () => {
    const w = world();
    const other = world();
    const mine = (await create(w, w.owner)).body.task;
    const theirs = addTask(other.project._id, other.owner._id);
    expect((await call('get', `${w.base}/${mine.id}`, w.member)).body.task.id).toBe(mine.id);
    for (const id of ['abc', nextId(), theirs._id]) {
      const res = await call('get', `${w.base}/${id}`, w.owner);
      expect([res.status, res.body]).toEqual([404, { message: 'Task not found' }]);
    }
    // an undecodable segment fails in the router, before any route: the router's existing 404 (utils in project.routes.ts)
    expect((await call('get', `${w.base}/%ff`, w.owner)).status).toBe(404);
    await call('post', `${w.base}/${mine.id}/delete`, w.member, { mutationId: mid() });
    expect((await call('get', `${w.base}/${mine.id}`, w.member)).status).toBe(404);
    expect((await call('get', `${w.base}/${mine.id}`, w.owner)).body.task.deletedAt).not.toBeNull();
  });
});

describe('edit (PATCH)', () => {
  const made = async (extra: Row = {}) => {
    const w = world();
    const task = (await create(w, w.owner, { title: 'Old', ...extra })).body.task;
    return { w, task, url: `${w.base}/${task.id}` };
  };

  it('changes only what is sent, stamps the marker with the actor in the same write, and bumps rev once', async () => {
    const { w, task, url } = await made({ description: 'keep', dueDate: '2026-12-01', dueTime: '09:00' });
    const id = mid('edit');
    const res = await call('patch', url, w.member, { mutationId: id, title: 'New', priority: 'high', tags: ['t'] });
    expect(res.status).toBe(200);
    expect(res.body.task).toMatchObject({ id: task.id, title: 'New', priority: 'high', tags: ['t'], description: 'keep', dueTime: '09:00' });
    const row = taskStore.tasks[0];
    expect(row.rev).toBe(1);
    expect(row.appliedMutations).toEqual([{ id, fp: expect.any(String), by: w.member._id }]);
    expect(JSON.stringify(res.body)).not.toMatch(/appliedMutations/);
  });

  it('is strict: no mutationId, nothing to change, unknown keys, status, a due time with no date', async () => {
    const { w, url } = await made();
    const cases: Array<[Row, RegExp]> = [
      [{ title: 'x' }, /mutationId is required/],
      [{ mutationId: mid() }, /Provide at least one of/],
      [{ mutationId: mid(), status: 'closed', title: 'x' }, /^Only mutationId, base, title/],
      [{ mutationId: mid(), dueTime: '10:00' }, /dueTime requires a dueDate/],
      [{ mutationId: mid(), title: 'x', base: [] }, /base must be an object/],
      [{ mutationId: mid(), title: 'x', base: { status: 'open' } }, /base.status is not a field that can be checked/],
      [{ mutationId: mid(), title: 'x', base: { priority: 'low' } }, /base.priority is given but the edit does not change priority/],
    ];
    for (const [body, message] of cases) {
      const res = await call('patch', url, w.owner, body);
      expect([res.status, res.body.message]).toEqual([400, expect.stringMatching(message)]);
    }
    expect(taskWrites()).toHaveLength(1); // the create only
  });

  it('clearing the due date clears the due time with it; a time may be set against the stored date; closed tasks stay editable', async () => {
    const { w, url } = await made({ dueDate: '2026-12-01', dueTime: '09:00' });
    const t = await call('patch', url, w.owner, { mutationId: mid(), dueTime: '10:15' });
    expect(t.body.task.dueTime).toBe('10:15');
    const cleared = await call('patch', url, w.owner, { mutationId: mid(), dueDate: null });
    expect([cleared.body.task.dueDate, cleared.body.task.dueTime]).toEqual([null, null]);
    await call('post', `${url}/close`, w.owner, { mutationId: mid() });
    const closed = await call('patch', url, w.member, { mutationId: mid(), title: 'Still editable' });
    expect([closed.status, closed.body.task.status, closed.body.task.title]).toEqual([200, 'closed', 'Still editable']);
  });

  it('a time set against a stored date that is removed before the write is 409 TASK_DUE_DATE_REMOVED', async () => {
    const { w, url } = await made({ dueDate: '2026-12-01' });
    taskStore.hooks.beforeWrite = () => {
      taskStore.hooks.beforeWrite = null;
      delete taskStore.tasks[0].dueDate;
    };
    const res = await call('patch', url, w.owner, { mutationId: mid(), dueTime: '10:00' });
    expect([res.status, res.body.code]).toEqual([409, 'TASK_DUE_DATE_REMOVED']);
    expect(taskStore.tasks[0].dueTime).toBeUndefined();
  });

  it('replay: the same mutation again is 200 with the current task and no write; a different change under the same id is 409', async () => {
    const { w, url } = await made();
    const body = { mutationId: mid('edit'), title: 'Once' };
    expect((await call('patch', url, w.owner, body)).status).toBe(200);
    const writes = taskWrites().length;
    const replay = await call('patch', url, w.owner, body);
    expect([replay.status, replay.body.task.title]).toEqual([200, 'Once']);
    expect(taskWrites()).toHaveLength(writes);
    expect(taskStore.tasks[0].rev).toBe(1);
    const reuse = await call('patch', url, w.owner, { ...body, title: 'Twice' });
    expect([reuse.status, reuse.body.code]).toEqual([409, 'MUTATION_ID_REUSED']);
  });

  it('the marker window keeps the last 50 mutations', async () => {
    const { w, url } = await made();
    for (let i = 0; i < limits.PROJECT_TASK_MARKER_WINDOW + 5; i += 1) await call('patch', url, w.owner, { mutationId: `edit-${String(i).padStart(4, '0')}`, title: `T${i}` });
    const ids = taskStore.tasks[0].appliedMutations.map((m: Row) => m.id);
    expect(ids).toHaveLength(limits.PROJECT_TASK_MARKER_WINDOW);
    expect(ids[0]).toBe('edit-0005');
  });

  it('markers are scoped to (id, actor): another member using the same id is NOT a replay, whatever the payload', async () => {
    const { w, url } = await made();
    const id = mid('edit');
    expect((await call('patch', url, w.owner, { mutationId: id, title: 'From owner' })).status).toBe(200);
    const same = await call('patch', url, w.member, { mutationId: id, title: 'From owner' });
    expect([same.status, same.body.task.title]).toEqual([200, 'From owner']);
    expect(taskStore.tasks[0].rev).toBe(2); // B's identical mutation was applied, not swallowed as A's replay
    const different = await call('patch', url, w.member, { mutationId: mid('other'), title: 'x' }); // unrelated id
    expect(different.status).toBe(200);
    await call('patch', url, w.owner, { mutationId: mid('mine'), title: 'a' });
    const theirsSameId = await call('patch', url, w.member, { mutationId: taskStore.tasks[0].appliedMutations.at(-1).id, title: 'b' });
    expect(theirsSameId.status).toBe(200); // same id as the owner's last mutation, different payload: no MUTATION_ID_REUSED for another actor
    expect(taskStore.tasks[0].appliedMutations.map((m: Row) => String(m.by))).toContain(w.member._id);
    // the same actor reusing the id with a different payload is still refused
    const reuse = await call('patch', url, w.owner, { mutationId: id, title: 'Different' });
    expect([reuse.status, reuse.body.code]).toEqual([409, 'MUTATION_ID_REUSED']);
  });

  it('the same id from two members on close and reopen applies independently; each actor’s own retry is still a replay', async () => {
    const { w, url } = await made();
    const id = mid('shared');
    expect((await call('post', `${url}/close`, w.owner, { mutationId: id })).body.task.status).toBe('closed');
    expect((await call('post', `${url}/reopen`, w.member, { mutationId: id })).body.task.status).toBe('open'); // not a 409, not a replay
    expect(taskStore.tasks[0].rev).toBe(2);
    expect((await call('post', `${url}/reopen`, w.member, { mutationId: id })).body.task.status).toBe('open'); // member's own retry: replay
    expect((await call('post', `${url}/close`, w.owner, { mutationId: id })).body.task.status).toBe('open'); // owner's own retry: replay, no re-close
    expect(taskStore.tasks[0].rev).toBe(2);
    const sameActorOtherOp = await call('post', `${url}/reopen`, w.owner, { mutationId: id });
    expect([sameActorOtherOp.status, sameActorOtherOp.body.code]).toEqual([409, 'MUTATION_ID_REUSED']);
  });

  describe('dueDate is a calendar day', () => {
    it('only a real YYYY-MM-DD is accepted, and it is stored and returned as that day at 00:00:00.000Z', async () => {
      const { w, url } = await made();
      const ok = await call('patch', url, w.owner, { mutationId: mid(), dueDate: '2028-02-29' });
      expect([ok.status, ok.body.task.dueDate]).toEqual([200, '2028-02-29T00:00:00.000Z']);
      expect(taskStore.tasks[0].dueDate.toISOString()).toBe('2028-02-29T00:00:00.000Z');
      for (const bad of ['2027-02-29', '2026-13-01', '2026-1-1', '2026-12-01T10:00:00Z', '2026-12-01T00:00:00.000Z', ' 2026-12-01', 1, {}]) {
        const res = await call('patch', url, w.owner, { mutationId: mid(), dueDate: bad });
        expect([bad, res.status]).toEqual([bad, 400]);
      }
      expect(taskStore.tasks[0].dueDate.toISOString()).toBe('2028-02-29T00:00:00.000Z');
    });

    it('base may echo the canonical instant the server returned, and normalizes to the same day', async () => {
      const { w, url } = await made({ dueDate: '2026-12-01' });
      const read = (await call('get', url, w.owner)).body.task;
      expect(read.dueDate).toBe('2026-12-01T00:00:00.000Z');
      const ok = await call('patch', url, w.member, { mutationId: mid(), dueDate: '2026-12-05', base: { dueDate: read.dueDate } });
      expect([ok.status, ok.body.task.dueDate]).toEqual([200, '2026-12-05T00:00:00.000Z']);
      const stale = await call('patch', url, w.owner, { mutationId: mid(), dueDate: '2026-12-09', base: { dueDate: '2026-12-01T00:00:00.000Z' } });
      expect([stale.status, stale.body.code]).toEqual([409, 'TASK_FIELD_CONFLICT']);
      expect((await call('patch', url, w.owner, { mutationId: mid(), dueDate: '2026-12-09', base: { dueDate: '2026-12-01T05:00:00.000Z' } })).status).toBe(400);
    });
  });

  describe('#62 base', () => {
    it('stored == base: applied; stored == requested: applied (no-op field); different fields never conflict', async () => {
      const { w, url } = await made({ description: 'd0' });
      expect((await call('patch', url, w.owner, { mutationId: mid(), title: 'Mine', base: { title: 'Old' } })).status).toBe(200);
      expect((await call('patch', url, w.member, { mutationId: mid(), description: 'd1', base: { description: 'd0' } })).status).toBe(200);
      expect((await call('patch', url, w.member, { mutationId: mid(), title: 'Mine', base: { title: 'Elsewhere' } })).status).toBe(200);
      expect(taskStore.tasks[0]).toMatchObject({ title: 'Mine', description: 'd1' });
    });

    it('stored differs from base and from requested: 409 TASK_FIELD_CONFLICT lists the field, writes nothing, leaves no marker', async () => {
      const { w, url } = await made();
      await call('patch', url, w.owner, { mutationId: mid(), title: 'Theirs' });
      const rev = taskStore.tasks[0].rev;
      const markers = taskStore.tasks[0].appliedMutations.length;
      const res = await call('patch', url, w.member, { mutationId: mid(), title: 'Mine', priority: 'high', base: { title: 'Old', priority: 'medium' } });
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({ code: 'TASK_FIELD_CONFLICT', conflicts: [{ field: 'title', base: 'Old', requested: 'Mine', current: 'Theirs' }], task: { title: 'Theirs' } });
      expect(taskStore.tasks[0].priority).toBe('medium'); // the WHOLE edit wrote nothing
      expect([taskStore.tasks[0].rev, taskStore.tasks[0].appliedMutations.length]).toEqual([rev, markers]);
    });

    it('a pinned field changed between the read and the write: the edit is judged again (conflict), and a task that keeps changing is 503 TASK_BUSY', async () => {
      const { w, url } = await made();
      let flips = 0;
      taskStore.hooks.beforeWrite = () => {
        if (flips === 0) taskStore.tasks[0].title = 'Raced';
        flips += 1;
      };
      const conflict = await call('patch', url, w.member, { mutationId: mid(), title: 'Mine', base: { title: 'Old' } });
      expect([conflict.status, conflict.body.code]).toEqual([409, 'TASK_FIELD_CONFLICT']);
      expect(flips).toBe(1);

      // the title keeps flipping between the expected value and the wanted one: never a conflict, but the pin never holds
      let n = 0;
      taskStore.hooks.beforeWrite = () => {
        n += 1;
        taskStore.tasks[0].title = taskStore.tasks[0].title === 'Old2' ? 'Mine' : 'Old2';
      };
      taskStore.tasks[0].title = 'Old2';
      const busy = await call('patch', url, w.member, { mutationId: mid(), title: 'Mine', base: { title: 'Old2' } });
      expect([busy.status, busy.body.code]).toEqual([503, 'TASK_BUSY']);
      expect(n).toBe(limits.PROJECT_TASK_MAX_BASE_ATTEMPTS);
    });
  });
});

describe('close and reopen (compare-and-set on status)', () => {
  const made = async () => {
    const w = world();
    const task = (await create(w, w.owner)).body.task;
    return { w, task, url: `${w.base}/${task.id}` };
  };

  it('close sets status, closedAt and closedBy; reopen clears them; each bumps rev once and carries the marker', async () => {
    const { w, url } = await made();
    const closed = await call('post', `${url}/close`, w.member, { mutationId: mid('close') });
    expect(closed.status).toBe(200);
    expect(closed.body.task).toMatchObject({ status: 'closed', closedBy: w.member._id });
    expect(closed.body.task.closedAt).not.toBeNull();
    expect(taskStore.tasks[0].rev).toBe(1);
    const reopened = await call('post', `${url}/reopen`, w.owner, { mutationId: mid('reopen') });
    expect(reopened.body.task).toMatchObject({ status: 'open', closedAt: null, closedBy: null });
    expect([taskStore.tasks[0].rev, taskStore.tasks[0].appliedMutations]).toEqual([2, [expect.objectContaining({ by: w.member._id }), expect.objectContaining({ by: w.owner._id })]]);
  });

  it('already in the wanted state: 200, no business field changes, and the no-op IS recorded (marker + rev)', async () => {
    const { w, url } = await made();
    await call('post', `${url}/close`, w.owner, { mutationId: mid() });
    const closedAt = taskStore.tasks[0].closedAt;
    const id = mid('close');
    const again = await call('post', `${url}/close`, w.member, { mutationId: id });
    expect([again.status, again.body.task.status, again.body.task.closedBy]).toEqual([200, 'closed', w.owner._id]); // not re-stamped by the member
    expect(taskStore.tasks[0].closedAt).toBe(closedAt);
    expect(taskStore.tasks[0].rev).toBe(2);
    expect(taskStore.tasks[0].appliedMutations.at(-1)).toMatchObject({ id, by: w.member._id });
    await call('post', `${url}/reopen`, w.owner, { mutationId: mid() });
    const open = await call('post', `${url}/reopen`, w.owner, { mutationId: mid() });
    expect([open.status, open.body.task.status]).toEqual([200, 'open']);
    expect(taskStore.tasks[0].rev).toBe(4);
  });

  it('delayed retry: a recorded no-op stays a replay after the state changes (close, reopen, restore)', async () => {
    const { w, url } = await made();
    // close no-op -> reopen -> retry the original close
    await call('post', `${url}/close`, w.owner, { mutationId: mid() });
    const closeId = mid('close');
    expect((await call('post', `${url}/close`, w.owner, { mutationId: closeId })).status).toBe(200); // no-op, recorded
    await call('post', `${url}/reopen`, w.member, { mutationId: mid() });
    const retry = await call('post', `${url}/close`, w.owner, { mutationId: closeId });
    expect([retry.status, retry.body.task.status]).toEqual([200, 'open']);
    expect(taskStore.tasks[0].status).toBe('open'); // the retry did NOT close the task again

    // reopen no-op -> close -> retry the original reopen
    const reopenId = mid('reopen');
    expect((await call('post', `${url}/reopen`, w.owner, { mutationId: reopenId })).status).toBe(200); // already open: no-op, recorded
    await call('post', `${url}/close`, w.member, { mutationId: mid() });
    const retry2 = await call('post', `${url}/reopen`, w.owner, { mutationId: reopenId });
    expect([retry2.status, retry2.body.task.status]).toEqual([200, 'closed']);
    expect(taskStore.tasks[0].status).toBe('closed');

    // restore no-op -> delete again -> retry the original restore
    const restoreId = mid('restore');
    expect((await call('post', `${url}/restore`, w.owner, { mutationId: restoreId })).status).toBe(200); // not deleted: no-op, recorded
    await call('post', `${url}/delete`, w.member, { mutationId: mid() });
    const retry3 = await call('post', `${url}/restore`, w.owner, { mutationId: restoreId });
    expect(retry3.status).toBe(200);
    expect(taskStore.tasks[0].deletedAt).toBeDefined(); // still deleted: the retry did NOT restore it again
  });

  it('the write is conditional on the status it read: close vs reopen racing from the same state apply once', async () => {
    const { w, url } = await made();
    // another request closes the task between this request's read and its write
    taskStore.hooks.beforeWrite = (filter) => {
      expect(filter.status).toBe('open'); // the CAS condition is in the filter
      taskStore.hooks.beforeWrite = null;
      Object.assign(taskStore.tasks[0], { status: 'closed', rev: 1 });
    };
    const id = mid('close');
    const res = await call('post', `${url}/close`, w.owner, { mutationId: id });
    expect([res.status, res.body.task.status]).toEqual([200, 'closed']);
    // it did not close the task a second time: it re-read, saw the wanted state, and RECORDED itself as a no-op (marker + rev)
    expect(taskStore.tasks[0].rev).toBe(2);
    expect(taskStore.tasks[0].closedBy).toBeUndefined(); // the racing fixture never set it; this request did not stamp it
    expect(taskStore.tasks[0].appliedMutations).toEqual([expect.objectContaining({ id, by: w.owner._id })]);
    const retryAfterReopen = await call('post', `${url}/reopen`, w.owner, { mutationId: mid() });
    expect(retryAfterReopen.body.task.status).toBe('open');
    expect((await call('post', `${url}/close`, w.owner, { mutationId: id })).body.task.status).toBe('open'); // still a replay
  });

  it('replay is 200 with the current task and no write; the same id for another operation is 409', async () => {
    const { w, url } = await made();
    const id = mid('close');
    await call('post', `${url}/close`, w.owner, { mutationId: id });
    await call('post', `${url}/reopen`, w.owner, { mutationId: mid() });
    const writes = taskWrites().length;
    const replay = await call('post', `${url}/close`, w.owner, { mutationId: id });
    expect([replay.status, replay.body.task.status]).toEqual([200, 'open']); // the current state, not a second close
    expect(taskWrites()).toHaveLength(writes);
    const reuse = await call('post', `${url}/reopen`, w.owner, { mutationId: id });
    expect([reuse.status, reuse.body.code]).toEqual([409, 'MUTATION_ID_REUSED']);
  });

  it('strict body: only mutationId; reopen is refused at the open-task limit and closed tasks do not count', async () => {
    const { w, url } = await made();
    expect((await call('post', `${url}/close`, w.owner, { mutationId: mid(), status: 'open' })).status).toBe(400);
    expect((await call('post', `${url}/close`, w.owner, {})).status).toBe(400);
    await call('post', `${url}/close`, w.owner, { mutationId: mid() });
    for (let i = 0; i < limits.MAX_OPEN_PROJECT_TASKS; i += 1) addTask(w.project._id, w.owner._id);
    const res = await call('post', `${url}/reopen`, w.owner, { mutationId: mid() });
    expect([res.status, res.body.code]).toEqual([409, 'PROJECT_TASK_LIMIT_REACHED']);
    expect(taskStore.tasks[0].status).toBe('closed');
  });

  it('a deleted task cannot be closed or reopened (404)', async () => {
    const { w, url } = await made();
    await call('post', `${url}/delete`, w.owner, { mutationId: mid() });
    expect((await call('post', `${url}/close`, w.owner, { mutationId: mid() })).status).toBe(404);
    expect((await call('post', `${url}/reopen`, w.owner, { mutationId: mid() })).status).toBe(404);
  });
});

describe('delete and restore (soft)', () => {
  const made = async () => {
    const w = world();
    const task = (await create(w, w.owner)).body.task;
    return { w, task, url: `${w.base}/${task.id}` };
  };

  it('any member may delete: the row stays, marked with who and when; it leaves every list but the Owner’s deleted list', async () => {
    const { w, task, url } = await made();
    const res = await call('post', `${url}/delete`, w.member, { mutationId: mid('delete') });
    expect([res.status, res.body.task.deletedBy]).toEqual([200, w.member._id]);
    expect(taskStore.tasks).toHaveLength(1);
    expect((await call('get', w.base, w.owner)).body.tasks).toEqual([]);
    expect((await call('get', `${w.base}?status=deleted`, w.owner)).body.tasks.map((t: Row) => t.id)).toEqual([task.id]);
  });

  it('a deleted task is "not found" for edit and delete; a retry of the applied delete answers 200 with the deleted task', async () => {
    const { w, url } = await made();
    const id = mid('delete');
    await call('post', `${url}/delete`, w.owner, { mutationId: id });
    expect((await call('patch', url, w.owner, { mutationId: mid(), title: 'x' })).status).toBe(404);
    expect((await call('post', `${url}/delete`, w.member, { mutationId: mid() })).status).toBe(404);
    const replay = await call('post', `${url}/delete`, w.owner, { mutationId: id });
    expect([replay.status, replay.body.task.deletedAt === null]).toEqual([200, false]);
  });

  it('restore: Owner only (403 for a member, before anything is read); clears deletedAt and deletedBy; no-op if not deleted; replay-safe', async () => {
    const { w, url } = await made();
    await call('post', `${url}/delete`, w.member, { mutationId: mid() });
    const refused = await call('post', `${url}/restore`, w.member, { mutationId: mid() });
    expect([refused.status, refused.body.code]).toEqual([403, 'FORBIDDEN']);
    expect(taskStore.tasks[0].deletedAt).toBeDefined();
    const id = mid('restore');
    const restored = await call('post', `${url}/restore`, w.owner, { mutationId: id });
    expect([restored.status, restored.body.task.deletedAt, restored.body.task.deletedBy]).toEqual([200, null, null]);
    expect((await call('get', w.base, w.member)).body.tasks).toHaveLength(1);
    const writes = taskWrites().length;
    expect((await call('post', `${url}/restore`, w.owner, { mutationId: id })).status).toBe(200); // replay: nothing written
    expect(taskWrites()).toHaveLength(writes);
    expect((await call('post', `${url}/restore`, w.owner, { mutationId: mid() })).status).toBe(200); // not deleted: a recorded no-op
    expect(taskWrites()).toHaveLength(writes + 1);
  });

  it('restore is conditional on the deletion state it read: a no-op never records over a concurrent delete, and a real restore never over a concurrent restore', async () => {
    const { w, url } = await made();
    // not deleted when read (a no-op restore), deleted by another member before the write: the no-op must not be recorded as done
    taskStore.hooks.beforeWrite = (filter) => {
      expect(filter.deletedAt).toBeNull();
      taskStore.hooks.beforeWrite = null;
      Object.assign(taskStore.tasks[0], { deletedAt: new Date(), deletedBy: w.member._id, rev: 1 });
    };
    const id = mid('restore');
    const res = await call('post', `${url}/restore`, w.owner, { mutationId: id });
    expect([res.status, res.body.task.deletedAt]).toEqual([200, null]); // it re-read, saw the deletion and really restored
    expect(taskStore.tasks[0].deletedAt).toBeUndefined();
    expect(taskStore.tasks[0].appliedMutations).toEqual([expect.objectContaining({ id })]);

    // deleted when read, restored by another request before the write: this request records a no-op instead of restoring twice
    await call('post', `${url}/delete`, w.owner, { mutationId: mid() });
    taskStore.hooks.beforeWrite = (filter) => {
      expect(filter.deletedAt).toEqual({ $ne: null });
      taskStore.hooks.beforeWrite = null;
      delete taskStore.tasks[0].deletedAt;
      delete taskStore.tasks[0].deletedBy;
    };
    const rev = taskStore.tasks[0].rev;
    expect((await call('post', `${url}/restore`, w.owner, { mutationId: mid('restore') })).status).toBe(200);
    expect(taskStore.tasks[0].rev).toBe(rev + 1);
    expect(taskStore.tasks[0].deletedAt).toBeUndefined();
  });

  it('restoring an open task into a project already at the open-task limit is refused; a closed one is not', async () => {
    const { w, url } = await made();
    await call('post', `${url}/delete`, w.owner, { mutationId: mid() });
    for (let i = 0; i < limits.MAX_OPEN_PROJECT_TASKS; i += 1) addTask(w.project._id, w.owner._id);
    const res = await call('post', `${url}/restore`, w.owner, { mutationId: mid() });
    expect([res.status, res.body.code]).toEqual([409, 'PROJECT_TASK_LIMIT_REACHED']);
    taskStore.tasks[0].status = 'closed';
    expect((await call('post', `${url}/restore`, w.owner, { mutationId: mid() })).status).toBe(200);
  });
});

describe('isolation between projects', () => {
  it('a task id from another project (the caller is a member of both) is 404 on every task route, and nothing is written', async () => {
    const owner = addUser('Owner');
    const a = addProject(owner);
    const b = addProject(owner);
    const foreign = addTask(b._id, owner._id);
    const before = JSON.stringify(taskStore.tasks);
    const url = `/api/projects/${a._id}/tasks/${foreign._id}`;
    const attempts: Array<[Method, string, Row?]> = [
      ['get', url], ['patch', url, { mutationId: mid(), title: 'x' }], ['post', `${url}/close`, { mutationId: mid() }], ['post', `${url}/reopen`, { mutationId: mid() }],
      ['post', `${url}/delete`, { mutationId: mid() }], ['post', `${url}/restore`, { mutationId: mid() }],
    ];
    for (const [method, target, body] of attempts) {
      const res = await call(method, target, owner, body);
      expect([target, res.status, res.body]).toEqual([target, 404, { message: 'Task not found' }]);
    }
    expect(JSON.stringify(taskStore.tasks)).toBe(before);
    expect(taskWrites()).toEqual([]);
  });

  it('the write filter itself holds the project: a task id under another project’s id matches nothing and nothing is changed', async () => {
    const owner = addUser('Owner');
    const a = addProject(owner);
    const b = addProject(owner);
    const foreign = addTask(b._id, owner._id, { title: 'Theirs' });
    const { writeProjectTask } = await import('../src/services/projectTaskWrites.js');
    const hit = await writeProjectTask({ projectId: a._id, taskId: foreign._id, marker: { id: 'direct-0001', fp: 'f', by: owner._id }, set: { title: 'Hijacked' }, activity: null });
    expect(hit).toBeNull();
    expect([foreign.title, foreign.rev, foreign.appliedMutations]).toEqual(['Theirs', 0, undefined]);
    const own = await writeProjectTask({ projectId: b._id, taskId: foreign._id, marker: { id: 'direct-0001', fp: 'f', by: owner._id }, set: { title: 'Mine' }, activity: null });
    expect(own).toMatchObject({ title: 'Mine', rev: 1 });
  });

  it('lists show only their own project’s tasks', async () => {
    const owner = addUser('Owner');
    const a = addProject(owner);
    const b = addProject(owner);
    addTask(a._id, owner._id, { title: 'A1' });
    addTask(b._id, owner._id, { title: 'B1' });
    expect((await call('get', `/api/projects/${a._id}/tasks`, owner)).body.tasks.map((t: Row) => t.title)).toEqual(['A1']);
  });

  it('project data never touches the personal collections: the task models are not even loaded', () => {
    expect(store.calls.filter((c) => /^Task\./.test(c))).toEqual([]);
  });
});

describe('the version token (R2)', () => {
  const version = async (w: ReturnType<typeof world>) => (await call('get', w.base, w.owner)).body.version as string;

  it('every committed change moves it, even when EVERY write is stamped with the same millisecond; reads, replays and refused writes do not', async () => {
    const w = world();
    const frozen = new Date('2026-06-01T00:00:00.000Z');
    taskStore.stamp = () => frozen; // a clock that never moves: a token made from updatedAt could not tell these apart
    const seen: string[] = [await version(w)];
    const step = async (run: () => Promise<unknown>) => {
      await run();
      seen.push(await version(w));
    };
    const created = (await create(w, w.owner)).body.task;
    seen.push(await version(w));
    const url = `${w.base}/${created.id}`;
    await step(() => call('patch', url, w.owner, { mutationId: mid(), title: 'One' }));
    await step(() => call('patch', url, w.owner, { mutationId: mid(), title: 'Two' }));
    await step(() => call('post', `${url}/close`, w.owner, { mutationId: mid() }));
    await step(() => call('post', `${url}/reopen`, w.owner, { mutationId: mid() }));
    await step(() => call('post', `${url}/delete`, w.owner, { mutationId: mid() }));
    await step(() => call('post', `${url}/restore`, w.owner, { mutationId: mid() }));
    await step(() => create(w, w.member));
    expect(new Set(seen).size).toBe(seen.length);

    const stable = await version(w);
    const replayId = mid('edit');
    await call('patch', url, w.owner, { mutationId: replayId, title: 'Three' });
    const afterEdit = await version(w);
    await call('patch', url, w.owner, { mutationId: replayId, title: 'Three' }); // replay
    await call('patch', url, w.owner, { mutationId: mid(), title: '' }); // refused
    await call('post', `${url}/restore`, w.member, { mutationId: mid() }); // forbidden
    await call('get', `${w.base}?status=closed`, w.owner);
    await call('get', url, w.owner);
    expect(afterEdit).not.toBe(stable);
    expect(await version(w)).toBe(afterEdit);
    // a successful no-op is a recorded mutation (marker + rev), so it moves the token like any other write
    await call('post', `${url}/reopen`, w.owner, { mutationId: mid() }); // already open
    expect(await version(w)).not.toBe(afterEdit);
  });

  it('a membership change moves it (Project.membershipRevision is part of the token)', async () => {
    const w = world();
    const before = await version(w);
    w.project.membershipRevision = (w.project.membershipRevision ?? 0) + 1;
    expect(await version(w)).not.toBe(before);
  });

  it('is computed BEFORE the list is read, and the pre-read value is what is returned', async () => {
    const w = world();
    await create(w, w.owner, { title: 'Early' });
    const before = await version(w);
    // a write lands between the token and the list
    taskStore.hooks.afterAggregate = () => {
      taskStore.hooks.afterAggregate = null;
      addTask(w.project._id, w.owner._id, { title: 'Late', rev: 0 });
    };
    taskStore.calls.length = 0;
    const res = await call('get', w.base, w.owner);
    expect(taskStore.calls.filter((c) => c === 'ProjectTask.aggregate' || c === 'ProjectTask.find')).toEqual(['ProjectTask.aggregate', 'ProjectTask.find']);
    expect(res.body.version).toBe(before); // the older token...
    expect(res.body.tasks.map((t: Row) => t.title)).toContain('Late'); // ...with newer data: one harmless extra refetch
    const next = await call('get', `${w.base}?known=${res.body.version}`, w.owner);
    expect(next.body.unchanged).toBeUndefined(); // so the next poll does NOT say "unchanged"
  });
});

describe('rate limit (Q14)', () => {
  it('EVERY mutating task route has the limiter right after the permission check, and no read route has it', async () => {
    const { projectRouter } = (await import('../src/routes/project.routes.js')) as unknown as { projectRouter: { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> } }> } };
    const { projectTaskWriteLimiter } = await import('../src/middleware/rateLimiters.js');
    const routes = projectRouter.stack.flatMap((layer) => (layer.route && /\/tasks/.test(layer.route.path) ? [layer.route] : []));
    expect(routes).toHaveLength(11);
    for (const route of routes) {
      const writes = !route.methods.get;
      const handles = route.stack.map((entry) => entry.handle);
      expect([route.path, Object.keys(route.methods)[0], handles.indexOf(projectTaskWriteLimiter)]).toEqual([route.path, Object.keys(route.methods)[0], writes ? 1 : -1]);
    }
  });

  it('writes are limited per user after the permission check; reads are not; a non-member spends nothing', async () => {
    const w = world();
    const url = `${w.base}`;
    const max = rateLimits.RATE_LIMITS.projectTaskWriteUser.max;
    const stranger = addUser('Stranger');
    for (let i = 0; i < 3; i += 1) expect((await call('post', url, stranger, { mutationId: mid(), title: 'x' })).status).toBe(404);
    for (let i = 0; i < max; i += 1) expect((await call('post', url, w.owner, { mutationId: mid(), title: 'x' })).status).toBeLessThan(429);
    expect((await call('post', url, w.owner, { mutationId: mid(), title: 'x' })).status).toBe(429);
    expect((await call('get', url, w.owner)).status).toBe(200);
    expect((await call('post', url, w.member, { mutationId: mid(), title: 'x' })).status).toBe(201); // another user's budget
  });
});

describe('floating due times are never converted (R1)', () => {
  it('the same stored task is serialised identically under every TZ', async () => {
    const w = world();
    const task = (await create(w, w.owner, { dueDate: '2026-12-01', dueTime: '17:30' })).body.task;
    const original = process.env.TZ;
    const outputs: string[] = [];
    try {
      for (const tz of ['UTC', 'Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
        process.env.TZ = tz;
        const res = await call('get', `${w.base}/${task.id}`, w.owner);
        outputs.push(JSON.stringify({ d: res.body.task.dueDate, t: res.body.task.dueTime }));
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
    expect(new Set(outputs)).toEqual(new Set(['{"d":"2026-12-01T00:00:00.000Z","t":"17:30"}']));
  });
});

// tests/contracts/projectTasks.json is the canonical contract. Here the real app must produce it exactly; the P5c client will
// replay it through its real apiClient, and its production constants must equal the file.
describe('canonical contract: tests/contracts/projectTasks.json', () => {
  const canonical = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectTasks.json'), 'utf8'));
  const keys = (value: object) => Object.keys(value).sort();
  const sorted = (list: string[]) => [...list].sort();

  it('the constants the server uses equal the file', () => {
    const l = canonical.limits;
    expect(l).toEqual({
      maxOpenTasks: limits.MAX_OPEN_PROJECT_TASKS, markerWindow: limits.PROJECT_TASK_MARKER_WINDOW, maxBaseAttempts: limits.PROJECT_TASK_MAX_BASE_ATTEMPTS,
      titleMaxLength: 200, descriptionMaxLength: 2000, tagsMaxCount: 20, tagMaxLength: 50, defaultPageSize: 200, maxPageSize: 200,
      writesPerMinutePerUser: rateLimits.RATE_LIMITS.projectTaskWriteUser.max, maxActiveAssignees: limits.MAX_ACTIVE_ASSIGNEES,
    });
    expect(new RegExp(canonical.mutationId.pattern).source).toBe(limits.MUTATION_ID_PATTERN.source);
  });

  it('every route in the file is mounted with that method, and every task route is in the file', async () => {
    const { projectRouter } = (await import('../src/routes/project.routes.js')) as unknown as { projectRouter: { stack: Array<{ route?: { path: string; methods: Record<string, boolean> } }> } };
    const mounted = projectRouter.stack.flatMap((layer) => (layer.route && /\/tasks/.test(layer.route.path) ? Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${layer.route!.path}`) : []));
    const listed = Object.entries(canonical.urls).map(([op, url]) => `${canonical.operations[op].method} ${(url as string).replace('/api/projects/{projectId}', '/:projectId').replace('{taskId}', ':taskId').replace('{userId}', ':userId')}`);
    expect(sorted(mounted)).toEqual(sorted(listed));
  });

  it('the answers the real app gives have exactly the shapes the file pins', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    const task = await call('post', w.base, w.owner, { mutationId: 'contract-create-1', title: 'T' });
    expect([task.status, keys(task.body)]).toEqual([canonical.responses.created.status, canonical.responses.created.bodyKeys]);
    expect(keys(task.body.task)).toEqual(canonical.task.keys);
    expect(canonical.task.statuses).toContain(task.body.task.status);
    expect(canonical.task.priorities).toContain(task.body.task.priority);
    const url = `${w.base}/${task.body.task.id}`;

    const replay = await call('post', w.base, w.owner, { mutationId: 'contract-create-1', title: 'T' });
    expect([replay.status, keys(replay.body)]).toEqual([canonical.responses.replayed.status, canonical.responses.replayed.bodyKeys]);
    const one = await call('get', url, w.owner);
    expect([one.status, keys(one.body)]).toEqual([canonical.responses.task.status, canonical.responses.task.bodyKeys]);
    const list = await call('get', w.base, w.owner);
    expect([list.status, keys(list.body)]).toEqual([canonical.responses.openList.status, sorted(canonical.responses.openList.bodyKeys)]);
    expect(list.body.version).toMatch(new RegExp(canonical.versionPattern));
    const unchanged = await call('get', `${w.base}?known=${list.body.version}`, w.owner);
    expect([unchanged.status, keys(unchanged.body), unchanged.body.unchanged]).toEqual([canonical.responses.unchanged.status, sorted(canonical.responses.unchanged.bodyKeys), true]);
    const paged = await call('get', `${w.base}?status=closed`, w.owner);
    expect([paged.status, keys(paged.body)]).toEqual([canonical.responses.pagedList.status, canonical.responses.pagedList.bodyKeys]);

    for (const [label, res, expected] of [
      ['task not found', await call('get', `${w.base}/${nextId()}`, w.owner), canonical.responses.notFound],
      ['project not found', await call('get', `/api/projects/${nextId()}/tasks`, w.owner), canonical.responses.projectNotFound],
      ['stranger', await call('get', w.base, stranger), canonical.responses.projectNotFound],
      ['forbidden', await call('post', `${url}/restore`, w.member, { mutationId: 'contract-restore-1' }), canonical.responses.forbidden],
      ['reused', await call('post', w.base, w.owner, { mutationId: 'contract-create-1', title: 'Other' }), canonical.responses.mutationIdReused],
    ] as const) expect([label, res.status, res.body]).toEqual([label, expected.status, expected.body]);

    await call('patch', url, w.owner, { mutationId: 'contract-edit-1', title: 'Theirs' });
    const conflict = await call('patch', url, w.member, { mutationId: 'contract-edit-2', title: 'Mine', base: { title: 'T' } });
    const spec = canonical.responses.fieldConflict;
    expect([conflict.status, keys(conflict.body), conflict.body.code, conflict.body.message]).toEqual([spec.status, spec.bodyKeys, spec.code, spec.message]);
    expect(keys(conflict.body.conflicts[0])).toEqual(spec.conflictKeys);
    expect(keys(conflict.body.task)).toEqual(canonical.task.keys);
    const invalid = await call('post', w.base, w.owner, { mutationId: 'contract-create-2', title: '' });
    expect([invalid.status, keys(invalid.body)]).toEqual([canonical.responses.invalid.status, canonical.responses.invalid.bodyKeys]);

    const archived = world({ status: 'archived' });
    const refused = await call('post', archived.base, archived.owner, { mutationId: 'contract-create-3', title: 'x' });
    expect([refused.status, refused.body]).toEqual([canonical.responses.archived.status, canonical.responses.archived.body]);

    const busyWorld = world();
    const busyTask = (await create(busyWorld, busyWorld.owner)).body.task;
    busyWorld.project.status = 'active';
    taskStore.tasks.find((t) => t._id === busyTask.id)!.title = 'Old2';
    taskStore.hooks.beforeWrite = () => {
      const row = taskStore.tasks.find((t) => t._id === busyTask.id)!;
      row.title = row.title === 'Old2' ? 'Mine' : 'Old2';
    };
    const busy = await call('patch', `${busyWorld.base}/${busyTask.id}`, busyWorld.owner, { mutationId: 'contract-edit-3', title: 'Mine', base: { title: 'Old2' } });
    expect([busy.status, busy.body]).toEqual([canonical.responses.busy.status, canonical.responses.busy.body]);
    taskStore.hooks.beforeWrite = null;

    const limit = world();
    for (let i = 0; i < limits.MAX_OPEN_PROJECT_TASKS; i += 1) addTask(limit.project._id, limit.owner._id);
    const full = await create(limit, limit.owner);
    expect([full.status, full.body]).toEqual([canonical.responses.limitReached.status, canonical.responses.limitReached.body]);
  });

  it('the strict body keys in the file are exactly the keys the validators accept', async () => {
    const w = world();
    for (const [op, spec] of Object.entries(canonical.operations) as Array<[string, { bodyKeys: string[] }]>) {
      if (op === 'list' || op === 'get' || ['assign', 'unassign', 'assignmentStatus'].includes(op)) continue; // assignments: tests below
      const url = op === 'create' ? w.base : `${w.base}/${nextId()}${op === 'update' ? '' : `/${op}`}`;
      const method = op === 'update' ? 'patch' : 'post';
      const res = await call(method, url, w.owner, { mutationId: mid(), notAKey: 1 });
      expect([op, res.status, res.body.message]).toEqual([op, 400, `Only ${spec.bodyKeys.join(', ')} can be sent`]);
    }
  });
});
