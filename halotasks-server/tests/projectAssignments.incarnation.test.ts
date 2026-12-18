import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMember, addProject, addUser, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, store, UserDouble, type Row,
} from './helpers/projectDoubles';
import { activityLog, addTask, assignmentStore, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P8b: which event made an assignment current (`assignedEventId`) and the detached notification call after an assignment answers, against the REAL app (flag on, requireAuth, limiters, middleware, controller, services)
// with strict in-memory models. The doubles show the contract and the rules; they CANNOT prove the unique (taskId, userId)
// index, conditional-write or concurrency behaviour: tests/projectTasks.realmongo.test.ts is the gate for that (CI only).

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let app: Express;
let resetAllRateLimiters: () => void;
const scheduled: unknown[] = [];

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
  // the notification service is replaced by a recorder: this file is about the call, not the delivery (tests/projectNotifications.test.ts)
  vi.doMock('../src/services/projectNotifications', () => ({ scheduleAssignmentNotification: (scope: unknown) => void scheduled.push({ scope, at: taskStore.calls.length }), runNotificationPass: async () => ({ enabled: false }), runStartupNotificationPass: async () => undefined }));
  for (const model of ['Task', 'CompletionRecord', 'DayHistory']) vi.doMock(`../src/models/${model}.model`, () => ({ default: {} }));
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  const mongoose = (await import('mongoose')).default;
  vi.spyOn(mongoose, 'startSession').mockImplementation(startSessionDouble as never);
  resetAllRateLimiters = (await import('../src/middleware/rateLimit.js')).resetAllRateLimiters;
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
  scheduled.length = 0;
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
  const a = addUser('A');
  addMember(project, a, 'member');
  const b = addUser('B');
  addMember(project, b, 'member');
  const task = addTask(project._id, owner._id);
  const base = `/api/projects/${project._id}/tasks`;
  return { owner, a, b, project, task, base, url: (user: Row, t: Row = task) => `${base}/${t._id}/assignees/${user._id}` };
};
type World = ReturnType<typeof world>;
const rowOf = (w: World, user: Row) => assignmentStore.assignments.find((r) => r.taskId === w.task._id && r.userId === user._id)!;
const assignedEvents = (w: World, user: Row) => activityLog.rows.filter((r) => r.type === 'task.assigned' && String(r.targetUserId) === String(user._id) && String(r.projectId) === String(w.project._id)).map((r) => r.eventId as string);

describe('assignedEventId: the event that made the row assigned (P8b)', () => {
  it('a new assignment records the id of its own task.assigned event, written in the same create', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const events = assignedEvents(w, w.a);
    expect(events).toHaveLength(1);
    expect(rowOf(w, w.a).assignedEventId).toBe(events[0]);
    expect(taskStore.calls.filter((c) => c === 'TaskAssignment.create')).toHaveLength(1);
    expect(taskStore.calls.filter((c) => c === 'TaskAssignment.findOneAndUpdate')).toEqual([]); // no second write to set it
  });

  it('removing and assigning again overwrites it with the NEW event; the old event no longer matches', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const first = rowOf(w, w.a).assignedEventId;
    await call('delete', w.url(w.a), w.b);
    expect(rowOf(w, w.a).assignedEventId).toBe(first); // an unassign leaves it (the row is removed, so nothing can match)
    await call('put', w.url(w.a), w.owner);
    const events = assignedEvents(w, w.a);
    expect(events).toHaveLength(2);
    expect(rowOf(w, w.a).assignedEventId).toBe(events[1]);
    expect(rowOf(w, w.a).assignedEventId).not.toBe(first);
  });

  it('a status change and an already-assigned repeat do not change it', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    const id = rowOf(w, w.a).assignedEventId;
    await call('patch', w.url(w.a), w.a, { status: 'doing' });
    await call('put', w.url(w.a), w.owner);
    expect(rowOf(w, w.a).assignedEventId).toBe(id);
    expect(assignedEvents(w, w.a)).toHaveLength(1);
  });

  it('is never returned by the API', async () => {
    const w = world();
    const res = await call('put', w.url(w.a), w.b);
    expect(JSON.stringify(res.body)).not.toMatch(/assignedEventId/);
    expect(JSON.stringify((await call('get', w.base, w.owner)).body)).not.toMatch(/assignedEventId/);
  });
});

describe('the detached notification call after an assignment (P8b)', () => {
  it('is made once for a new assignment, scoped to that task and target, AFTER the write', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    expect(scheduled).toHaveLength(1);
    expect((scheduled[0] as { scope: unknown }).scope).toEqual({ projectId: w.project._id, taskId: w.task._id, targetUserId: w.a._id });
    expect((scheduled[0] as { at: number }).at).toBeGreaterThan(taskStore.calls.indexOf('TaskAssignment.create'));
  });

  it('is made for a revive and not for an already-assigned repeat, a status change or an unassign', async () => {
    const w = world();
    await call('put', w.url(w.a), w.b);
    await call('put', w.url(w.a), w.owner); // already assigned: 200, no event
    await call('patch', w.url(w.a), w.a, { status: 'doing' });
    await call('delete', w.url(w.a), w.b);
    expect(scheduled).toHaveLength(1);
    await call('put', w.url(w.a), w.owner); // revive
    expect(scheduled).toHaveLength(2);
    expect((scheduled[1] as { scope: unknown }).scope).toEqual({ projectId: w.project._id, taskId: w.task._id, targetUserId: w.a._id });
  });

  it('is not made when the assignment is refused (stranger, archived project, unknown task, non-member target)', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    await call('put', w.url(w.a), stranger);
    await call('put', w.url(stranger), w.owner);
    await call('put', `${w.base}/${'0'.repeat(24)}/assignees/${w.a._id}`, w.owner);
    const archived = world({ status: 'archived' });
    await call('put', archived.url(archived.a), archived.owner);
    expect(scheduled).toEqual([]);
  });

  it('the answer does not depend on it: the same body whether or not a notification is scheduled', async () => {
    const w = world();
    const res = await call('put', w.url(w.a), w.b);
    expect(res.status).toBe(200);
    expect(res.body.task.assignees).toEqual([{ userId: w.a._id, status: 'todo', doneAt: null, assignedBy: w.b._id }]);
  });
});
