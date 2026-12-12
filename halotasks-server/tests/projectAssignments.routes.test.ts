import { readFileSync } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMember, addProject, addUser, nextId, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, store, UserDouble, type Row,
} from './helpers/projectDoubles';
import { addAssignment, addTask, assignmentStore, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { ROOM_FILTER } from '../src/utils/projectActivityEvents';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P5b: assignments of a project task, against the REAL app (flag on, requireAuth, limiters, middleware, controller, services)
// with strict in-memory models. The doubles show the contract and the rules; they CANNOT prove the unique (taskId, userId)
// index, conditional-write or concurrency behaviour: tests/projectTasks.realmongo.test.ts is the gate for that (CI only).

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let app: Express;
let resetAllRateLimiters: () => void;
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

/** An active project with an Owner, two Members (A, B) and one task made by the Owner. */
const world = (extra: Row = {}) => {
  const owner = addUser('Owner');
  const project = addProject(owner, extra);
  const a = addUser('A');
  addMember(project, a, 'member');
  const b = addUser('B');
  addMember(project, b, 'member');
  const task = addTask(project._id, owner._id);
  const base = `/api/projects/${project._id}/tasks`;
  return { owner, a, b, project, task, base, url: (user: Row, t: Row = task) => `${base}/${t._id}/assignees/${user._id}` };
};
type World = ReturnType<typeof world>;

const ASSIGNEE_KEYS = ['assignedBy', 'doneAt', 'status', 'userId'];
const assignmentWrites = () => taskStore.calls.filter((c) => c === 'TaskAssignment.create' || c === 'TaskAssignment.findOneAndUpdate');
const taskWrites = () => taskStore.calls.filter((c) => c === 'ProjectTask.create' || c === 'ProjectTask.findOneAndUpdate');
const rowOf = (w: World, user: Row, task: Row = w.task) => assignmentStore.assignments.find((r) => r.taskId === task._id && r.userId === user._id);
const version = async (w: World) => (await call('get', w.base, w.owner)).body.version as string;
const memberRow = (w: World, user: Row) => store.members.find((m) => m.projectId === w.project._id && m.userId === user._id)!;

describe('assign (PUT)', () => {
  it('200 with the task and its assignees; the row is todo, attributed to the caller, rev 0; the task document is not written', async () => {
    const w = world();
    const taskBefore = JSON.stringify(w.task);
    const res = await call('put', w.url(w.a), w.b);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['task']);
    expect(res.body.task.id).toBe(w.task._id);
    expect(res.body.task.assignees).toEqual([{ userId: w.a._id, status: 'todo', doneAt: null, assignedBy: w.b._id }]);
    expect(Object.keys(res.body.task.assignees[0]).sort()).toEqual(ASSIGNEE_KEYS);
    expect(assignmentStore.assignments).toHaveLength(1);
    expect(assignmentStore.assignments[0]).toMatchObject({ projectId: w.project._id, taskId: w.task._id, userId: w.a._id, status: 'todo', rev: 0 });
    expect(JSON.stringify(res.body)).not.toMatch(/"rev"|removedAt/);
    // C2: an assignment write writes ONLY its own row
    expect(taskWrites()).toEqual([]);
    expect(JSON.stringify(w.task)).toBe(taskBefore);
  });

  it('any member may assign any active member, themselves and an Owner included; the Owner may assign a member', async () => {
    const w = world();
    expect((await call('put', w.url(w.owner), w.a)).status).toBe(200);
    expect((await call('put', w.url(w.a), w.a)).status).toBe(200);
    expect((await call('put', w.url(w.b), w.owner)).status).toBe(200);
    const res = await call('get', `${w.base}/${w.task._id}`, w.owner);
    expect(res.body.task.assignees.map((x: Row) => x.userId)).toEqual([w.owner._id, w.a._id, w.b._id]);
  });

  it('repeating it is 200 and writes nothing: no second row, no rev bump, no version change', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const token = await version(w);
    const calls = assignmentWrites().length;
    const again = await call('put', w.url(w.a), w.owner);
    expect(again.status).toBe(200);
    expect(again.body.task.assignees).toHaveLength(1);
    expect(again.body.task.assignees[0].assignedBy).toBe(w.b._id); // not re-attributed
    expect(assignmentWrites()).toHaveLength(calls);
    expect(assignmentStore.assignments[0].rev).toBe(0);
    expect(await version(w)).toBe(token);
  });

  it('the target must be an ACTIVE member: a stranger, a member who left, one who was removed, a malformed id: 400 ASSIGNEE_NOT_A_MEMBER, nothing written', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    const left = addUser('Left');
    addMember(w.project, left, 'member', 'left');
    const removed = addUser('Removed');
    addMember(w.project, removed, 'member', 'removed');
    const body = { code: 'ASSIGNEE_NOT_A_MEMBER', message: 'Only an active member of this project can be assigned' };
    for (const target of [stranger._id, left._id, removed._id, nextId(), 'not-an-id', 'x'.repeat(24)]) {
      const res = await call('put', `${w.base}/${w.task._id}/assignees/${target}`, w.a);
      expect([target, res.status, res.body]).toEqual([target, 400, body]);
    }
    expect(assignmentWrites()).toEqual([]);
  });

  it('an unknown, malformed, other-project or deleted task is 404 Task not found, for an Owner too', async () => {
    const w = world();
    const other = world();
    const deleted = addTask(w.project._id, w.owner._id, { deletedAt: new Date() });
    const notFound = { message: 'Task not found' };
    for (const [label, taskId] of [['unknown', nextId()], ['malformed', 'zzz'], ['another project', other.task._id], ['deleted', deleted._id]] as const) {
      for (const actor of [w.a, w.owner]) {
        const res = await call('put', `${w.base}/${taskId}/assignees/${w.a._id}`, actor);
        expect([label, res.status, res.body]).toEqual([label, 404, notFound]);
      }
    }
    expect(assignmentWrites()).toEqual([]);
  });

  it('takes no body: anything but nothing or {} is 400 and writes nothing', async () => {
    const w = world();
    for (const body of [{ status: 'done' }, { userId: w.a._id }, { mutationId: mid() }]) {
      const res = await call('put', w.url(w.a), w.b, body);
      expect([res.status, res.body]).toEqual([400, { message: 'No body can be sent' }]);
    }
    expect((await call('put', w.url(w.a), w.b, {})).status).toBe(200);
    expect(assignmentStore.assignments).toHaveLength(1);
  });

  it('at most 20 assignees count, over ACTIVE members: the 21st is 409, a removed member does not count, an assigned user is still 200', async () => {
    const w = world();
    const users = Array.from({ length: limits.MAX_ACTIVE_ASSIGNEES }, (_, i) => addUser(`U${i}`));
    for (const user of users) addMember(w.project, user, 'member');
    for (const user of users) expect((await call('put', w.url(user), w.a)).status).toBe(200);
    const extra = addUser('Extra');
    addMember(w.project, extra, 'member');
    const refused = await call('put', w.url(extra), w.a);
    expect([refused.status, refused.body]).toEqual([409, { code: 'ASSIGNEE_LIMIT_REACHED', message: `A task can have at most ${limits.MAX_ACTIVE_ASSIGNEES} assignees. Unassign someone to add more.` }]);
    expect(assignmentStore.assignments).toHaveLength(limits.MAX_ACTIVE_ASSIGNEES);
    expect((await call('put', w.url(users[0]), w.a)).status).toBe(200); // already assigned: the target state holds

    memberRow(w, users[1]).status = 'removed'; // a leftover row of a removed member does not block assigning
    expect((await call('put', w.url(extra), w.a)).status).toBe(200);
    // and a removed assignment being revived is counted like a new one
    await call('delete', w.url(users[2]), w.a);
    const another = addUser('Another');
    addMember(w.project, another, 'member');
    expect((await call('put', w.url(another), w.a)).status).toBe(200); // fills the freed place
    expect((await call('put', w.url(users[2]), w.a)).status).toBe(409);
  });

  it('assigning again after unassigning revives the SAME row as todo, clears doneAt and takes the new assigner', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    await call('patch', w.url(w.a), w.a, { status: 'done' });
    await call('delete', w.url(w.a), w.b);
    const revived = await call('put', w.url(w.a), w.owner);
    expect(revived.status).toBe(200);
    expect(revived.body.task.assignees).toEqual([{ userId: w.a._id, status: 'todo', doneAt: null, assignedBy: w.owner._id }]);
    expect(assignmentStore.assignments).toHaveLength(1);
    expect(assignmentStore.assignments[0].removedAt).toBeUndefined();
    expect(assignmentStore.assignments[0].rev).toBe(3); // done, removed, revived
  });

  it('a stranger gets 404 and an archived project 409, before anything is read or written', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    expect((await call('put', w.url(w.a), stranger)).status).toBe(404);
    const archived = world({ status: 'archived' });
    const res = await call('put', archived.url(archived.a), archived.owner);
    expect([res.status, res.body.code]).toEqual([409, 'PROJECT_ARCHIVED']);
    expect(assignmentStore.assignments).toEqual([]);
  });
});

describe('unassign (DELETE)', () => {
  it('200; the row is kept with removedAt (soft) and the assignee is gone from the task; rev moves', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const res = await call('delete', w.url(w.a), w.owner);
    expect(res.status).toBe(200);
    expect(res.body.task.assignees).toEqual([]);
    expect(assignmentStore.assignments).toHaveLength(1);
    expect(assignmentStore.assignments[0].removedAt).toBeInstanceOf(Date);
    expect(assignmentStore.assignments[0].rev).toBe(1);
    expect(taskWrites()).toEqual([]);
  });

  it('is 200 and writes nothing when the user is not assigned: already removed, never assigned, not even a member', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    await call('delete', w.url(w.a), w.b);
    const token = await version(w);
    const calls = assignmentWrites().length;
    for (const target of [w.a._id, w.b._id, nextId()]) {
      const res = await call('delete', `${w.base}/${w.task._id}/assignees/${target}`, w.owner);
      expect([target, res.status, res.body.task.assignees]).toEqual([target, 200, []]);
    }
    expect(assignmentWrites()).toHaveLength(calls);
    expect(await version(w)).toBe(token);
  });

  it('removes a leftover row of a member who has left (cleanup is allowed); a malformed user id is 404 Assignee not found', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    memberRow(w, w.a).status = 'left';
    expect((await call('delete', w.url(w.a), w.b)).status).toBe(200);
    expect(assignmentStore.assignments[0].removedAt).toBeInstanceOf(Date);
    const bad = await call('delete', `${w.base}/${w.task._id}/assignees/not-an-id`, w.b);
    expect([bad.status, bad.body]).toEqual([404, { message: 'Assignee not found' }]);
  });

  it('an unknown or deleted task is 404; a body is 400; an archived project 409', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const deleted = addTask(w.project._id, w.owner._id, { deletedAt: new Date() });
    expect((await call('delete', w.url(w.a, deleted), w.owner)).status).toBe(404);
    expect((await call('delete', `${w.base}/${nextId()}/assignees/${w.a._id}`, w.owner)).status).toBe(404);
    expect((await call('delete', w.url(w.a), w.owner, { x: 1 })).status).toBe(400);
    expect(rowOf(w, w.a)!.removedAt).toBeUndefined();
    const archived = world({ status: 'archived' });
    addAssignment(archived.project._id, archived.task._id, archived.a._id);
    expect((await call('delete', archived.url(archived.a), archived.owner)).status).toBe(409);
  });
});

describe('assignment status (PATCH)', () => {
  it('the assignee changes their own: doing, then done (doneAt set), then back to todo (doneAt cleared)', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const doing = await call('patch', w.url(w.a), w.a, { status: 'doing' });
    expect([doing.status, doing.body.task.assignees[0].status, doing.body.task.assignees[0].doneAt]).toEqual([200, 'doing', null]);
    const done = await call('patch', w.url(w.a), w.a, { status: 'done' });
    expect(done.body.task.assignees[0].status).toBe('done');
    expect(typeof done.body.task.assignees[0].doneAt).toBe('string');
    const back = await call('patch', w.url(w.a), w.a, { status: 'todo' });
    expect([back.body.task.assignees[0].status, back.body.task.assignees[0].doneAt]).toEqual(['todo', null]);
    expect(rowOf(w, w.a)!.doneAt).toBeUndefined();
    expect(taskWrites()).toEqual([]);
  });

  it('an Owner may change any assignee; a member may NOT change another member\'s: 403 FORBIDDEN, answered before anything is read', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    expect((await call('patch', w.url(w.a), w.owner, { status: 'done' })).status).toBe(200);
    taskStore.calls.length = 0;
    const refused = await call('patch', w.url(w.a), w.b, { status: 'doing' });
    expect([refused.status, refused.body]).toEqual([403, { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' }]);
    expect(taskStore.calls).toEqual([]);
    expect(rowOf(w, w.a)!.status).toBe('done');
    // precedence: the member's authority is checked BEFORE the target is examined, so a member naming a malformed id or someone
    // who is not assigned gets 403 (no existence leak); the same requests from an Owner reach the target and are 404 (next test)
    expect((await call('patch', `${w.base}/${w.task._id}/assignees/not-an-id`, w.b, { status: 'done' })).status).toBe(403);
    expect((await call('patch', w.url(w.owner), w.b, { status: 'done' })).status).toBe(403);
  });

  it('the same status again is 200 and writes nothing (doneAt is kept, rev and the version do not move)', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    await call('patch', w.url(w.a), w.a, { status: 'done' });
    const doneAt = rowOf(w, w.a)!.doneAt;
    const token = await version(w);
    const calls = assignmentWrites().length;
    const again = await call('patch', w.url(w.a), w.a, { status: 'done' });
    expect(again.status).toBe(200);
    expect(assignmentWrites()).toHaveLength(calls);
    expect(rowOf(w, w.a)!.doneAt).toBe(doneAt);
    expect(rowOf(w, w.a)!.rev).toBe(1);
    expect(await version(w)).toBe(token);
  });

  it('there is no such assignment (never assigned, unassigned, member left): 404 Assignee not found, nothing written', async () => {
    const w = world();
    const notFound = { message: 'Assignee not found' };
    const never = await call('patch', w.url(w.a), w.a, { status: 'done' });
    expect([never.status, never.body]).toEqual([404, notFound]);
    await call('put', w.url(w.a), w.b);
    await call('delete', w.url(w.a), w.b);
    expect((await call('patch', w.url(w.a), w.a, { status: 'done' })).body).toEqual(notFound);
    await call('put', w.url(w.a), w.b);
    memberRow(w, w.a).status = 'left';
    // as the Owner: a leftover row of a member who left is not an assignment any more (D5.5)
    expect((await call('patch', w.url(w.a), w.owner, { status: 'done' })).body).toEqual(notFound);
    const bad = await call('patch', `${w.base}/${w.task._id}/assignees/not-an-id`, w.owner, { status: 'done' });
    expect([bad.status, bad.body]).toEqual([404, notFound]);
    expect(rowOf(w, w.a)!.status).toBe('todo');
  });

  it('is allowed on a closed task (D5.3); a deleted or unknown task is 404 Task not found', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    taskStore.tasks.find((t) => t._id === w.task._id)!.status = 'closed';
    expect((await call('patch', w.url(w.a), w.a, { status: 'done' })).status).toBe(200);
    taskStore.tasks.find((t) => t._id === w.task._id)!.deletedAt = new Date();
    expect((await call('patch', w.url(w.a), w.a, { status: 'doing' })).body).toEqual({ message: 'Task not found' });
    expect((await call('patch', `${w.base}/${nextId()}/assignees/${w.a._id}`, w.a, { status: 'doing' })).status).toBe(404);
    expect(rowOf(w, w.a)!.status).toBe('done');
  });

  it('is strict: only { status } with todo, doing or done', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const bad: Array<[object | undefined, string]> = [
      [{ status: 'done', userId: w.b._id }, 'Only status can be sent'],
      [{ status: 'done', mutationId: mid() }, 'Only status can be sent'],
      [{}, 'status must be one of todo, doing, done'],
      [{ status: 'finished' }, 'status must be one of todo, doing, done'],
      [{ status: 2 }, 'status must be one of todo, doing, done'],
    ];
    for (const [body, message] of bad) {
      const res = await call('patch', w.url(w.a), w.a, body);
      expect([body, res.status, res.body]).toEqual([body, 400, { message }]);
    }
    expect(rowOf(w, w.a)!.status).toBe('todo');
  });
});

describe('read time: assignees are active members only (D5.5)', () => {
  it('a member who leaves or is removed disappears from every list and from GET at once, with nothing written; coming back brings the row back', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    await call('put', w.url(w.b), w.b);
    const tasksOf = async (url: string) => (await call('get', url, w.owner)).body;
    expect((await tasksOf(w.base)).tasks[0].assignees).toHaveLength(2);
    const writesBefore = assignmentWrites().length;

    memberRow(w, w.a).status = 'left';
    expect((await tasksOf(w.base)).tasks[0].assignees.map((x: Row) => x.userId)).toEqual([w.b._id]);
    expect((await tasksOf(`${w.base}/${w.task._id}`)).task.assignees.map((x: Row) => x.userId)).toEqual([w.b._id]);
    expect(assignmentWrites()).toHaveLength(writesBefore);
    expect(rowOf(w, w.a)!.removedAt).toBeUndefined();

    memberRow(w, w.a).status = 'removed';
    expect((await tasksOf(w.base)).tasks[0].assignees.map((x: Row) => x.userId)).toEqual([w.b._id]);
    memberRow(w, w.a).status = 'active'; // rejoined: the old row reads again
    expect((await tasksOf(w.base)).tasks[0].assignees.map((x: Row) => x.userId)).toEqual([w.a._id, w.b._id]);
  });

  it('the closed list, the Owner\'s deleted list, a replayed write and a delete answer all carry assignees; a removed (unassigned) row never shows', async () => {
    const w = world();
    const closed = addTask(w.project._id, w.owner._id, { status: 'closed' });
    const gone = addTask(w.project._id, w.owner._id, { deletedAt: new Date() });
    await call('put', w.url(w.a, closed), w.b);
    await call('put', w.url(w.b, closed), w.b);
    await call('delete', w.url(w.b, closed), w.b);
    expect((await call('put', w.url(w.a, gone), w.b)).status).toBe(404); // a deleted task cannot be assigned
    addAssignment(w.project._id, gone._id, w.a._id);
    const closedList = (await call('get', `${w.base}?status=closed`, w.owner)).body;
    expect(closedList.tasks[0].assignees.map((x: Row) => x.userId)).toEqual([w.a._id]);
    const deletedList = (await call('get', `${w.base}?status=deleted`, w.owner)).body;
    expect(deletedList.tasks[0].assignees.map((x: Row) => x.userId)).toEqual([w.a._id]);

    await call('put', w.url(w.a), w.b);
    const edited = await call('patch', `${w.base}/${w.task._id}`, w.b, { mutationId: 'edit-assignees-1', title: 'Renamed' });
    expect(edited.body.task.assignees.map((x: Row) => x.userId)).toEqual([w.a._id]);
    const replay = await call('patch', `${w.base}/${w.task._id}`, w.b, { mutationId: 'edit-assignees-1', title: 'Renamed' });
    expect(replay.body.task.assignees.map((x: Row) => x.userId)).toEqual([w.a._id]);
    const created = await call('post', w.base, w.b, { mutationId: mid(), title: 'Fresh' });
    expect(created.body.task.assignees).toEqual([]);
  });

  it('a list reads the assignees of the whole page with ONE assignment query and one member query, and none for an empty list', async () => {
    const w = world();
    for (let i = 0; i < 5; i += 1) addTask(w.project._id, w.owner._id);
    taskStore.calls.length = 0;
    store.calls.length = 0;
    await call('get', w.base, w.a);
    expect(taskStore.calls.filter((c) => c === 'TaskAssignment.find')).toHaveLength(1);
    expect(store.calls.filter((c) => c === 'ProjectMember.find')).toHaveLength(1);
    const empty = world();
    taskStore.calls.length = 0;
    await call('get', `${empty.base}?status=closed`, empty.a);
    expect(taskStore.calls.filter((c) => c === 'TaskAssignment.find')).toEqual([]);
  });
});

describe('close and reopen use the assignees (D5.2)', () => {
  const close = (w: World, user: Row, t: Row = w.task) => call('post', `${w.base}/${t._id}/close`, user, { mutationId: mid() });

  it('a task with an assignee: only the creator, an assignee or an Owner may close it', async () => {
    const w = world();
    const mine = addTask(w.project._id, w.a._id); // created by A
    await call('put', w.url(w.b, mine), w.owner);
    expect((await close(w, w.b, mine)).status).toBe(200); // the assignee
    await call('post', `${w.base}/${mine._id}/reopen`, w.owner, { mutationId: mid() });
    expect((await close(w, w.a, mine)).status).toBe(200); // the creator, not assigned
    await call('post', `${w.base}/${mine._id}/reopen`, w.owner, { mutationId: mid() });

    await call('put', w.url(w.a), w.owner); // assigned to A, made by the Owner
    const refused = await close(w, w.b);
    expect([refused.status, refused.body.code]).toEqual([403, 'FORBIDDEN']);
    expect(taskStore.tasks.find((t) => t._id === w.task._id)!.status).toBe('open');
    expect((await close(w, w.owner)).status).toBe(200);
  });

  it('reopening follows the same rule', async () => {
    const w = world();
    await call('put', w.url(w.a), w.owner);
    await close(w, w.a);
    expect((await call('post', `${w.base}/${w.task._id}/reopen`, w.b, { mutationId: mid() })).status).toBe(403);
    expect((await call('post', `${w.base}/${w.task._id}/reopen`, w.a, { mutationId: mid() })).status).toBe(200);
  });

  it('nobody assigned: any member; after the last assignee is unassigned, any member again', async () => {
    const w = world();
    await call('put', w.url(w.a), w.owner);
    expect((await close(w, w.b)).status).toBe(403);
    await call('delete', w.url(w.a), w.owner);
    expect((await close(w, w.b)).status).toBe(200);
  });

  it('an assignee who left the project does not count: with nobody else assigned, any member may close', async () => {
    const w = world();
    await call('put', w.url(w.a), w.owner);
    memberRow(w, w.a).status = 'left';
    expect((await close(w, w.b)).status).toBe(200);
  });

  it('a retry of a close that was applied is still a replay for a member who is not an assignee now', async () => {
    const w = world();
    const id = mid();
    expect((await call('post', `${w.base}/${w.task._id}/close`, w.b, { mutationId: id })).status).toBe(200);
    await call('put', w.url(w.a), w.owner);
    const retry = await call('post', `${w.base}/${w.task._id}/close`, w.b, { mutationId: id });
    expect([retry.status, retry.body.task.assignees.map((x: Row) => x.userId)]).toEqual([200, [w.a._id]]);
  });
});

describe('the version token includes assignments (R2)', () => {
  it('every committed assignment change moves it, with a clock that never moves; repeats, refusals and reads do not', async () => {
    const w = world();
    taskStore.stamp = () => new Date('2026-06-01T00:00:00.000Z');
    const seen: string[] = [await version(w)];
    const step = async (run: () => Promise<unknown>) => {
      await run();
      seen.push(await version(w));
    };
    await step(() => call('put', w.url(w.a), w.b)); // a new row: the count
    await step(() => call('put', w.url(w.b), w.b));
    await step(() => call('patch', w.url(w.a), w.a, { status: 'doing' })); // a rev
    await step(() => call('patch', w.url(w.a), w.a, { status: 'done' }));
    await step(() => call('delete', w.url(w.a), w.a));
    await step(() => call('put', w.url(w.a), w.a)); // revived
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.every((token) => /^2\.\d+\.\d+\.\d+\.\d+\.\d+$/.test(token))).toBe(true);

    const stable = await version(w);
    await call('put', w.url(w.a), w.owner); // already assigned
    await call('delete', w.url(w.owner), w.owner); // not assigned
    await call('patch', w.url(w.a), w.a, { status: 'doing' }).then(() => call('patch', w.url(w.a), w.a, { status: 'doing' })); // the second is the same status
    const afterOne = await version(w);
    expect(afterOne).not.toBe(stable); // the first doing was a change
    await call('patch', w.url(w.a), w.b, { status: 'done' }); // forbidden
    await call('patch', w.url(w.a), w.a, { status: 'nope' }); // invalid
    await call('put', `${w.base}/${nextId()}/assignees/${w.a._id}`, w.a); // unknown task
    await call('get', w.base, w.a);
    await call('get', `${w.base}/${w.task._id}`, w.a);
    expect(await version(w)).toBe(afterOne);
  });

  it('?known= answers unchanged for the current token and the full list after an assignment', async () => {
    const w = world();
    const token = await version(w);
    expect((await call('get', `${w.base}?known=${token}`, w.a)).body).toEqual({ unchanged: true, version: token });
    await call('put', w.url(w.a), w.b);
    const changed = await call('get', `${w.base}?known=${token}`, w.a);
    expect(changed.body.unchanged).toBeUndefined();
    expect(changed.body.tasks[0].assignees).toHaveLength(1);
    expect(changed.body.version).not.toBe(token);
  });

  it('is computed BEFORE the lists are read: a write landing between the aggregates and the read is not hidden by a newer token', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    let aggregates = 0;
    taskStore.hooks.afterAggregate = () => {
      aggregates += 1;
      if (aggregates === 2) addAssignment(w.project._id, w.task._id, w.b._id, { rev: 0 }); // after BOTH aggregates, before the list is read
    };
    const first = await call('get', w.base, w.owner);
    taskStore.hooks.afterAggregate = null;
    expect(first.body.tasks[0].assignees).toHaveLength(2); // the data is newer than the token...
    const second = await call('get', `${w.base}?known=${first.body.version}`, w.owner);
    expect(second.body.unchanged).toBeUndefined(); // ...so the next poll refetches instead of missing it
    expect(second.body.version).not.toBe(first.body.version);
  });

  it('a membership change moves it too, so a leaving assignee is seen by a client that polls', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const token = await version(w);
    const res = await call('post', `/api/projects/${w.project._id}/leave`, w.a);
    expect(res.status).toBe(204);
    expect(await version(w)).not.toBe(token);
    expect((await call('get', w.base, w.owner)).body.tasks[0].assignees).toEqual([]);
  });
});

describe('races (the doubles can only simulate "another request got there first")', () => {
  it('two adds of the same assignee: the unique-index loser re-reads and answers 200, with one row', async () => {
    const w = world();
    const original = TaskAssignmentDouble.create;
    const spy = vi.spyOn(TaskAssignmentDouble, 'create').mockImplementationOnce(async (input: Row) => {
      addAssignment(w.project._id, w.task._id, w.a._id, { assignedBy: w.owner._id }); // the winner inserts first
      return original(input);
    });
    spies.push(spy);
    const res = await call('put', w.url(w.a), w.b);
    expect(res.status).toBe(200);
    expect(res.body.task.assignees).toEqual([{ userId: w.a._id, status: 'todo', doneAt: null, assignedBy: w.owner._id }]);
    expect(assignmentStore.assignments).toHaveLength(1);
  });

  it('a revive that lost: the row is already revived, so 200 with one revive counted', async () => {
    const w = world();
    const row = addAssignment(w.project._id, w.task._id, w.a._id, { removedAt: new Date(), rev: 3 });
    assignmentStore.beforeWrite = () => {
      delete row.removedAt;
      row.rev += 1;
      assignmentStore.beforeWrite = null;
    };
    const res = await call('put', w.url(w.a), w.b);
    expect([res.status, res.body.task.assignees.map((x: Row) => x.userId)]).toEqual([200, [w.a._id]]);
    expect(row.rev).toBe(4); // only the other request's change
  });

  it('an unassign that lost: already removed, 200', async () => {
    const w = world();
    const row = addAssignment(w.project._id, w.task._id, w.a._id);
    assignmentStore.beforeWrite = () => {
      row.removedAt = new Date();
      row.rev += 1;
      assignmentStore.beforeWrite = null;
    };
    const res = await call('delete', w.url(w.a), w.b);
    expect([res.status, res.body.task.assignees]).toEqual([200, []]);
    expect(row.rev).toBe(1);
  });

  it('two identical status changes: the one that loses the race finds it already satisfied, answers 200 and does not write (rev moves once)', async () => {
    const w = world();
    const row = addAssignment(w.project._id, w.task._id, w.a._id);
    assignmentStore.beforeWrite = () => {
      row.status = 'doing'; // the other identical request committed first
      row.rev += 1;
      assignmentStore.beforeWrite = null;
    };
    const res = await call('patch', w.url(w.a), w.a, { status: 'doing' });
    expect([res.status, res.body.task.assignees[0].status]).toEqual([200, 'doing']);
    expect(row.rev).toBe(1);
    expect(assignmentWrites()).toEqual(['TaskAssignment.findOneAndUpdate']); // the attempted write only: it matched nothing
  });

  it('a status change that lost to an unassign: 404 Assignee not found, the status was not written', async () => {
    const w = world();
    const row = addAssignment(w.project._id, w.task._id, w.a._id);
    assignmentStore.beforeWrite = () => {
      row.removedAt = new Date();
      assignmentStore.beforeWrite = null;
    };
    const res = await call('patch', w.url(w.a), w.a, { status: 'done' });
    expect([res.status, res.body]).toEqual([404, { message: 'Assignee not found' }]);
    expect(row.status).toBe('todo');
  });

  it('a write that keeps missing gives up after the bounded attempts: 503 TASK_BUSY, nothing changed', async () => {
    const w = world();
    const row = addAssignment(w.project._id, w.task._id, w.a._id); // active, but every read says "removed"
    const spy = vi.spyOn(TaskAssignmentDouble, 'findOne').mockImplementation((() => ({ lean: async () => ({ ...row, removedAt: new Date() }) })) as never);
    spies.push(spy);
    const res = await call('put', w.url(w.a), w.b);
    expect([res.status, res.body.code]).toEqual([503, 'TASK_BUSY']);
    expect(assignmentStore.assignments[0].rev).toBe(0);
    expect(spy).toHaveBeenCalledTimes(limits.PROJECT_TASK_MAX_BASE_ATTEMPTS);
  });

  it('the write names the project, task and user and requires the state it read: a dropped condition would be visible here', async () => {
    const w = world();
    addAssignment(w.project._id, w.task._id, w.a._id);
    const filters: Row[] = [];
    assignmentStore.beforeWrite = (filter) => {
      filters.push(filter);
    };
    await call('patch', w.url(w.a), w.a, { status: 'doing' });
    await call('delete', w.url(w.a), w.a);
    await call('put', w.url(w.a), w.a);
    expect(filters).toEqual([
      { projectId: w.project._id, taskId: w.task._id, userId: w.a._id, removedAt: null, status: { $ne: 'doing' }, ...ROOM_FILTER },
      { projectId: w.project._id, taskId: w.task._id, userId: w.a._id, removedAt: null, ...ROOM_FILTER },
      { projectId: w.project._id, taskId: w.task._id, userId: w.a._id, removedAt: { $ne: null }, ...ROOM_FILTER },
    ]);
  });
});

describe('the answer is the task as it is AFTER the request, not the document read before the write', () => {
  /** Another request edits and closes the task: what the answer must carry. */
  const edit = (w: World) => {
    const row = taskStore.tasks.find((t) => t._id === w.task._id)!;
    Object.assign(row, { title: 'Edited meanwhile', description: 'by someone else', status: 'closed', rev: (row.rev ?? 0) + 1 });
  };
  const expectFresh = (res: { status: number; body: Row }) => {
    expect(res.status).toBe(200);
    expect(res.body.task).toMatchObject({ title: 'Edited meanwhile', description: 'by someone else', status: 'closed' });
  };

  it('PUT that adds a new assignee', async () => {
    const w = world();
    const original = TaskAssignmentDouble.create;
    spies.push(vi.spyOn(TaskAssignmentDouble, 'create').mockImplementationOnce(async (input: Row) => {
      edit(w); // between the first read of the task and the insert
      return original(input);
    }));
    const res = await call('put', w.url(w.a), w.b);
    expectFresh(res);
    expect(res.body.task.assignees.map((x: Row) => x.userId)).toEqual([w.a._id]);
  });

  it('PUT that revives a removed assignee', async () => {
    const w = world();
    addAssignment(w.project._id, w.task._id, w.a._id, { removedAt: new Date(), rev: 1 });
    assignmentStore.beforeWrite = () => edit(w);
    const res = await call('put', w.url(w.a), w.b);
    expectFresh(res);
    expect(res.body.task.assignees.map((x: Row) => x.userId)).toEqual([w.a._id]);
  });

  it('DELETE that unassigns', async () => {
    const w = world();
    addAssignment(w.project._id, w.task._id, w.a._id);
    assignmentStore.beforeWrite = () => edit(w);
    const res = await call('delete', w.url(w.a), w.b);
    expectFresh(res);
    expect(res.body.task.assignees).toEqual([]);
  });

  it('PATCH that changes the status', async () => {
    const w = world();
    addAssignment(w.project._id, w.task._id, w.a._id);
    assignmentStore.beforeWrite = () => edit(w);
    const res = await call('patch', w.url(w.a), w.a, { status: 'doing' });
    expectFresh(res);
    expect(res.body.task.assignees[0].status).toBe('doing');
  });

  it('the requests that change nothing answer with the task as it is too', async () => {
    const w = world();
    addAssignment(w.project._id, w.task._id, w.a._id);
    const onFirstRead = () => {
      taskStore.hooks.afterRead = null;
      edit(w);
    };
    taskStore.hooks.afterRead = onFirstRead;
    expectFresh(await call('put', w.url(w.a), w.b)); // already assigned
    Object.assign(taskStore.tasks.find((t) => t._id === w.task._id)!, { title: w.task.title, description: '', status: 'open' });
    taskStore.hooks.afterRead = onFirstRead;
    expectFresh(await call('patch', w.url(w.a), w.a, { status: 'todo' })); // same status
    Object.assign(taskStore.tasks.find((t) => t._id === w.task._id)!, { status: 'open' });
    taskStore.hooks.afterRead = onFirstRead;
    expectFresh(await call('delete', w.url(w.b), w.a)); // not assigned
    expect(assignmentWrites()).toEqual([]);
  });

  it('a task deleted between the read and the write is 404 like any request on a deleted task; the assignment write stays (Q9 window)', async () => {
    const w = world();
    const row = addAssignment(w.project._id, w.task._id, w.a._id);
    assignmentStore.beforeWrite = () => {
      taskStore.tasks.find((t) => t._id === w.task._id)!.deletedAt = new Date();
    };
    const res = await call('patch', w.url(w.a), w.a, { status: 'doing' });
    expect([res.status, res.body]).toEqual([404, { message: 'Task not found' }]);
    expect(row.status).toBe('doing');
  });
});

describe('rate limit and isolation between projects', () => {
  it('assignment writes share the per-user task write budget; reads and refusals before the limiter do not spend it', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    for (let i = 0; i < 3; i += 1) expect((await call('put', w.url(w.a), stranger)).status).toBe(404);
    const rateLimits = await import('../src/config/rateLimits.js');
    const max = rateLimits.RATE_LIMITS.projectTaskWriteUser.max;
    for (let i = 0; i < max; i += 1) expect((await call('put', w.url(w.a), w.owner)).status).toBe(200);
    expect((await call('put', w.url(w.a), w.owner)).status).toBe(429);
    expect((await call('patch', w.url(w.a), w.owner, { status: 'done' })).status).toBe(429);
    expect((await call('get', w.base, w.owner)).status).toBe(200);
  });

  it('a task id of another project is 404 even for a member of both; assignments of the other project are untouched', async () => {
    const w = world();
    const other = addProject(w.owner);
    addMember(other, w.a, 'member');
    const foreign = addTask(other._id, w.owner._id);
    addAssignment(other._id, foreign._id, w.a._id);
    const res = await call('put', `${w.base}/${foreign._id}/assignees/${w.a._id}`, w.a);
    expect([res.status, res.body]).toEqual([404, { message: 'Task not found' }]);
    expect((await call('delete', `${w.base}/${foreign._id}/assignees/${w.a._id}`, w.a)).status).toBe(404);
    expect((await call('patch', `${w.base}/${foreign._id}/assignees/${w.a._id}`, w.a, { status: 'done' })).status).toBe(404);
    expect(assignmentStore.assignments[0].removedAt).toBeUndefined();
    expect(assignmentStore.assignments[0].status).toBe('todo');
  });
});

// tests/contracts/projectTasks.json is the canonical contract: here the real app must produce the assignment answers exactly; the
// P5c client will replay them through its real apiClient.
describe('canonical contract: assignments in tests/contracts/projectTasks.json', () => {
  const canonical = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectTasks.json'), 'utf8'));
  const keys = (value: object) => Object.keys(value).sort();

  it('the operations and constants in the file are the server\'s', () => {
    expect(canonical.operations.assign).toEqual({ method: 'PUT', bodyKeys: [] });
    expect(canonical.operations.unassign).toEqual({ method: 'DELETE', bodyKeys: [] });
    expect(canonical.operations.assignmentStatus).toEqual({ method: 'PATCH', bodyKeys: ['status'], required: ['status'] });
    expect(new Set([canonical.urls.assign, canonical.urls.unassign, canonical.urls.assignmentStatus])).toEqual(new Set(['/api/projects/{projectId}/tasks/{taskId}/assignees/{userId}']));
    expect(canonical.limits.maxActiveAssignees).toBe(limits.MAX_ACTIVE_ASSIGNEES);
    expect(canonical.task.assigneeStatuses).toEqual(['todo', 'doing', 'done']);
    expect(canonical.task.keys).toContain('assignees');
  });

  it('the answers have exactly the pinned shapes', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    const assigned = await call('put', w.url(w.a), w.b);
    expect([assigned.status, keys(assigned.body)]).toEqual([canonical.responses.assignmentChanged.status, canonical.responses.assignmentChanged.bodyKeys]);
    expect(keys(assigned.body.task)).toEqual(canonical.task.keys);
    expect(keys(assigned.body.task.assignees[0])).toEqual(canonical.task.assigneeKeys);
    expect(canonical.task.assigneeStatuses).toContain(assigned.body.task.assignees[0].status);
    for (const res of [await call('patch', w.url(w.a), w.a, { status: 'done' }), await call('delete', w.url(w.a), w.b), await call('delete', w.url(w.a), w.b)]) {
      expect([res.status, keys(res.body), keys(res.body.task)]).toEqual([200, ['task'], canonical.task.keys]);
    }
    for (const [label, res, expected] of [
      ['not a member', await call('put', w.url(stranger), w.a), canonical.responses.assigneeNotAMember],
      ['assignee not found', await call('patch', w.url(w.a), w.a, { status: 'done' }), canonical.responses.assigneeNotFound],
      ['malformed assignee', await call('delete', `${w.base}/${w.task._id}/assignees/nope`, w.a), canonical.responses.assigneeNotFound],
      ['task not found', await call('put', `${w.base}/${nextId()}/assignees/${w.a._id}`, w.a), canonical.responses.notFound],
      ['project not found', await call('put', `/api/projects/${nextId()}/tasks/${w.task._id}/assignees/${w.a._id}`, w.a), canonical.responses.projectNotFound],
      ['stranger', await call('put', w.url(w.a), stranger), canonical.responses.projectNotFound],
      ['forbidden', await call('patch', w.url(w.a), w.b, { status: 'done' }), canonical.responses.forbidden],
      ['invalid', await call('patch', w.url(w.a), w.a, { status: 'x' }), canonical.responses.invalid],
    ] as const) {
      expect([label, res.status]).toEqual([label, expected.status]);
      if ('body' in expected) expect([label, res.body]).toEqual([label, expected.body]);
      else expect([label, keys(res.body)]).toEqual([label, expected.bodyKeys]);
    }
    const users = Array.from({ length: limits.MAX_ACTIVE_ASSIGNEES }, (_, i) => addUser(`L${i}`));
    for (const user of users) {
      addMember(w.project, user, 'member');
      await call('put', w.url(user), w.a);
    }
    const extra = addUser('Extra');
    addMember(w.project, extra, 'member');
    const limited = await call('put', w.url(extra), w.a);
    expect([limited.status, limited.body]).toEqual([canonical.responses.assigneeLimitReached.status, canonical.responses.assigneeLimitReached.body]);
    const archived = world({ status: 'archived' });
    const refused = await call('put', archived.url(archived.a), archived.owner);
    expect([refused.status, refused.body]).toEqual([canonical.responses.archived.status, canonical.responses.archived.body]);
  });
});
