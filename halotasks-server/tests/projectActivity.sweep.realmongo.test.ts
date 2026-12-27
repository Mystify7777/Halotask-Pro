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
import { ACTIVITY_MAX_PER_PROJECT, ACTIVITY_RETENTION_DAYS } from '../src/config/projectLimits';
import { activityStore } from '../src/services/projectActivityOutbox';
import { sweepActivity } from '../src/services/projectActivitySweeper';
import { TEST_JWT_SECRET } from './testConfig';

// P6c: what only a REAL MongoDB can show about the sweeper and retention:
//   1. the TTL index exists on `at` with the retention seconds, and the TTL monitor really removes an entry older than that
//      (the server runs with ttlMonitorSleepSecs=1 so the test does not wait a minute);
//   2. the partial `outbox.0` indexes serve the sweeper's find, on all three hosts, and a sweep drains events stranded in each;
//   3. concurrent sweeps give one entry per event (unique eventId);
//   4. the per-project cap on a real collection: the index-only group finds the project, the skip/limit finds the cut, the native
//      deleteMany removes exactly the excess (ties on `at` broken by eventId), and another project is untouched;
//   5. the trigger endpoint end to end.
// tests/projectActivity.sweep.routes.test.ts covers the rules against strict doubles. Needs a MongoDB binary like the other
// *.realmongo tests (CI), and is not skipped when one is unavailable.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
const ORIGINAL_SECRET = process.env.ACTIVITY_SWEEP_CRON_SECRET;
const CRON = 'k'.repeat(40);
let mongoServer: MongoMemoryServer;
let app: Express;
let n = 0;
const mid = () => `sweep-${String((n += 1)).padStart(8, '0')}`;
const spies: Array<{ mockRestore: () => void }> = [];

const makeUser = async (name: string) => {
  const email = `${name}-${new mongoose.Types.ObjectId().toHexString()}@x.test`;
  const user = await User.create({ name, email, passwordHash: 'x' });
  const token = jwt.sign({ userId: user.id, email, name, tv: user.tokenVersion ?? 0 }, TEST_JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  return { id: user.id as string, auth: { Authorization: `Bearer ${token}` } };
};
const breakProjection = () => {
  spies.push(vi.spyOn(console, 'error').mockImplementation(() => undefined));
  const spy = vi.spyOn(activityStore, 'insert').mockRejectedValue(new Error('projection down'));
  spies.push(spy);
  return spy;
};
const feed = async () => (await ProjectActivity.find({}).lean()).map((row) => row.type).sort();
const pendingTotal = async () => {
  let total = 0;
  for (const model of [Project, ProjectTask, TaskAssignment]) {
    const rows = await model.collection.find({ 'outbox.0': { $exists: true } }).toArray();
    for (const row of rows) total += (row.outbox as unknown[]).length;
  }
  return total;
};
const stranded = async () => {
  const owner = await makeUser('owner');
  const member = await makeUser('member');
  const spy = breakProjection();
  const created = await request(app).post('/api/projects').set(owner.auth).send({ name: 'P' });
  const projectId = created.body.project.id as string;
  await ProjectMember.create({ projectId, userId: member.id, role: 'member', status: 'active' });
  const base = `/api/projects/${projectId}/tasks`;
  const task = (await request(app).post(base).set(owner.auth).send({ mutationId: mid(), title: 'T' })).body.task as { id: string };
  await request(app).put(`${base}/${task.id}/assignees/${member.id}`).set(owner.auth);
  await request(app).post(`${base}/${task.id}/close`).set(owner.auth).send({ mutationId: mid() });
  spy.mockRestore();
  return { projectId };
};
// Every timestamp here is relative to NOW, never a fixed calendar date: the activity collection has a TTL index (180 days), and
// MongoDB's TTL monitor really deletes expired rows during the test. Fixed dates in early 2026 became "older than 180 days" as the
// calendar moved on, and the rows vanished mid-test at random (one run per minute of the monitor).
const DAY = 24 * 60 * 60 * 1000;
const RECENT = () => Date.now() - DAY;

const entry = (projectId: string, i: number, at: Date, eventId = `${'0'.repeat(24 - String(i).length)}${i}`) => ({
  eventId, projectId: new mongoose.Types.ObjectId(projectId), type: 'task.edited', at, actorId: new mongoose.Types.ObjectId(), actorName: '',
});

beforeAll(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  process.env.ACTIVITY_SWEEP_CRON_SECRET = CRON;
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  mongoServer = await createMongoMemoryServer({ instance: { args: ['--setParameter', 'ttlMonitorSleepSecs=1'] } });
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
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));
afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
  if (ORIGINAL_SECRET === undefined) delete process.env.ACTIVITY_SWEEP_CRON_SECRET;
  else process.env.ACTIVITY_SWEEP_CRON_SECRET = ORIGINAL_SECRET;
});

describe('real MongoDB: retention by age', () => {
  it('the TTL index is on `at` with the retention seconds', async () => {
    const ttl = (await ProjectActivity.collection.indexes()).find((i) => JSON.stringify(i.key) === JSON.stringify({ at: 1 }));
    expect(ttl?.expireAfterSeconds).toBe(ACTIVITY_RETENTION_DAYS * 24 * 60 * 60);
  });

  it('the TTL monitor removes an entry older than the retention and keeps a newer one', async () => {
    const { projectId } = await stranded();
    const day = 24 * 60 * 60 * 1000;
    await ProjectActivity.collection.insertMany([
      entry(projectId, 1, new Date(Date.now() - (ACTIVITY_RETENTION_DAYS + 1) * day)),
      entry(projectId, 2, new Date(Date.now() - (ACTIVITY_RETENTION_DAYS - 1) * day)),
    ]);
    await vi.waitFor(async () => expect(await ProjectActivity.countDocuments({ eventId: entry(projectId, 1, new Date()).eventId })).toBe(0), { timeout: 30_000, interval: 500 });
    expect(await ProjectActivity.countDocuments({ eventId: entry(projectId, 2, new Date()).eventId })).toBe(1);
  }, 60_000);
});

describe('real MongoDB: the sweep', () => {
  it('drains events stranded in a project, a task and an assignment, and the outboxes are empty afterwards', async () => {
    await stranded();
    expect(await ProjectActivity.countDocuments({})).toBe(0);
    expect(await pendingTotal()).toBe(4);
    expect(await sweepActivity()).toEqual({ hosts: 3, drained: 4, failed: 0, trimmed: 0, complete: true });
    expect(await feed()).toEqual(['project.created', 'task.assigned', 'task.closed', 'task.created']);
    expect(await pendingTotal()).toBe(0);
  });

  it('concurrent sweeps give exactly one entry per event', async () => {
    await stranded();
    await Promise.all(Array.from({ length: 6 }, () => sweepActivity().catch(() => null)));
    expect(await ProjectActivity.countDocuments({})).toBe(4);
    expect(await pendingTotal()).toBe(0);
  });

  it('a sweep does not move rev, updatedAt or membershipRevision of any host', async () => {
    const { projectId } = await stranded();
    const snap = async () => JSON.stringify([
      await Project.collection.findOne({ _id: new mongoose.Types.ObjectId(projectId) }, { projection: { updatedAt: 1, membershipRevision: 1 } }),
      await ProjectTask.collection.find({}, { projection: { rev: 1, updatedAt: 1 } }).toArray(),
      await TaskAssignment.collection.find({}, { projection: { rev: 1, updatedAt: 1 } }).toArray(),
    ]);
    const before = await snap();
    await sweepActivity();
    expect(await snap()).toBe(before);
  });

  it('the trigger endpoint: 401 without the secret, 200 with it, and it drains', async () => {
    await stranded();
    expect((await request(app).post('/api/internal/activity/sweep')).status).toBe(401);
    const res = await request(app).post('/api/internal/activity/sweep').set({ Authorization: `Bearer ${CRON}` });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ hosts: 3, drained: 4, failed: 0, trimmed: 0, complete: true });
    expect(await ProjectActivity.countDocuments({})).toBe(4);
  });
});

describe('real MongoDB: the per-project cap', () => {
  it('keeps exactly the newest ACTIVITY_MAX_PER_PROJECT entries and deletes only the excess, in that project only', async () => {
    const a = new mongoose.Types.ObjectId().toHexString();
    const b = new mongoose.Types.ObjectId().toHexString();
    const start = RECENT();
    const rows = Array.from({ length: ACTIVITY_MAX_PER_PROJECT + 3 }, (_v, i) => entry(a, i, new Date(start + i * 1000), `a${String(i).padStart(23, '0')}`));
    const others = Array.from({ length: 10 }, (_v, i) => entry(b, i, new Date(start - 1_000_000 + i * 1000), `b${String(i).padStart(23, '0')}`));
    await ProjectActivity.collection.insertMany([...rows, ...others]);

    expect((await sweepActivity()).trimmed).toBe(3);
    expect(await ProjectActivity.countDocuments({ projectId: a })).toBe(ACTIVITY_MAX_PER_PROJECT);
    expect(await ProjectActivity.countDocuments({ projectId: b })).toBe(10);
    const oldest = await ProjectActivity.find({ projectId: a }).sort({ at: 1 }).limit(1).lean();
    expect(oldest[0].at.getTime()).toBe(start + 3 * 1000);
    expect((await sweepActivity()).trimmed).toBe(0);
  }, 60_000);

  it('entries with the same time: the cut is by eventId and never exceeds the excess', async () => {
    const a = new mongoose.Types.ObjectId().toHexString();
    const at = new Date(RECENT());
    await ProjectActivity.collection.insertMany(Array.from({ length: ACTIVITY_MAX_PER_PROJECT + 2 }, (_v, i) => entry(a, i, at, `t${String(i).padStart(23, '0')}`)));
    expect((await sweepActivity()).trimmed).toBe(2);
    const ids = (await ProjectActivity.find({ projectId: a }).lean()).map((row) => row.eventId).sort();
    expect(ids.length).toBe(ACTIVITY_MAX_PER_PROJECT);
    expect(ids[0]).toBe(`t${String(2).padStart(23, '0')}`);
  }, 60_000);

  it('the group that finds over-cap projects counts a project at the cap as fine', async () => {
    const a = new mongoose.Types.ObjectId().toHexString();
    const base = RECENT();
    await ProjectActivity.collection.insertMany(Array.from({ length: ACTIVITY_MAX_PER_PROJECT }, (_v, i) => entry(a, i, new Date(base + i), `c${String(i).padStart(23, '0')}`)));
    expect(await activityStore.overLimit(ACTIVITY_MAX_PER_PROJECT, 25)).toEqual([]);
    await ProjectActivity.collection.insertOne(entry(a, ACTIVITY_MAX_PER_PROJECT, new Date(base + 60 * 60 * 1000), `c${String(ACTIVITY_MAX_PER_PROJECT).padStart(23, '0')}`));
    expect(await activityStore.overLimit(ACTIVITY_MAX_PER_PROJECT, 25)).toEqual([a]);
  }, 60_000);
});
