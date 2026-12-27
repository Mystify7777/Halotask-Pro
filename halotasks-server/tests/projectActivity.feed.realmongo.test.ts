import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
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
import { TEST_JWT_SECRET } from './testConfig';

// P6d: what only a REAL MongoDB can show about the activity feed route:
//   1. the keyset condition ($or on (at, eventId)) walks a real collection exactly once, in order, through ties on `at`, and
//      ObjectId casting of projectId works (a string id in the route, an ObjectId in the documents);
//   2. the feed query is served by the feed index in its own order, with no in-memory sort stage;
//   3. a project's feed never contains another project's entries;
//   4. the route is a pure read: no document of any collection changes (hash before/after) and a pending outbox event is NOT drained;
//   5. what the real write paths recorded comes back with the contract's shape.
// tests/projectActivity.feed.routes.test.ts covers the rules against strict doubles. Needs a MongoDB binary like the other
// *.realmongo tests (CI), and is not skipped when one is unavailable.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let mongoServer: MongoMemoryServer;
let app: Express;
let n = 0;
const mid = () => `feed-${String((n += 1)).padStart(8, '0')}`;

const makeUser = async (name: string) => {
  const email = `${name}-${new mongoose.Types.ObjectId().toHexString()}@x.test`;
  const user = await User.create({ name, email, passwordHash: 'x' });
  const token = jwt.sign({ userId: user.id, email, name, tv: user.tokenVersion ?? 0 }, TEST_JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  return { id: user.id as string, auth: { Authorization: `Bearer ${token}` } };
};
const ID = (i: number) => i.toString(16).padStart(24, '0');
const entry = (projectId: string, i: number, at: number) => ({
  eventId: ID(i), projectId: new mongoose.Types.ObjectId(projectId), type: 'task.edited', at: new Date(at), actorId: new mongoose.Types.ObjectId(), actorName: 'A', data: { title: `T${i}`, fields: ['title'] },
});
// Relative to now, not a calendar date: ProjectActivity has a 180-day TTL index, and the TTL monitor deletes rows older than that
// while a test runs (a fixed 2026-06-01 stopped being "recent" and made these tests time bombs). Only differences from T0 matter.
const T0 = Date.now() - 24 * 60 * 60 * 1000;
const page = async (owner: { auth: Record<string, string> }, projectId: string, query = '') => request(app).get(`/api/projects/${projectId}/activity${query}`).set(owner.auth);

beforeAll(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([User.init(), Project.init(), ProjectMember.init(), ProjectTask.init(), TaskAssignment.init(), ProjectActivity.init()]);
}, 120_000);
beforeEach(async () => {
  resetAllRateLimiters();
  await Promise.all([
    User.deleteMany({}), Project.deleteMany({}), ProjectMember.deleteMany({}),
    ProjectTask.collection.deleteMany({}), TaskAssignment.collection.deleteMany({}), ProjectActivity.collection.deleteMany({}),
  ]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

const newProject = async (owner: { auth: Record<string, string> }) => {
  const res = await request(app).post('/api/projects').set(owner.auth).send({ name: 'P' });
  expect(res.status).toBe(201);
  return res.body.project.id as string;
};

describe('real MongoDB: the activity feed', () => {
  it('walks every entry exactly once, newest first, through ties on `at`, for several page sizes', async () => {
    const owner = await makeUser('owner');
    const projectId = await newProject(owner);
    await ProjectActivity.collection.deleteMany({});
    await ProjectActivity.collection.insertMany(Array.from({ length: 23 }, (_v, i) => entry(projectId, i + 1, T0 + Math.floor(i / 3) * 1000))); // triples share a time
    const all = (await page(owner, projectId, '?limit=50')).body.activity.map((e: { id: string }) => e.id);
    expect(all.length).toBe(23);
    const expected = (await ProjectActivity.find({ projectId }).sort({ at: -1, eventId: -1 }).lean()).map((row) => row.eventId);
    expect(all).toEqual(expected);
    for (const size of [1, 2, 5, 22, 23, 24]) {
      const got: string[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < 40; i += 1) {
        const res: Awaited<ReturnType<typeof page>> = await page(owner, projectId, `?limit=${size}${cursor ? `&before=${cursor}` : ''}`);
        expect(res.status).toBe(200);
        got.push(...res.body.activity.map((e: { id: string }) => e.id));
        cursor = res.body.nextCursor;
        if (cursor === null) break;
      }
      expect(got).toEqual(expected);
    }
  });

  it("another project's entries never appear", async () => {
    const owner = await makeUser('owner');
    const other = await makeUser('other');
    const mine = await newProject(owner);
    const theirs = await newProject(other);
    await ProjectActivity.collection.deleteMany({});
    await ProjectActivity.collection.insertMany([entry(mine, 1, T0), entry(theirs, 2, T0 + 1), entry(mine, 3, T0 + 2), entry(theirs, 4, T0 + 3)]);
    const res = await page(owner, mine, '?limit=50');
    expect(res.body.activity.map((e: { id: string }) => e.id)).toEqual([ID(3), ID(1)]);
  });

  it('the feed query is served by the feed index in its own order, with no in-memory sort', async () => {
    const owner = await makeUser('owner');
    const projectId = await newProject(owner);
    const plan = await ProjectActivity.find({ projectId, $or: [{ at: { $lt: new Date(T0) } }, { at: new Date(T0), eventId: { $lt: ID(5) } }] })
      .sort({ at: -1, eventId: -1 })
      .limit(31)
      .explain('queryPlanner');
    // Only the WINNING plan counts: explain also lists rejected plans, and those do contain a blocking SORT. The winner may merge
    // the two index scans of the $or (SORT_MERGE keeps the index order, it is not a blocking sort) but never sorts in memory.
    const stages: Array<{ stage?: string; indexName?: string }> = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const record = node as { stage?: string; indexName?: string; inputStage?: unknown; inputStages?: unknown[] };
      stages.push({ stage: record.stage, indexName: record.indexName });
      walk(record.inputStage);
      record.inputStages?.forEach(walk);
    };
    walk((plan as unknown as { queryPlanner: { winningPlan: unknown } }).queryPlanner.winningPlan);
    expect(stages.some((s) => s.stage === 'IXSCAN' && s.indexName === 'projectId_1_at_-1_eventId_-1')).toBe(true);
    expect(stages.filter((s) => s.stage === 'IXSCAN').every((s) => s.indexName === 'projectId_1_at_-1_eventId_-1')).toBe(true);
    expect(stages.map((s) => s.stage)).not.toContain('SORT');
    expect(stages.map((s) => s.stage)).not.toContain('COLLSCAN');
  });

  it('is a pure read: nothing changes, and a pending outbox event is not drained', async () => {
    const owner = await makeUser('owner');
    const projectId = await newProject(owner);
    const base = `/api/projects/${projectId}/tasks`;
    const task = (await request(app).post(base).set(owner.auth).send({ mutationId: mid(), title: 'T' })).body.task as { id: string };
    // Strand an event in the task's outbox directly (as if the projection had failed).
    await ProjectTask.collection.updateOne(
      { _id: new mongoose.Types.ObjectId(task.id) },
      { $push: { outbox: { eventId: ID(777), type: 'task.closed', at: new Date(T0), actorId: new mongoose.Types.ObjectId(owner.id), data: { title: 'T' } } } } as never,
    );
    const snapshot = async () =>
      JSON.stringify([
        await Project.collection.find({}).toArray(),
        await ProjectMember.collection.find({}).toArray(),
        await ProjectTask.collection.find({}).toArray(),
        await TaskAssignment.collection.find({}).toArray(),
        await ProjectActivity.collection.find({}).sort({ eventId: 1 }).toArray(),
      ]);
    const before = await snapshot();
    const res = await page(owner, projectId, '?limit=50');
    expect(res.status).toBe(200);
    expect(res.body.activity.map((e: { type: string }) => e.type)).not.toContain('task.closed');
    expect(await snapshot()).toBe(before);
  });

  it('what the real write paths recorded comes back in the contract shape, with names and the task id', async () => {
    const owner = await makeUser('owner');
    const projectId = await newProject(owner);
    const base = `/api/projects/${projectId}/tasks`;
    const task = (await request(app).post(base).set(owner.auth).send({ mutationId: mid(), title: 'Plan' })).body.task as { id: string };
    await request(app).patch(`${base}/${task.id}`).set(owner.auth).send({ mutationId: mid(), priority: 'high' });
    const res = await page(owner, projectId, '?limit=50');
    expect(res.body.activity.map((e: { type: string }) => e.type)).toEqual(['task.edited', 'task.created', 'project.created']);
    expect(res.body.activity[0]).toMatchObject({ actor: { id: owner.id, name: 'owner' }, taskId: task.id, data: { title: 'Plan', fields: ['priority'] } });
    expect(res.body.nextCursor).toBeNull();
  });
});
