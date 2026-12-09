import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Express } from 'express';
import { resetAllRateLimiters } from '../src/middleware/rateLimit';
import Project from '../src/models/Project.model';
import ProjectMember from '../src/models/ProjectMember.model';
import ProjectTask from '../src/models/ProjectTask.model';
import User from '../src/models/User.model';
import { TEST_JWT_SECRET } from './testConfig';

// P5a: what only a REAL MongoDB can show about project tasks:
//   1. the declared indexes exist, and the unique partial create-dedupe index really refuses a second task for one
//      (project, creator, mutationId), including under concurrent creates;
//   2. the conditional writes: concurrent close/reopen, concurrent edits (the #62 field check and its pinned filter),
//      concurrent replays of one mutation apply once;
//   3. the marker window rotates in the same write;
//   4. the revision property (R2): N concurrent committed changes raise the sum of `rev` by exactly N and every one moves the
//      version token;
//   5. the model's own dueTime/dueDate guard on the real findOneAndUpdate path.
// tests/projectTasks.routes.test.ts covers the routes against strict doubles. Needs a MongoDB binary like the other
// *.realmongo tests (CI), and is not skipped when one is unavailable.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
let mongoServer: MongoMemoryServer;
let app: Express;

const makeUser = async (name: string) => {
  const email = `${name}-${new mongoose.Types.ObjectId().toHexString()}@x.test`;
  const user = await User.create({ name, email, passwordHash: 'x' });
  const token = jwt.sign({ userId: user.id, email, name, tv: user.tokenVersion ?? 0 }, TEST_JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  return { id: user.id as string, auth: { Authorization: `Bearer ${token}` } };
};
type Account = Awaited<ReturnType<typeof makeUser>>;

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

const post = (w: World, user: Account, path: string, body: object) => request(app).post(`${w.base}${path}`).set(user.auth).send(body);
const patch = (w: World, user: Account, id: string, body: object) => request(app).patch(`${w.base}/${id}`).set(user.auth).send(body);
const newTask = async (w: World, extra: object = {}) => (await post(w, w.owner, '', { mutationId: mid('create'), title: 'T', ...extra })).body.task as { id: string };
const stored = async (id: string) => ProjectTask.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });
const sums = async (projectId: string) => {
  const [g] = await ProjectTask.aggregate([{ $match: { projectId: new mongoose.Types.ObjectId(projectId) } }, { $group: { _id: null, count: { $sum: 1 }, revSum: { $sum: '$rev' } } }]);
  return { count: (g?.count ?? 0) as number, revSum: (g?.revSum ?? 0) as number };
};
const version = async (w: World) => (await request(app).get(w.base).set(w.owner.auth)).body.version as string;

beforeAll(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([User.init(), Project.init(), ProjectMember.init(), ProjectTask.init()]);
});
beforeEach(async () => {
  resetAllRateLimiters();
  await Promise.all([User.deleteMany({}), Project.deleteMany({}), ProjectMember.deleteMany({}), ProjectTask.collection.deleteMany({})]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

describe('real MongoDB: indexes and create dedupe', () => {
  it('the declared indexes exist; the create-dedupe index is unique and partial', async () => {
    const indexes = await ProjectTask.collection.indexes();
    const byKey = (key: object) => indexes.find((i) => JSON.stringify(i.key) === JSON.stringify(key));
    expect(byKey({ projectId: 1, status: 1, deletedAt: 1, createdAt: 1 })).toBeDefined();
    expect(byKey({ projectId: 1, rev: 1 })).toBeDefined();
    const dedupe = byKey({ projectId: 1, createdBy: 1, createMutationId: 1 });
    expect(dedupe?.unique).toBe(true);
    expect(dedupe?.partialFilterExpression).toEqual({ createMutationId: { $type: 'string' } });
  });

  it('ten concurrent creates with one mutationId make ONE task: one 201, the rest 200 with the same id', async () => {
    const w = await setup();
    const body = { mutationId: mid('create'), title: 'Race' };
    const results = await Promise.all(Array.from({ length: 10 }, () => post(w, w.owner, '', body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.every((r) => r.status === 201 || r.status === 200)).toBe(true);
    expect(new Set(results.map((r) => r.body.task.id)).size).toBe(1);
    expect(await ProjectTask.collection.countDocuments({})).toBe(1);
  });

  it('the same id with another payload is refused even when it races', async () => {
    const w = await setup();
    const id = mid('create');
    const results = await Promise.all(['A', 'B', 'A', 'B'].map((title) => post(w, w.owner, '', { mutationId: id, title })));
    expect(await ProjectTask.collection.countDocuments({})).toBe(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.code === 'MUTATION_ID_REUSED')).toBe(true);
  });
});

describe('real MongoDB: conditional writes', () => {
  it('concurrent close and reopen from open converge: every response is 200 and rev equals the writes that applied', async () => {
    const w = await setup();
    const task = await newTask(w);
    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => post(w, w.owner, `/${task.id}/close`, { mutationId: mid('close') })),
      ...Array.from({ length: 4 }, () => post(w, w.member, `/${task.id}/reopen`, { mutationId: mid('reopen') })),
    ]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    const row = await stored(task.id);
    expect(['open', 'closed']).toContain(row?.status);
    // closedAt/closedBy exist exactly when closed
    expect([row?.status === 'closed', row?.closedAt !== undefined, row?.closedBy !== undefined]).toEqual([row?.status === 'closed', row?.status === 'closed', row?.status === 'closed']);
    expect(row?.appliedMutations).toHaveLength(row?.rev);
  });

  it('ten concurrent copies of ONE edit apply once (rev 1) and answer 200', async () => {
    const w = await setup();
    const task = await newTask(w);
    const body = { mutationId: mid('edit'), title: 'Once' };
    const results = await Promise.all(Array.from({ length: 10 }, () => patch(w, w.member, task.id, body)));
    expect(results.every((r) => r.status === 200 && r.body.task.title === 'Once')).toBe(true);
    expect((await stored(task.id))?.rev).toBe(1);
  });

  it('two members editing DIFFERENT fields with base both apply; the SAME field from the same base: one applies, one conflicts', async () => {
    const w = await setup();
    const task = await newTask(w, { description: 'd0' });
    const different = await Promise.all([
      patch(w, w.owner, task.id, { mutationId: mid('e'), title: 'Owner title', base: { title: 'T' } }),
      patch(w, w.member, task.id, { mutationId: mid('e'), description: 'Member description', base: { description: 'd0' } }),
    ]);
    expect(different.map((r) => r.status)).toEqual([200, 200]);
    expect(await stored(task.id)).toMatchObject({ title: 'Owner title', description: 'Member description' });

    const same = await Promise.all([
      patch(w, w.owner, task.id, { mutationId: mid('e'), priority: 'high', base: { priority: 'medium' } }),
      patch(w, w.member, task.id, { mutationId: mid('e'), priority: 'low', base: { priority: 'medium' } }),
    ]);
    expect(same.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(same.find((r) => r.status === 409)?.body.code).toBe('TASK_FIELD_CONFLICT');
    expect(['high', 'low']).toContain((await stored(task.id))?.priority);
  });

  it('the marker window rotates in the same write: 55 edits keep the last 50', async () => {
    const w = await setup();
    const task = await newTask(w);
    for (let i = 0; i < 55; i += 1) expect((await patch(w, w.owner, task.id, { mutationId: `edit-${String(i).padStart(4, '0')}`, title: `T${i}` })).status).toBe(200);
    const markers = ((await stored(task.id))?.appliedMutations ?? []) as Array<{ id: string }>;
    expect(markers).toHaveLength(50);
    expect([markers[0].id, markers[49].id]).toEqual(['edit-0005', 'edit-0054']);
  });

  it('delete and restore against the real filters; a task of another project is 404', async () => {
    const w = await setup();
    const other = await setup();
    const task = await newTask(w);
    expect((await post(w, w.member, `/${task.id}/delete`, { mutationId: mid('d') })).status).toBe(200);
    expect((await post(w, w.member, `/${task.id}/restore`, { mutationId: mid('r') })).status).toBe(403);
    expect((await post(w, w.owner, `/${task.id}/restore`, { mutationId: mid('r') })).body.task.deletedAt).toBeNull();
    expect((await post(other, other.owner, `/${task.id}/close`, { mutationId: mid('c') })).status).toBe(404);
    expect((await stored(task.id))?.status).toBe('open');
  });
});

describe('real MongoDB: marker scope and recorded no-ops', () => {
  it('two members sending the SAME mutation id concurrently both apply (the filter is scoped to id AND actor)', async () => {
    const w = await setup();
    const task = await newTask(w);
    const id = mid('shared');
    const results = await Promise.all([patch(w, w.owner, task.id, { mutationId: id, title: 'Same' }), patch(w, w.member, task.id, { mutationId: id, title: 'Same' })]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const row = await stored(task.id);
    expect(row?.rev).toBe(2); // neither was swallowed as the other's replay
    expect((row?.appliedMutations as Array<{ id: string; by: mongoose.Types.ObjectId }>).map((m) => [m.id, String(m.by)].join(':')).sort()).toEqual([`${id}:${w.owner.id}`, `${id}:${w.member.id}`].sort());
    // each actor's own retry is a replay: no third write
    await patch(w, w.owner, task.id, { mutationId: id, title: 'Same' });
    await patch(w, w.member, task.id, { mutationId: id, title: 'Same' });
    expect((await stored(task.id))?.rev).toBe(2);
    // the same actor with another payload under the same id is refused
    const reuse = await patch(w, w.owner, task.id, { mutationId: id, title: 'Other' });
    expect([reuse.status, reuse.body.code]).toEqual([409, 'MUTATION_ID_REUSED']);
  });

  it('a recorded no-op stays a replay after the state changes: close, reopen, restore', async () => {
    const w = await setup();
    const task = await newTask(w);
    await post(w, w.owner, `/${task.id}/close`, { mutationId: mid('c') });
    const closeId = mid('close');
    expect((await post(w, w.owner, `/${task.id}/close`, { mutationId: closeId })).status).toBe(200); // no-op, recorded
    expect((await stored(task.id))?.rev).toBe(2);
    await post(w, w.member, `/${task.id}/reopen`, { mutationId: mid('o') });
    await post(w, w.owner, `/${task.id}/close`, { mutationId: closeId }); // the delayed retry
    expect((await stored(task.id))?.status).toBe('open');

    const restoreId = mid('restore');
    expect((await post(w, w.owner, `/${task.id}/restore`, { mutationId: restoreId })).status).toBe(200); // not deleted: recorded no-op
    await post(w, w.member, `/${task.id}/delete`, { mutationId: mid('d') });
    await post(w, w.owner, `/${task.id}/restore`, { mutationId: restoreId });
    expect((await stored(task.id))?.deletedAt).toBeDefined();
  });

  it('concurrent closes: every request answers 200, the task is closed once, every request left exactly one marker', async () => {
    const w = await setup();
    const task = await newTask(w);
    const results = await Promise.all(Array.from({ length: 6 }, () => post(w, w.owner, `/${task.id}/close`, { mutationId: mid('close') })));
    expect(results.every((r) => r.status === 200 && r.body.task.status === 'closed')).toBe(true);
    const row = await stored(task.id);
    expect(row?.appliedMutations).toHaveLength(6);
    expect(row?.rev).toBe(6);
  });
});

describe('real MongoDB: dueDate is stored as a UTC-midnight Date', () => {
  it('a YYYY-MM-DD is stored as that day at 00:00:00.000Z; a timestamp is refused', async () => {
    const w = await setup();
    const task = await newTask(w, { dueDate: '2026-12-01' });
    expect(((await stored(task.id))?.dueDate as Date).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect((await patch(w, w.owner, task.id, { mutationId: mid('e'), dueDate: '2026-12-01T23:00:00-05:00' })).status).toBe(400);
  });
});

describe('real MongoDB: the revision property (R2)', () => {
  it('N concurrent committed edits raise the sum of rev by exactly N, and the count is unchanged', async () => {
    const w = await setup();
    const task = await newTask(w);
    const before = await sums(w.projectId);
    const N = 12;
    const results = await Promise.all(Array.from({ length: N }, (_, i) => patch(w, i % 2 ? w.owner : w.member, task.id, { mutationId: mid('edit'), title: `T${i}` })));
    expect(results.every((r) => r.status === 200)).toBe(true);
    const after = await sums(w.projectId);
    expect([after.count, after.revSum]).toEqual([before.count, before.revSum + N]);
  });

  it('every kind of change moves the token and reads, replays and refused writes do not', async () => {
    const w = await setup();
    const seen = [await version(w)];
    const task = await newTask(w);
    seen.push(await version(w));
    for (const run of [
      () => patch(w, w.owner, task.id, { mutationId: mid('e'), title: 'x' }),
      () => post(w, w.owner, `/${task.id}/close`, { mutationId: mid('c') }),
      () => post(w, w.owner, `/${task.id}/reopen`, { mutationId: mid('o') }),
      () => post(w, w.owner, `/${task.id}/delete`, { mutationId: mid('d') }),
      () => post(w, w.owner, `/${task.id}/restore`, { mutationId: mid('r') }),
    ]) {
      await run();
      seen.push(await version(w));
    }
    expect(new Set(seen).size).toBe(seen.length);
    const replayId = mid('e');
    await patch(w, w.owner, task.id, { mutationId: replayId, title: 'y' });
    const settled = await version(w);
    await patch(w, w.owner, task.id, { mutationId: replayId, title: 'y' });
    await patch(w, w.owner, task.id, { mutationId: mid('e'), title: '' });
    await post(w, w.member, `/${task.id}/restore`, { mutationId: mid('r') });
    await request(app).get(`${w.base}/${task.id}`).set(w.owner.auth);
    expect(await version(w)).toBe(settled);
  });

  it('a membership transaction moves it through Project.membershipRevision', async () => {
    const w = await setup();
    const before = await version(w);
    await Project.updateOne({ _id: w.projectId }, { $inc: { membershipRevision: 1 } });
    expect(await version(w)).not.toBe(before);
  });
});

describe('real MongoDB: the dueDate/dueTime guard on the real update path', () => {
  it('a time against a task with no date is 400; clearing the date clears the time; a time on the stored date is kept', async () => {
    const w = await setup();
    const bare = await newTask(w);
    expect((await patch(w, w.owner, bare.id, { mutationId: mid('e'), dueTime: '10:00' })).status).toBe(400);
    const dated = await newTask(w, { dueDate: '2026-12-01', dueTime: '09:00' });
    expect((await patch(w, w.owner, dated.id, { mutationId: mid('e'), dueTime: '10:15' })).body.task.dueTime).toBe('10:15');
    const cleared = await patch(w, w.owner, dated.id, { mutationId: mid('e'), dueDate: null });
    expect([cleared.body.task.dueDate, cleared.body.task.dueTime]).toEqual([null, null]);
    const row = await stored(dated.id);
    expect([row?.dueDate, row?.dueTime]).toEqual([undefined, undefined]);
  });

  it('every write path but create and findOneAndUpdate is refused by the model', async () => {
    await expect(ProjectTask.updateOne({}, { $set: { title: 'x' } }).exec()).rejects.toThrow();
    await expect(ProjectTask.deleteMany({}).exec()).rejects.toThrow();
  });
});
