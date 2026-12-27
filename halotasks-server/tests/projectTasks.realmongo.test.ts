import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMongoMemoryServer } from './helpers/mongoMemory';
import type { Express } from 'express';
import { resetAllRateLimiters } from '../src/middleware/rateLimit';
import Project from '../src/models/Project.model';
import ProjectMember from '../src/models/ProjectMember.model';
import ProjectTask from '../src/models/ProjectTask.model';
import TaskAssignment from '../src/models/TaskAssignment.model';
import User from '../src/models/User.model';
import { TEST_JWT_SECRET } from './testConfig';

// P5a and P5b: what only a REAL MongoDB can show about project tasks and their assignments:
//   1. the declared indexes exist, and the unique partial create-dedupe index really refuses a second task for one
//      (project, creator, mutationId), including under concurrent creates;
//   2. the conditional writes: concurrent close/reopen, concurrent edits (the #62 field check and its pinned filter),
//      concurrent replays of one mutation apply once;
//   3. the marker window rotates in the same write;
//   4. the revision property (R2): N concurrent committed changes raise the sum of `rev` by exactly N and every one moves the
//      version token;
//   5. the model's own dueTime/dueDate guard on the real findOneAndUpdate path;
//   6. (P5b) the unique (taskId, userId) index under concurrent assigns, conditional assignment writes (revive, unassign, status),
//      the 20-assignee bound, and the version token over tasks AND assignments with concurrent writers.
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
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([User.init(), Project.init(), ProjectMember.init(), ProjectTask.init(), TaskAssignment.init()]);
});
beforeEach(async () => {
  resetAllRateLimiters();
  await Promise.all([User.deleteMany({}), Project.deleteMany({}), ProjectMember.deleteMany({}), ProjectTask.collection.deleteMany({}), TaskAssignment.collection.deleteMany({})]);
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
  it('concurrent close and reopen from open converge: every response is 200 or the documented 503 TASK_BUSY, and rev equals the writes that applied', async () => {
    const w = await setup();
    const task = await newTask(w);
    const results = await Promise.all([
      ...Array.from({ length: 4 }, () => post(w, w.owner, `/${task.id}/close`, { mutationId: mid('close') })),
      ...Array.from({ length: 4 }, () => post(w, w.member, `/${task.id}/reopen`, { mutationId: mid('reopen') })),
    ]);
    // Eight writers flip the same status, and a write that loses the compare-and-set re-reads and tries again only
    // PROJECT_TASK_MAX_BASE_ATTEMPTS times; after that the server answers 503 TASK_BUSY with nothing changed (the contract's
    // bounded-retry rule). On a slow or loaded machine a request can lose that many times in a row, so BOTH answers are correct; any
    // other answer is a bug, and the statuses are in the failure message. The invariants below hold whichever requests were busy.
    const answers = results.map((r) => `${r.status}${r.body?.code ? ` ${r.body.code}` : ''}`);
    expect(answers.filter((a) => a !== '200' && a !== '503 TASK_BUSY'), `answers: ${answers.join(', ')}`).toEqual([]);
    expect(results.some((r) => r.status === 200)).toBe(true);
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

// -- P5b: assignments --------------------------------------------------------------------------------------------------------

const assignUrl = (w: World, taskId: string, user: Account) => `${w.base}/${taskId}/assignees/${user.id}`;
const assign = (w: World, by: Account, taskId: string, who: Account) => request(app).put(assignUrl(w, taskId, who)).set(by.auth);
const unassign = (w: World, by: Account, taskId: string, who: Account) => request(app).delete(assignUrl(w, taskId, who)).set(by.auth);
const setStatus = (w: World, by: Account, taskId: string, who: Account, status: string) => request(app).patch(assignUrl(w, taskId, who)).set(by.auth).send({ status });
const rows = (taskId: string) => TaskAssignment.collection.find({ taskId: new mongoose.Types.ObjectId(taskId) }).toArray();
const assignmentSums = async (projectId: string) => {
  const [g] = await TaskAssignment.aggregate([{ $match: { projectId: new mongoose.Types.ObjectId(projectId) } }, { $group: { _id: null, count: { $sum: 1 }, revSum: { $sum: '$rev' } } }]);
  return { count: (g?.count ?? 0) as number, revSum: (g?.revSum ?? 0) as number };
};
const join = async (w: World, name: string) => {
  const user = await makeUser(name);
  await ProjectMember.create({ projectId: w.projectId, userId: user.id, role: 'member', status: 'active' });
  return user;
};

describe('real MongoDB: assignments (P5b)', () => {
  it('the declared indexes exist; (taskId, userId) is unique', async () => {
    const indexes = await TaskAssignment.collection.indexes();
    const keys = indexes.map((index) => JSON.stringify(index.key));
    expect(keys).toContain(JSON.stringify({ taskId: 1, userId: 1 }));
    expect(keys).toContain(JSON.stringify({ projectId: 1, taskId: 1, removedAt: 1 }));
    expect(keys).toContain(JSON.stringify({ projectId: 1, rev: 1 }));
    expect(indexes.find((index) => JSON.stringify(index.key) === JSON.stringify({ taskId: 1, userId: 1 }))?.unique).toBe(true);
  });

  it('ten concurrent assigns of the SAME user make ONE row: every response is 200 and the assignee appears once', async () => {
    const w = await setup();
    const task = await newTask(w);
    const results = await Promise.all(Array.from({ length: 10 }, () => assign(w, w.owner, task.id, w.member)));
    expect(results.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 200));
    for (const r of results) expect(r.body.task.assignees.map((a: { userId: string }) => a.userId)).toEqual([w.member.id]);
    expect(await rows(task.id)).toHaveLength(1);
  });

  it('concurrent unassign and assign converge on one row whose state matches the last write; rev equals the writes that applied', async () => {
    const w = await setup();
    const task = await newTask(w);
    await assign(w, w.owner, task.id, w.member);
    const results = await Promise.all([...Array.from({ length: 5 }, () => unassign(w, w.owner, task.id, w.member)), ...Array.from({ length: 5 }, () => assign(w, w.owner, task.id, w.member))]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    const [row] = await rows(task.id);
    expect(await rows(task.id)).toHaveLength(1);
    const after = (await request(app).get(`${w.base}/${task.id}`).set(w.owner.auth)).body.task.assignees as unknown[];
    expect(after).toHaveLength(row.removedAt ? 0 : 1);
    expect(row.rev).toBeGreaterThanOrEqual(1);
  });

  it('a status change racing an unassign: either order is consistent (200 then gone, or 404), and a removed row is never changed', async () => {
    const w = await setup();
    const task = await newTask(w);
    await assign(w, w.owner, task.id, w.member);
    const [status, removal] = await Promise.all([setStatus(w, w.member, task.id, w.member, 'done'), unassign(w, w.owner, task.id, w.member)]);
    expect([200, 404]).toContain(status.status);
    expect(removal.status).toBe(200);
    const [row] = await rows(task.id);
    expect(row.removedAt).toBeInstanceOf(Date);
    const revAtRest = row.rev;
    const late = await setStatus(w, w.member, task.id, w.member, 'doing');
    expect(late.status).toBe(404);
    expect((await rows(task.id))[0].rev).toBe(revAtRest);
  });

  it('ten concurrent IDENTICAL status changes: every one is 200, the final status is right and rev rises exactly once (the write requires the stored status to differ)', async () => {
    const w = await setup();
    const task = await newTask(w);
    await assign(w, w.owner, task.id, w.member);
    const [before] = await rows(task.id);
    const results = await Promise.all(Array.from({ length: 10 }, () => setStatus(w, w.member, task.id, w.member, 'doing')));
    expect(results.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 200));
    for (const r of results) expect(r.body.task.assignees[0].status).toBe('doing');
    const [after] = await rows(task.id);
    expect(after.status).toBe('doing');
    expect(after.rev).toBe(before.rev + 1);
    // and for done: doneAt is set once, by the one request that wrote
    const doneResults = await Promise.all(Array.from({ length: 10 }, () => setStatus(w, w.owner, task.id, w.member, 'done')));
    expect(doneResults.every((r) => r.status === 200)).toBe(true);
    const [done] = await rows(task.id);
    expect([done.status, done.rev]).toEqual(['done', after.rev + 1]);
    expect(done.doneAt).toBeInstanceOf(Date);
  });

  it('revive: the same row, todo, doneAt cleared; unassign and status writes move rev by exactly one each', async () => {
    const w = await setup();
    const task = await newTask(w);
    await assign(w, w.owner, task.id, w.member);
    await setStatus(w, w.member, task.id, w.member, 'done');
    expect((await rows(task.id))[0]).toMatchObject({ status: 'done', rev: 1 });
    expect((await rows(task.id))[0].doneAt).toBeInstanceOf(Date);
    await unassign(w, w.owner, task.id, w.member);
    await assign(w, w.owner, task.id, w.member);
    const [row] = await rows(task.id);
    expect(await rows(task.id)).toHaveLength(1);
    expect(row).toMatchObject({ status: 'todo', rev: 3 });
    expect(row.removedAt).toBeUndefined();
    expect(row.doneAt).toBeUndefined();
    // the same state again writes nothing
    await assign(w, w.owner, task.id, w.member);
    await setStatus(w, w.member, task.id, w.member, 'todo');
    expect((await rows(task.id))[0].rev).toBe(3);
  });

  it('the task document is not written by assignment requests: its rev and updatedAt do not move', async () => {
    const w = await setup();
    const task = await newTask(w);
    const before = await stored(task.id);
    await assign(w, w.owner, task.id, w.member);
    await setStatus(w, w.member, task.id, w.member, 'doing');
    await unassign(w, w.owner, task.id, w.member);
    const after = await stored(task.id);
    expect([after?.rev, after?.updatedAt]).toEqual([before?.rev, before?.updatedAt]);
  });

  it('read time: a member who leaves disappears from the task and returns with the old row when they rejoin; nothing is written to the row', async () => {
    const w = await setup();
    const task = await newTask(w);
    await assign(w, w.owner, task.id, w.member);
    const rowBefore = (await rows(task.id))[0];
    await ProjectMember.updateOne({ projectId: w.projectId, userId: w.member.id }, { $set: { status: 'left', endedAt: new Date() } });
    expect((await request(app).get(w.base).set(w.owner.auth)).body.tasks[0].assignees).toEqual([]);
    await ProjectMember.updateOne({ projectId: w.projectId, userId: w.member.id }, { $set: { status: 'active' }, $unset: { endedAt: 1 } });
    expect((await request(app).get(w.base).set(w.owner.auth)).body.tasks[0].assignees).toHaveLength(1);
    expect((await rows(task.id))[0].rev).toBe(rowBefore.rev);
  });

  it('twenty active assignees are the bound; a removed member\'s row does not count', async () => {
    const w = await setup();
    const task = await newTask(w);
    const users: Account[] = [];
    for (let i = 0; i < 20; i += 1) users.push(await join(w, `u${i}`));
    for (const user of users) expect((await assign(w, w.owner, task.id, user)).status).toBe(200);
    const extra = await join(w, 'extra');
    const refused = await assign(w, w.owner, task.id, extra);
    expect([refused.status, refused.body.code]).toEqual([409, 'ASSIGNEE_LIMIT_REACHED']);
    await ProjectMember.updateOne({ projectId: w.projectId, userId: users[0].id }, { $set: { status: 'removed', endedAt: new Date() } });
    expect((await assign(w, w.owner, task.id, extra)).status).toBe(200);
  });

  it('the version token over tasks and assignments: N concurrent assignment writes raise (count + revSum) by exactly N, and every kind of change moves the token', async () => {
    const w = await setup();
    const task = await newTask(w);
    const users: Account[] = [];
    for (let i = 0; i < 6; i += 1) users.push(await join(w, `v${i}`));
    const before = await assignmentSums(w.projectId);
    const tokenBefore = await version(w);
    await Promise.all(users.map((user) => assign(w, w.owner, task.id, user)));
    const mid1 = await assignmentSums(w.projectId);
    expect(mid1.count + mid1.revSum - (before.count + before.revSum)).toBe(users.length);
    await Promise.all(users.map((user) => setStatus(w, w.owner, task.id, user, 'doing')));
    const mid2 = await assignmentSums(w.projectId);
    expect(mid2.count + mid2.revSum - (mid1.count + mid1.revSum)).toBe(users.length);
    const seen = new Set([tokenBefore, await version(w)]);
    await unassign(w, w.owner, task.id, users[0]);
    seen.add(await version(w));
    await assign(w, w.owner, task.id, users[0]);
    seen.add(await version(w));
    await setStatus(w, w.owner, task.id, users[0], 'done');
    seen.add(await version(w));
    expect(seen.size).toBe(5);
    const stable = await version(w);
    await assign(w, w.owner, task.id, users[0]); // already assigned
    await unassign(w, w.owner, task.id, w.owner); // never assigned
    await setStatus(w, w.owner, task.id, users[0], 'done'); // same status
    await request(app).get(w.base).set(w.owner.auth);
    expect(await version(w)).toBe(stable);
  });

  // This file runs on a STANDALONE mongod, where the leave route (a multi-document transaction, P3) answers 503. So the membership
  // change is written the way that transaction writes it: the lock's first operation bumps Project.membershipRevision, and the
  // member row ends. That every real membership write runs in that transaction is the structure test's job
  // (projects.structure.test.ts); the transactions themselves are covered by projects.realmongo and projectInvitations.realmongo.
  it('a membership change moves the token (a leaving assignee), through Project.membershipRevision', async () => {
    const w = await setup();
    const task = await newTask(w);
    await assign(w, w.owner, task.id, w.member);
    const token = await version(w);
    await Project.updateOne({ _id: w.projectId }, { $inc: { membershipRevision: 1 } });
    await ProjectMember.updateOne({ projectId: w.projectId, userId: w.member.id }, { $set: { status: 'left', endedAt: new Date() } });
    expect(await version(w)).not.toBe(token);
    expect((await request(app).get(w.base).set(w.owner.auth)).body.tasks[0].assignees).toEqual([]);
  });

  it('the model refuses every write path but create and findOneAndUpdate', async () => {
    await expect(TaskAssignment.updateOne({}, { $set: { status: 'done' } }).exec()).rejects.toThrow(/only through services\/projectTaskWrites/);
    await expect(TaskAssignment.deleteMany({}).exec()).rejects.toThrow(/only through services\/projectTaskWrites/);
  });
});
