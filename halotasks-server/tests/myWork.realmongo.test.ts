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
import { loadMyOpenAssignments, MY_OPEN_STATUSES, myOpenAssignmentsQuery } from '../src/services/projectAssignmentReads';
import { MY_WORK_ASSIGNMENT_READ_CAP } from '../src/utils/myWork';
import { TEST_JWT_SECRET } from './testConfig';

// P7a: what only a REAL MongoDB can show about My Work:
//   1. the declared `userWork` index is really built, and each assignment query is served by it in its own order (winning plan
//      only: an IXSCAN of userWork, no in-memory SORT, no COLLSCAN) AND examines only what it returns: executionStats
//      totalKeysExamined / totalDocsExamined stay within the limit (plus one seek per project) although the viewer has thousands
//      of done rows and other users have thousands more;
//   2. the join (active membership -> assignments -> open tasks) returns exactly the inclusion rule over real documents, with
//      ObjectId casting of the ids in `$in`;
//   3. the 1,000-row bound reports `truncated`.
// tests/myWork.routes.test.ts covers the rules against strict doubles. Needs a MongoDB binary like the other *.realmongo tests
// (CI), and is not skipped when one is unavailable.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let mongoServer: MongoMemoryServer;
let app: Express;
let n = 0;
const mid = () => `work-${String((n += 1)).padStart(8, '0')}`;
const oid = () => new mongoose.Types.ObjectId();

const makeUser = async (name: string) => {
  const email = `${name}-${oid().toHexString()}@x.test`;
  const user = await User.create({ name, email, passwordHash: 'x' });
  const token = jwt.sign({ userId: user.id, email, name, tv: user.tokenVersion ?? 0 }, TEST_JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  return { id: user.id as string, auth: { Authorization: `Bearer ${token}` } };
};
type Viewer = Awaited<ReturnType<typeof makeUser>>;
const work = (viewer: Viewer) => request(app).get('/api/me/work').set(viewer.auth);

const newProject = async (owner: Viewer, name = 'P') => {
  const res = await request(app).post('/api/projects').set(owner.auth).send({ name });
  expect(res.status).toBe(201);
  return res.body.project.id as string;
};
const newTask = async (owner: Viewer, projectId: string, title: string, extra: object = {}) => {
  const res = await request(app).post(`/api/projects/${projectId}/tasks`).set(owner.auth).send({ mutationId: mid(), title, ...extra });
  expect(res.status).toBe(201);
  return res.body.task.id as string;
};
const assignSelf = async (owner: Viewer, projectId: string, taskId: string) => {
  const res = await request(app).put(`/api/projects/${projectId}/tasks/${taskId}/assignees/${owner.id}`).set(owner.auth);
  expect([200, 201]).toContain(res.status);
};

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

describe('real MongoDB: My Work', () => {
  it('the userWork index is built with the declared key', async () => {
    const indexes = (await TaskAssignment.collection.indexes()) as Array<{ name: string; key: Record<string, number> }>;
    const found = indexes.find((index) => index.name === 'userWork');
    // key ORDER matters for an index: compare the ordered entries
    expect(Object.entries(found?.key ?? {})).toEqual([['userId', 1], ['status', 1], ['removedAt', 1], ['projectId', 1], ['_id', 1]]);
  });

  it('lists exactly the inclusion rule over real documents', async () => {
    const owner = await makeUser('owner');
    const stranger = await makeUser('stranger');
    const projectId = await newProject(owner, 'Apollo');
    const keep = await newTask(owner, projectId, 'keep', { dueDate: '2026-12-24', dueTime: '17:30' });
    const undated = await newTask(owner, projectId, 'undated');
    const closed = await newTask(owner, projectId, 'closed');
    const deleted = await newTask(owner, projectId, 'deleted');
    const done = await newTask(owner, projectId, 'done');
    const removed = await newTask(owner, projectId, 'removed');
    const notMine = await newTask(owner, projectId, 'not mine');
    for (const id of [keep, undated, closed, deleted, done, removed]) await assignSelf(owner, projectId, id);
    await request(app).post(`/api/projects/${projectId}/tasks/${closed}/close`).set(owner.auth).send({ mutationId: mid() });
    await request(app).post(`/api/projects/${projectId}/tasks/${deleted}/delete`).set(owner.auth).send({ mutationId: mid() });
    await request(app).patch(`/api/projects/${projectId}/tasks/${done}/assignees/${owner.id}`).set(owner.auth).send({ status: 'done' });
    await request(app).delete(`/api/projects/${projectId}/tasks/${removed}/assignees/${owner.id}`).set(owner.auth);
    // another person's assignment on a task, written straight in: never the owner's
    await TaskAssignment.collection.insertOne({ projectId: new mongoose.Types.ObjectId(projectId), taskId: new mongoose.Types.ObjectId(notMine), userId: new mongoose.Types.ObjectId(stranger.id), assignedBy: new mongoose.Types.ObjectId(owner.id), status: 'todo', rev: 0 });

    const res = await work(owner);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      work: [
        { taskId: keep, projectId, projectName: 'Apollo', title: 'keep', priority: 'medium', dueDate: '2026-12-24T00:00:00.000Z', dueTime: '17:30', myStatus: 'todo' },
        { taskId: undated, projectId, projectName: 'Apollo', title: 'undated', priority: 'medium', dueDate: null, dueTime: null, myStatus: 'todo' },
      ],
      truncated: false,
    });
    expect((await work(stranger)).body).toEqual({ work: [], truncated: false }); // not a member of the project: nothing
  });

  it('an archived project, and a member who left, drop out and come back', async () => {
    const owner = await makeUser('owner');
    const projectId = await newProject(owner);
    const task = await newTask(owner, projectId, 'T');
    await assignSelf(owner, projectId, task);
    expect((await work(owner)).body.work).toHaveLength(1);
    await request(app).post(`/api/projects/${projectId}/archive`).set(owner.auth);
    expect((await work(owner)).body.work).toHaveLength(0);
    await request(app).post(`/api/projects/${projectId}/unarchive`).set(owner.auth);
    expect((await work(owner)).body.work).toHaveLength(1);
    await ProjectMember.collection.updateOne({ projectId: new mongoose.Types.ObjectId(projectId), userId: new mongoose.Types.ObjectId(owner.id) }, { $set: { status: 'left' } });
    expect((await work(owner)).body.work).toHaveLength(0);
  });

  // Walks an explain result and returns every stage of the WINNING plan.
  const winningStages = (plan: unknown): Array<{ stage?: string; indexName?: string }> => {
    const stages: Array<{ stage?: string; indexName?: string }> = [];
    const walk = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const record = node as { stage?: string; indexName?: string; inputStage?: unknown; inputStages?: unknown[] };
      stages.push({ stage: record.stage, indexName: record.indexName });
      walk(record.inputStage);
      record.inputStages?.forEach(walk);
    };
    walk((plan as { queryPlanner: { winningPlan: unknown } }).queryPlanner.winningPlan);
    return stages;
  };

  it('the assignment queries are served by userWork in order, with no sort, and examine only open rows however many done rows there are', async () => {
    const viewer = new mongoose.Types.ObjectId();
    const projects = Array.from({ length: 5 }, () => oid());
    // Many other users' rows, and a long DONE history for the viewer in the same projects: a scan, another index or a filter on
    // status after the sort key would each have to read them. 60 open rows are the only ones the viewer should cost.
    const rows = [
      ...Array.from({ length: 4000 }, () => ({ projectId: projects[Math.floor(Math.random() * 5)], taskId: oid(), userId: oid(), assignedBy: oid(), status: 'todo', rev: 0 })),
      ...Array.from({ length: 3000 }, (_v, i) => ({ projectId: projects[i % 5], taskId: oid(), userId: viewer, assignedBy: oid(), status: 'done', rev: 0 })),
      ...Array.from({ length: 60 }, (_v, i) => ({ projectId: projects[i % 5], taskId: oid(), userId: viewer, assignedBy: oid(), status: i % 2 === 0 ? 'todo' : 'doing', rev: 0 })),
    ];
    await TaskAssignment.collection.insertMany(rows as never);
    for (const status of MY_OPEN_STATUSES) {
      const plan = await myOpenAssignmentsQuery(String(viewer), projects.map(String), status, MY_WORK_ASSIGNMENT_READ_CAP + 1).explain('executionStats');
      // Only the WINNING plan counts: explain also lists rejected plans, which may contain a blocking SORT or a COLLSCAN.
      const stages = winningStages(plan);
      const scans = stages.filter((s) => s.stage === 'IXSCAN');
      expect(scans.length).toBeGreaterThan(0);
      expect(scans.every((s) => s.indexName === 'userWork')).toBe(true);
      expect(stages.map((s) => s.stage)).not.toContain('SORT');
      expect(stages.map((s) => s.stage)).not.toContain('COLLSCAN');
      // The scan bound: 30 open rows of this status exist. Keys examined may exceed them only by a seek per project interval; the
      // 3,000 done rows and 4,000 other users' rows must not be touched.
      const stats = (plan as unknown as { executionStats: { nReturned: number; totalKeysExamined: number; totalDocsExamined: number } }).executionStats;
      expect(stats.nReturned).toBe(30);
      expect(stats.totalKeysExamined).toBeLessThanOrEqual(stats.nReturned + projects.length + 1);
      expect(stats.totalDocsExamined).toBe(stats.nReturned);
    }
  });

  it('at the read cap the scan stops at the limit: examined keys are bounded by it, not by how many open rows exist', async () => {
    const viewer = new mongoose.Types.ObjectId();
    const projects = Array.from({ length: 3 }, () => oid());
    await TaskAssignment.collection.insertMany(
      Array.from({ length: MY_WORK_ASSIGNMENT_READ_CAP * 2 }, (_v, i) => ({ projectId: projects[i % 3], taskId: oid(), userId: viewer, assignedBy: oid(), status: 'todo', rev: 0 })) as never,
    );
    const limit = MY_WORK_ASSIGNMENT_READ_CAP + 1;
    const plan = await myOpenAssignmentsQuery(String(viewer), projects.map(String), 'todo', limit).explain('executionStats');
    const stats = (plan as unknown as { executionStats: { nReturned: number; totalKeysExamined: number; totalDocsExamined: number } }).executionStats;
    expect(stats.nReturned).toBe(limit);
    expect(stats.totalKeysExamined).toBeLessThanOrEqual(limit + projects.length + 1);
    expect(stats.totalDocsExamined).toBeLessThanOrEqual(limit);
  });

  it('the merged read is exactly the first `limit` open rows in (projectId, _id) order, done and removed rows never included', async () => {
    const viewer = new mongoose.Types.ObjectId();
    const projects = Array.from({ length: 4 }, () => oid());
    const docs = Array.from({ length: 90 }, (_v, i) => ({
      _id: oid(),
      projectId: projects[i % 4],
      taskId: oid(),
      userId: viewer,
      assignedBy: oid(),
      status: ['todo', 'doing', 'done'][i % 3],
      removedAt: i % 10 === 0 ? new Date() : null,
      rev: 0,
    }));
    await TaskAssignment.collection.insertMany(docs as never);
    const open = docs.filter((d) => d.status !== 'done' && d.removedAt === null);
    const expected = [...open].sort((a, b) => (String(a.projectId) === String(b.projectId) ? String(a._id).localeCompare(String(b._id)) : String(a.projectId).localeCompare(String(b.projectId))));
    const got = await loadMyOpenAssignments(String(viewer), projects.map(String), 25);
    expect(got.map((row) => String(row._id))).toEqual(expected.slice(0, 25).map((d) => String(d._id)));
    expect((await loadMyOpenAssignments(String(viewer), projects.map(String), 1000)).map((row) => String(row._id))).toEqual(expected.map((d) => String(d._id)));
  });

  it('more assignment rows than the read cap: truncated is true', async () => {
    const owner = await makeUser('owner');
    const projectId = await newProject(owner);
    const projectOid = new mongoose.Types.ObjectId(projectId);
    // rows of tasks that do not exist: they count against the cap but list nothing
    await TaskAssignment.collection.insertMany(
      Array.from({ length: MY_WORK_ASSIGNMENT_READ_CAP + 1 }, () => ({ projectId: projectOid, taskId: oid(), userId: new mongoose.Types.ObjectId(owner.id), assignedBy: oid(), status: 'todo', rev: 0 })) as never,
    );
    expect((await work(owner)).body).toEqual({ work: [], truncated: true });
  });
});
