import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMongoMemoryServer } from './helpers/mongoMemory';
import type { Express } from 'express';
import { resetAllRateLimiters } from '../src/middleware/rateLimit';
import Project from '../src/models/Project.model';
import ProjectActivity from '../src/models/ProjectActivity.model';
import ProjectMember from '../src/models/ProjectMember.model';
import ProjectTask from '../src/models/ProjectTask.model';
import TaskAssignment from '../src/models/TaskAssignment.model';
import User from '../src/models/User.model';
import { activityStore, drainHost } from '../src/services/projectActivityOutbox';
import { ACTIVITY_OUTBOX_CAPACITY } from '../src/config/projectLimits';
import { TEST_JWT_SECRET } from './testConfig';

// P6a: what only a REAL MongoDB can show about the activity outbox:
//   1. the indexes exist (unique eventId; the partial sweeper indexes);
//   2. a change and its event are one write: the event is in the stored document, and is removed only after its entry exists;
//   3. a projection that fails between the write and the drain loses nothing: the next drain produces the entry;
//   4. concurrent drains produce one entry per event (the unique eventId index);
//   5. the capacity condition on a real array (`outbox.49` must not exist): a full outbox refuses the write and changes nothing,
//      and concurrent writers at 49 pending cannot overshoot 50;
//   6. a drain and a read are not visible changes (rev and updatedAt stay);
//   7. assignment rows host their own events.
// tests/projectActivity.routes.test.ts covers the rules against strict doubles. Needs a MongoDB binary like the other *.realmongo
// tests (CI), and is not skipped when one is unavailable.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let mongoServer: MongoMemoryServer;
let app: Express;

const makeUser = async (name: string) => {
  const email = `${name}-${new mongoose.Types.ObjectId().toHexString()}@x.test`;
  const user = await User.create({ name, email, passwordHash: 'x' });
  const token = jwt.sign({ userId: user.id, email, name, tv: user.tokenVersion ?? 0 }, TEST_JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  return { id: user.id as string, auth: { Authorization: `Bearer ${token}` } };
};

let n = 0;
const mid = (label: string) => `${label}-${String((n += 1)).padStart(8, '0')}`;

const setup = async () => {
  const owner = await makeUser('owner');
  const member = await makeUser('member');
  const res = await request(app).post('/api/projects').set(owner.auth).send({ name: 'P' });
  const projectId = res.body.project.id as string;
  await ProjectMember.create({ projectId, userId: member.id, role: 'member', status: 'active' });
  return { owner, member, projectId, base: `/api/projects/${projectId}/tasks` };
};
type World = Awaited<ReturnType<typeof setup>>;

const newTask = async (w: World, title = 'T') => (await request(app).post(w.base).set(w.owner.auth).send({ mutationId: mid('create'), title })).body.task as { id: string };
const storedTask = (id: string) => ProjectTask.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });
const pending = async (id: string) => ((await storedTask(id))?.outbox ?? []) as Array<{ type: string; eventId: string }>;
// Task and assignment events only: the project's own events (project.created, from setup) are P6b's and not under test here.
const TASK_EVENTS = { $regex: '^(task|assignment)\\.' };
const types = async (projectId: string) => (await ProjectActivity.find({ projectId, type: TASK_EVENTS }).sort({ at: 1, eventId: 1 }).lean()).map((row) => row.type);
const close = (w: World, id: string) => request(app).post(`${w.base}/${id}/close`).set(w.owner.auth).send({ mutationId: mid('close') });
const host = (id: string) => ({ kind: 'task' as const, filter: { _id: new mongoose.Types.ObjectId(id) } });

const spies: Array<{ mockRestore: () => void }> = [];
const breakProjection = () => {
  spies.push(vi.spyOn(console, 'error').mockImplementation(() => undefined));
  const spy = vi.spyOn(activityStore, 'insert').mockRejectedValue(new Error('projection down'));
  spies.push(spy);
  return spy;
};

beforeAll(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([User.init(), Project.init(), ProjectMember.init(), ProjectTask.init(), TaskAssignment.init(), ProjectActivity.init()]);
});
beforeEach(async () => {
  resetAllRateLimiters();
  await Promise.all([
    User.deleteMany({}), Project.deleteMany({}), ProjectMember.deleteMany({}),
    ProjectTask.collection.deleteMany({}), TaskAssignment.collection.deleteMany({}), ProjectActivity.collection.deleteMany({}),
  ]);
});
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));
afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

describe('real MongoDB: indexes', () => {
  it('eventId is unique, the feed index exists, and both hosts carry the partial sweeper index', async () => {
    const activity = await ProjectActivity.collection.indexes();
    expect(activity.find((i) => JSON.stringify(i.key) === JSON.stringify({ eventId: 1 }))?.unique).toBe(true);
    expect(activity.find((i) => JSON.stringify(i.key) === JSON.stringify({ projectId: 1, at: -1, eventId: -1 }))).toBeDefined();
    for (const collection of [ProjectTask.collection, TaskAssignment.collection]) {
      const partial = (await collection.indexes()).find((i) => JSON.stringify(i.key) === JSON.stringify({ projectId: 1 }));
      expect(partial?.partialFilterExpression).toEqual({ 'outbox.0': { $exists: true } });
    }
  });

  it('the same eventId cannot be stored twice', async () => {
    const row = { eventId: 'e'.repeat(24), projectId: new mongoose.Types.ObjectId(), type: 'task.closed' as const, at: new Date(), actorId: new mongoose.Types.ObjectId() };
    await ProjectActivity.create(row);
    await expect(ProjectActivity.create(row)).rejects.toMatchObject({ code: 11000 });
  });
});

describe('real MongoDB: the event is part of the write', () => {
  it('create, edit, close: the entries exist and the stored outbox is empty again', async () => {
    const w = await setup();
    const task = await newTask(w);
    await request(app).patch(`${w.base}/${task.id}`).set(w.owner.auth).send({ mutationId: mid('edit'), title: 'Renamed' });
    await close(w, task.id);
    expect(await types(w.projectId)).toEqual(['task.created', 'task.edited', 'task.closed']);
    expect(await pending(task.id)).toEqual([]);
    const rows = await ProjectActivity.find({ projectId: w.projectId, type: TASK_EVENTS }).lean();
    expect(rows.every((row) => row.actorName === 'owner')).toBe(true);
  });

  it('a projection that fails after the commit loses nothing: the event is stored with the change and the next drain projects it', async () => {
    const w = await setup();
    const task = await newTask(w);
    const spy = breakProjection();
    const res = await close(w, task.id);
    expect(res.status).toBe(200);
    expect((await storedTask(task.id))?.status).toBe('closed');
    expect((await pending(task.id)).map((e) => e.type)).toEqual(['task.closed']);
    expect(await types(w.projectId)).toEqual(['task.created']); // the creation was projected inline before the projection went down
    spy.mockRestore();
    expect(await drainHost(host(task.id))).toBe(1);
    expect(await types(w.projectId)).toEqual(['task.created', 'task.closed']);
    expect(await drainHost(host(task.id))).toBe(0);
  });

  it('concurrent drains produce exactly one entry per event', async () => {
    const w = await setup();
    const task = await newTask(w);
    const spy = breakProjection();
    await close(w, task.id);
    spy.mockRestore();
    await Promise.all(Array.from({ length: 8 }, () => drainHost(host(task.id)).catch(() => 0)));
    expect(await ProjectActivity.countDocuments({ projectId: w.projectId, type: TASK_EVENTS })).toBe(2);
    expect(await pending(task.id)).toEqual([]);
  });

  it('a drain and a read are not visible changes: rev and updatedAt stay', async () => {
    const w = await setup();
    const task = await newTask(w);
    const spy = breakProjection();
    await close(w, task.id);
    spy.mockRestore();
    const before = await storedTask(task.id);
    await drainHost(host(task.id));
    await request(app).get(w.base).set(w.owner.auth);
    const after = await storedTask(task.id);
    expect([after?.rev, after?.updatedAt]).toEqual([before?.rev, before?.updatedAt]);
  });

  it('a replay of an applied mutation adds no second event', async () => {
    const w = await setup();
    const task = await newTask(w);
    const body = { mutationId: mid('close') };
    await Promise.all(Array.from({ length: 6 }, () => request(app).post(`${w.base}/${task.id}/close`).set(w.owner.auth).send(body)));
    expect(await types(w.projectId)).toEqual(['task.created', 'task.closed']);
  });

  it('assignments host their own events on the assignment row, not on the task', async () => {
    const w = await setup();
    const task = await newTask(w);
    const url = `${w.base}/${task.id}/assignees/${w.member.id}`;
    await request(app).put(url).set(w.owner.auth);
    await request(app).patch(url).set(w.member.auth).send({ status: 'doing' });
    await request(app).delete(url).set(w.owner.auth);
    expect(await types(w.projectId)).toEqual(['task.created', 'task.assigned', 'assignment.status', 'task.unassigned']);
    const row = await TaskAssignment.collection.findOne({});
    expect(row?.outbox ?? []).toEqual([]);
    expect((await storedTask(task.id))?.rev).toBe(0);
    const last = await ProjectActivity.findOne({ type: 'task.unassigned' }).lean();
    expect([last?.actorName, last?.targetName]).toEqual(['owner', 'member']);
  });
});

describe('real MongoDB: capacity (G5)', () => {
  const fillOutbox = async (id: string, count: number) => {
    const actorId = new mongoose.Types.ObjectId();
    const events = Array.from({ length: count }, () => ({ eventId: new mongoose.Types.ObjectId().toHexString(), type: 'task.edited', at: new Date(), actorId, data: { title: 'T', fields: ['title'] } }));
    await ProjectTask.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { outbox: events } });
  };

  it('a full outbox that cannot be drained refuses the write with 503 and changes nothing', async () => {
    const w = await setup();
    const task = await newTask(w);
    breakProjection();
    await fillOutbox(task.id, ACTIVITY_OUTBOX_CAPACITY);
    const before = await storedTask(task.id);
    const res = await close(w, task.id);
    expect([res.status, res.body.code]).toEqual([503, 'ACTIVITY_BACKLOG']);
    expect(await storedTask(task.id)).toEqual(before);
  });

  it('a full outbox that can be drained is drained and the write then succeeds', async () => {
    const w = await setup();
    const task = await newTask(w);
    await fillOutbox(task.id, ACTIVITY_OUTBOX_CAPACITY);
    const res = await close(w, task.id);
    expect(res.status).toBe(200);
    expect(await pending(task.id)).toEqual([]);
    expect(await ProjectActivity.countDocuments({ type: 'task.edited' })).toBe(ACTIVITY_OUTBOX_CAPACITY);
  });

  it('concurrent writers with 49 pending cannot overshoot 50: exactly one gets in', async () => {
    const w = await setup();
    const task = await newTask(w);
    breakProjection();
    await fillOutbox(task.id, ACTIVITY_OUTBOX_CAPACITY - 1);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => request(app).patch(`${w.base}/${task.id}`).set(w.owner.auth).send({ mutationId: mid('edit'), title: `Title ${i}` })),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 503).every((r) => r.body.code === 'ACTIVITY_BACKLOG')).toBe(true);
    expect(await pending(task.id)).toHaveLength(ACTIVITY_OUTBOX_CAPACITY);
  });
});
