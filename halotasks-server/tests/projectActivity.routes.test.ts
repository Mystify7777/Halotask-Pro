import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMember, addProject, addUser, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, UserDouble, type Row,
} from './helpers/projectDoubles';
import { activityLog, addAssignment, addTask, assignmentStore, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';
import contract from './contracts/projectActivity.json';

// P6a: the activity outbox for task and assignment changes, against the REAL app with strict in-memory models. What the doubles
// show: which events a change appends, that they ride the same write, replay/no-op rules, the drain, the crash path, concurrent
// drains and the full-outbox refusal. What they CANNOT show (unique index under real concurrency, the room condition on a real
// array, Mongoose casting of `outbox.49`, atomicity): tests/projectActivity.realmongo.test.ts (CI only).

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

describe('event building', () => {
  it('the activity types are exactly these: adding one is a reviewed change to this literal', async () => {
    const { ACTIVITY_TYPES } = await import('../src/utils/projectActivityTypes.js');
    expect([...ACTIVITY_TYPES]).toEqual(['task.created', 'task.edited', 'task.closed', 'task.reopened', 'task.deleted', 'task.restored', 'task.assigned', 'task.unassigned', 'assignment.status',
      'project.created', 'project.updated', 'project.archived', 'project.unarchived', 'invite.sent', 'invite.revoked', 'member.joined', 'member.left', 'member.removed', 'owner.transferred',
    ]);
  });

  it('a built event has a fresh unique id and the server clock; unknown types, bad ids and oversized data are refused', async () => {
    const { buildEvent } = await import('../src/utils/projectActivityEvents.js');
    const id = '665f1c2e9b1e8a00000000a1';
    const one = buildEvent({ type: 'task.closed', actorId: id });
    const two = buildEvent({ type: 'task.closed', actorId: id });
    expect(one.eventId).toMatch(/^[a-f0-9]{24}$/);
    expect(one.eventId).not.toBe(two.eventId);
    expect(one.at).toBeInstanceOf(Date);
    expect(() => buildEvent({ type: 'task.exploded' as never, actorId: id })).toThrow(/Unknown activity type/);
    expect(() => buildEvent({ type: 'task.closed', actorId: 'nope' })).toThrow(/object ids/);
    expect(() => buildEvent({ type: 'task.closed', actorId: id, data: { title: 'x'.repeat(limits.ACTIVITY_DATA_MAX_BYTES + 1) } })).toThrow(/too large/);
    // the longest real title still fits
    expect(() => buildEvent({ type: 'task.edited', actorId: id, data: { title: 'x'.repeat(200), fields: ['title', 'description', 'priority', 'tags', 'dueDate', 'dueTime'] } })).not.toThrow();
  });
});

describe('one event per committed change, in the same write', () => {
  it('create: the task document is created WITH its event, and the drain projects it with the actor name', async () => {
    const w = world();
    const task = await make(w);
    expect(activityLog.rows).toEqual([
      expect.objectContaining({ type: 'task.created', projectId: w.project._id, actorId: expect.anything(), actorName: 'Owner', data: { title: 'Write the report' } }),
    ]);
    expect(String(activityLog.rows[0].taskId)).toBe(task.id);
    expect(pendingOf(task)).toEqual([]); // projected, so removed from the outbox
    expect(JSON.stringify(task)).not.toMatch(/outbox/);
  });

  it('every task change appends its event: edit (field NAMES only), close, reopen, delete, restore', async () => {
    const w = world();
    const task = await make(w);
    const url = `${w.base}/${task.id}`;
    await call('patch', url, w.owner, { mutationId: mid(), description: 'a secret plan', priority: 'high' });
    await call('post', `${url}/close`, w.owner, { mutationId: mid() });
    await call('post', `${url}/reopen`, w.owner, { mutationId: mid() });
    await call('post', `${url}/delete`, w.owner, { mutationId: mid() });
    await call('post', `${url}/restore`, w.owner, { mutationId: mid() });
    expect(feed()).toEqual(['task.created', 'task.edited', 'task.closed', 'task.reopened', 'task.deleted', 'task.restored']);
    expect(activityLog.rows[1].data).toEqual({ title: 'Write the report', fields: ['description', 'priority'] });
    expect(JSON.stringify(activityLog.rows)).not.toMatch(/a secret plan/); // never a value
    expect(pendingOf(task)).toEqual([]);
  });

  it('assignments: assign, status, unassign, assign again; the target is named, the row (not the task) hosts the event', async () => {
    const w = world();
    const task = await make(w);
    const url = `${w.base}/${task.id}/assignees/${w.a._id}`;
    await call('put', url, w.owner);
    await call('patch', url, w.a, { status: 'doing' });
    await call('delete', url, w.owner);
    await call('put', url, w.owner);
    expect(feed().slice(1)).toEqual(['task.assigned', 'assignment.status', 'task.unassigned', 'task.assigned']);
    expect(activityLog.rows[1]).toMatchObject({ actorName: 'Owner', targetName: 'Ann', data: { title: 'Write the report' } });
    expect(String(activityLog.rows[1].targetUserId)).toBe(w.a._id);
    expect(activityLog.rows[2].data).toEqual({ title: 'Write the report', status: 'doing' });
    expect(taskStore.tasks.find((t) => t._id === task.id)!.rev).toBe(0); // C2: the task document was not written
    expect(assignmentStore.assignments.every((row) => (row.outbox ?? []).length === 0)).toBe(true);
  });
});

describe('what is NOT an event', () => {
  it('a replay of an applied mutation writes nothing and adds no second entry', async () => {
    const w = world();
    const task = await make(w);
    const body = { mutationId: mid() };
    await call('post', `${w.base}/${task.id}/close`, w.owner, body);
    const again = await call('post', `${w.base}/${task.id}/close`, w.owner, body);
    expect(again.status).toBe(200);
    expect(feed()).toEqual(['task.created', 'task.closed']);
    const sameCreate = await call('post', w.base, w.owner, { mutationId: 'm-replay-0001', title: 'Once' });
    await call('post', w.base, w.owner, { mutationId: 'm-replay-0001', title: 'Once' });
    expect(sameCreate.status).toBe(201);
    expect(feed().filter((type) => type === 'task.created')).toHaveLength(2);
  });

  it('recorded no-ops: close of a closed task, restore of a live task, an edit that changes nothing, a repeated assign or status', async () => {
    const w = world();
    const task = await make(w);
    const url = `${w.base}/${task.id}`;
    await call('post', `${url}/close`, w.owner, { mutationId: mid() });
    const before = feed().length;
    expect((await call('post', `${url}/close`, w.owner, { mutationId: mid() })).status).toBe(200);
    expect((await call('post', `${url}/restore`, w.owner, { mutationId: mid() })).status).toBe(200);
    expect((await call('patch', url, w.owner, { mutationId: mid(), title: 'Write the report' })).status).toBe(200);
    await call('put', `${url}/assignees/${w.a._id}`, w.owner);
    const afterAssign = feed().length;
    await call('put', `${url}/assignees/${w.a._id}`, w.owner);
    await call('patch', `${url}/assignees/${w.a._id}`, w.a, { status: 'todo' });
    await call('delete', `${url}/assignees/${w.owner._id}`, w.owner); // not assigned
    expect(feed().length).toBe(before + 1); // only the first assign
    expect(feed().length).toBe(afterAssign);
  });

  it('refused changes (403, 404, 409 conflicts) leave no event', async () => {
    const w = world();
    const task = await make(w);
    expect((await call('post', `${w.base}/${task.id}/delete`, w.owner, { mutationId: mid() })).status).toBe(200);
    const afterDelete = feed().length;
    expect((await call('post', `${w.base}/${task.id}/restore`, w.a, { mutationId: mid() })).status).toBe(403); // restore is the Owner's
    expect((await call('patch', `${w.base}/${task.id}/assignees/${w.owner._id}`, w.a, { status: 'doing' })).status).toBe(403);
    expect(feed().length).toBe(afterDelete);
    expect((await call('post', `${w.base}/665f1c2e9b1e8a00000000ff/close`, w.owner, { mutationId: mid() })).status).toBe(404);
    expect(feed().length).toBe(afterDelete);
  });

  it('reads do not drain or write: a list leaves the outbox, the log and every write call untouched', async () => {
    const w = world();
    const task = await make(w);
    crash();
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() }); // leaves an undrained event
    const pending = JSON.stringify(pendingOf(task));
    const callsBefore = taskStore.calls.length;
    const rows = activityLog.rows.length;
    expect((await call('get', w.base, w.owner)).status).toBe(200);
    expect((await call('get', `${w.base}?status=closed`, w.owner)).status).toBe(200);
    const added = taskStore.calls.slice(callsBefore);
    expect(added.filter((name) => /create|findOneAndUpdate|pullOutbox/.test(name))).toEqual([]);
    expect(JSON.stringify(pendingOf(task))).toBe(pending);
    expect(activityLog.rows).toHaveLength(rows);
  });
});

describe('G1/G3: a failed or killed projection never loses or blocks the change', () => {
  it('the change commits and answers normally; the event waits in the outbox of the same document', async () => {
    const w = world();
    const task = await make(w);
    const spy = crash();
    const res = await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    expect(res.status).toBe(200);
    expect(res.body.task.status).toBe('closed');
    expect(spy).toHaveBeenCalled();
    expect(pendingOf(task).map((event) => event.type)).toEqual(['task.closed']);
    expect(feed()).toEqual(['task.created']);
  });

  it('the next change to that document drains the older event first, in order', async () => {
    const w = world();
    const task = await make(w);
    const spy = crash();
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    spy.mockRestore();
    await call('post', `${w.base}/${task.id}/reopen`, w.owner, { mutationId: mid() });
    expect(feed()).toEqual(['task.created', 'task.closed', 'task.reopened']);
    expect(pendingOf(task)).toEqual([]);
  });

  it('a creation whose projection failed still creates the task, with its event pending', async () => {
    const w = world();
    const spy = crash();
    const res = await call('post', w.base, w.owner, { mutationId: mid(), title: 'Created in a crash' });
    spy.mockRestore();
    expect(res.status).toBe(201);
    expect(feed()).toEqual([]);
    expect(pendingOf(res.body.task).map((event) => event.type)).toEqual(['task.created']);
    expect(await outbox.drainHost({ kind: 'task', filter: { _id: res.body.task.id } })).toBe(1);
    expect(feed()).toEqual(['task.created']);
  });

  it('a drain removes an event only after its entry exists; a failure in the middle keeps the rest', async () => {
    const w = world();
    const task = await make(w);
    const spy = crash();
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    await call('post', `${w.base}/${task.id}/reopen`, w.owner, { mutationId: mid() });
    expect(pendingOf(task)).toHaveLength(2);
    spy.mockRestore();
    const real = ProjectActivityDouble.create;
    let calls = 0;
    const flaky = vi.spyOn(ProjectActivityDouble, 'create').mockImplementation(async (input: Row) => {
      calls += 1;
      if (calls === 2) throw new Error('second insert fails');
      return real(input);
    });
    spies.push(flaky);
    await expect(outbox.drainHost({ kind: 'task', filter: { _id: task.id } })).rejects.toThrow(/second insert fails/);
    expect(feed()).toEqual(['task.created', 'task.closed']);
    expect(pendingOf(task).map((event) => event.type)).toEqual(['task.reopened']);
  });
});

describe('G2: two drains, one entry', () => {
  it('concurrent drains of one document project each event once', async () => {
    const w = world();
    const task = await make(w);
    const spy = crash();
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    spy.mockRestore();
    const host = { kind: 'task' as const, filter: { _id: task.id } };
    await Promise.all([outbox.drainHost(host), outbox.drainHost(host), outbox.drainHost(host)]);
    expect(feed()).toEqual(['task.created', 'task.closed']);
    expect(pendingOf(task)).toEqual([]);
  });

  it('an event already projected by another drain (duplicate eventId) is treated as done and leaves the outbox', async () => {
    const w = world();
    const task = await make(w);
    const spy = crash();
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    spy.mockRestore();
    const [event] = pendingOf(task);
    activityLog.rows.push({ eventId: event.eventId, projectId: w.project._id, type: 'task.closed', at: event.at, actorId: event.actorId });
    expect(await outbox.drainHost({ kind: 'task', filter: { _id: task.id } })).toBe(1);
    expect(activityLog.rows.filter((row) => row.eventId === event.eventId)).toHaveLength(1);
    expect(pendingOf(task)).toEqual([]);
  });

  it('a drain is not a visible change: rev and updatedAt of the task are as the write left them', async () => {
    const w = world();
    const task = await make(w);
    const spy = crash();
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    spy.mockRestore();
    const before = { rev: hostOf(task).rev, updatedAt: hostOf(task).updatedAt };
    await outbox.drainHost({ kind: 'task', filter: { _id: task.id } });
    expect({ rev: hostOf(task).rev, updatedAt: hostOf(task).updatedAt }).toEqual(before);
  });
});

describe('G5: a full outbox refuses the change', () => {
  const fill = (host: Row, count: number) => {
    host.outbox = Array.from({ length: count }, (_, i) => ({ eventId: `${String(i).padStart(24, '0')}`, type: 'task.edited', at: new Date(), actorId: host.createdBy }));
  };

  it('the capacity is 50', () => {
    expect(limits.ACTIVITY_OUTBOX_CAPACITY).toBe(50);
  });

  it('full and not drainable: 503 ACTIVITY_BACKLOG, nothing changed, nothing appended (task and assignment)', async () => {
    const w = world();
    const task = await make(w);
    const host = hostOf(task);
    const spy = crash();
    fill(host, limits.ACTIVITY_OUTBOX_CAPACITY);
    const snapshot = JSON.stringify(host);
    const res = await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    expect([res.status, res.body.code]).toEqual([503, 'ACTIVITY_BACKLOG']);
    expect(Object.keys(res.body).sort()).toEqual(['code', 'message']);
    expect([res.status, res.body]).toEqual([contract.writeRefusals.activityBacklog.status, contract.writeRefusals.activityBacklog.body]); // the client pins exactly this
    expect(JSON.stringify(host)).toBe(snapshot);
    expect(spy).toHaveBeenCalled(); // it tried to make room first

    const row = addAssignment(w.project._id, task.id, w.a._id);
    fill(row, limits.ACTIVITY_OUTBOX_CAPACITY);
    const rowSnapshot = JSON.stringify(row);
    const again = await call('patch', `${w.base}/${task.id}/assignees/${w.a._id}`, w.a, { status: 'doing' });
    expect([again.status, again.body.code]).toEqual([503, 'ACTIVITY_BACKLOG']);
    expect(again.body).toEqual(contract.writeRefusals.activityBacklog.body);
    expect(JSON.stringify(row)).toBe(rowSnapshot);
  });

  it('full but drainable: the write drains once and then succeeds', async () => {
    const w = world();
    const task = await make(w);
    const host = hostOf(task);
    fill(host, limits.ACTIVITY_OUTBOX_CAPACITY);
    const res = await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    expect(res.status).toBe(200);
    expect(activityLog.rows.filter((row) => row.type === 'task.edited')).toHaveLength(limits.ACTIVITY_OUTBOX_CAPACITY);
    expect(feed()).toContain('task.closed');
    expect(pendingOf(task)).toEqual([]);
  });

  it('49 pending is not full: one more event fits and the outbox then holds exactly 50', async () => {
    const w = world();
    const task = await make(w);
    const host = hostOf(task);
    const spy = crash();
    fill(host, limits.ACTIVITY_OUTBOX_CAPACITY - 1);
    const res = await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalled();
    expect(pendingOf(task)).toHaveLength(limits.ACTIVITY_OUTBOX_CAPACITY);
  });

  it('a change that is not an event (a recorded no-op) is not refused by a full outbox', async () => {
    const w = world();
    const task = await make(w);
    await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    crash();
    fill(hostOf(task), limits.ACTIVITY_OUTBOX_CAPACITY);
    const res = await call('post', `${w.base}/${task.id}/close`, w.owner, { mutationId: mid() });
    expect(res.status).toBe(200);
  });
});

describe('the write module insists on a stated event', () => {
  it('a write that changes something without `activity` throws; `null` is the explicit "no event"', async () => {
    const w = world();
    const task = await make(w);
    const { writeProjectTask, writeAssignment } = await import('../src/services/projectTaskWrites.js');
    const marker = { id: 'direct-0001', fp: 'f', by: w.owner._id };
    await expect(writeProjectTask({ projectId: w.project._id, taskId: task.id, marker, set: { title: 'x' } })).rejects.toThrow(/must state its activity event/);
    await expect(writeAssignment({ projectId: w.project._id, taskId: task.id, userId: w.a._id, require: {}, set: { status: 'doing' } })).rejects.toThrow(/must state its activity event/);
    await expect(writeProjectTask({ projectId: w.project._id, taskId: task.id, marker, set: { title: 'x' }, activity: null })).resolves.toMatchObject({ title: 'x' });
    await expect(writeProjectTask({ projectId: w.project._id, taskId: task.id, marker: { ...marker, id: 'direct-0002' } })).resolves.toBeTruthy(); // marker only: nothing to state
  });
});
