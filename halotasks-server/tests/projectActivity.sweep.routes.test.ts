import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { addMember, addProject, addUser, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, store, UserDouble, type Row } from './helpers/projectDoubles';
import { activityLog, assignmentStore, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P6c: the sweeper and retention, against the REAL app with strict in-memory models. What the doubles show: the sweep finds and drains
// stranded events of all three hosts, is idempotent and concurrent-safe, cannot be stalled by a host that fails, honours its budget,
// never moves rev/updatedAt, applies the per-project cap exactly, and the internal endpoint's rules (secret, 404/401/409, counts only).
// What they CANNOT show (the TTL monitor, the index-only group on a real collection, a real deleteMany): CI-only
// tests/projectActivity.sweep.realmongo.test.ts.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
const ORIGINAL_SECRET = process.env.ACTIVITY_SWEEP_CRON_SECRET;
const CRON = 'c'.repeat(40);
let app: Express;
let resetAllRateLimiters: () => void;
let outbox: typeof import('../src/services/projectActivityOutbox');
let sweeper: typeof import('../src/services/projectActivitySweeper');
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
  sweeper = await import('../src/services/projectActivitySweeper.js');
  limits = await import('../src/config/projectLimits.js');
});

afterAll(() => {
  vi.resetModules();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
  if (ORIGINAL_SECRET === undefined) delete process.env.ACTIVITY_SWEEP_CRON_SECRET;
  else process.env.ACTIVITY_SWEEP_CRON_SECRET = ORIGINAL_SECRET;
});

beforeEach(() => {
  resetStore();
  resetTaskStore();
  resetAllRateLimiters();
  process.env.ACTIVITY_SWEEP_CRON_SECRET = CRON;
});
const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

const sign = (user: Row) => jwt.sign({ userId: user._id, email: user.email, name: user.name, tv: user.tokenVersion }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const as = (user: Row) => ({ Authorization: `Bearer ${sign(user)}` });
let counter = 0;
const mid = () => `m-${String((counter += 1)).padStart(8, '0')}`;
const crash = () => {
  const spy = vi.spyOn(outbox.activityStore, 'insert').mockRejectedValue(new Error('projection down'));
  spies.push(spy, vi.spyOn(console, 'error').mockImplementation(() => undefined));
  return spy;
};
const sweep = (secret: string | null = CRON) => {
  const call = request(app).post('/api/internal/activity/sweep');
  return secret === null ? call : call.set({ Authorization: `Bearer ${secret}` });
};
const feed = () => activityLog.rows.map((row) => row.type).sort();
const pendingEverywhere = () => [
  ...store.projects.flatMap((p) => (p.outbox ?? []) as Row[]),
  ...taskStore.tasks.flatMap((t) => (t.outbox ?? []) as Row[]),
  ...assignmentStore.assignments.flatMap((a) => (a.outbox ?? []) as Row[]),
];

/** One project with a task and an assignment, every event stranded in an outbox (the projection was down for all of them). */
const stranded = async () => {
  const owner = addUser('Owner');
  const ann = addUser('Ann');
  const spy = crash();
  const created = await request(app).post('/api/projects').set(as(owner)).send({ name: 'Plan' });
  expect(created.status).toBe(201);
  const projectId = created.body.project.id as string;
  addMember(store.projects.find((p) => p._id === projectId)!, ann, 'member');
  const base = `/api/projects/${projectId}/tasks`;
  const task = (await request(app).post(base).set(as(owner)).send({ mutationId: mid(), title: 'T' })).body.task as Row;
  expect((await request(app).put(`${base}/${task.id}/assignees/${ann._id}`).set(as(owner))).status).toBeLessThan(300);
  expect((await request(app).post(`${base}/${task.id}/close`).set(as(owner)).send({ mutationId: mid() })).status).toBe(200);
  spy.mockRestore();
  return { owner, ann, projectId, base, task };
};

describe('sweepActivity', () => {
  it('drains the stranded events of the project, the task and the assignment, in one run', async () => {
    await stranded();
    expect(activityLog.rows).toEqual([]);
    expect(pendingEverywhere().length).toBe(4);

    const summary = await sweeper.sweepActivity();
    expect(summary).toEqual({ hosts: 3, drained: 4, failed: 0, trimmed: 0, complete: true });
    expect(feed()).toEqual(['project.created', 'task.assigned', 'task.closed', 'task.created']);
    expect(pendingEverywhere()).toEqual([]);
    expect(activityLog.rows.every((row) => row.actorName === 'Owner')).toBe(true);
  });

  it('is idempotent and safe to run twice at once: one entry per event', async () => {
    await stranded();
    await Promise.all([sweeper.sweepActivity(), sweeper.sweepActivity(), sweeper.sweepActivity()]);
    expect(activityLog.rows.length).toBe(4);
    expect(new Set(activityLog.rows.map((row) => row.eventId)).size).toBe(4);
    expect(pendingEverywhere()).toEqual([]);
    expect(await sweeper.sweepActivity()).toEqual({ hosts: 0, drained: 0, failed: 0, trimmed: 0, complete: true });
  });

  it('finds nothing to do on a healthy system, and reads without writing', async () => {
    const owner = addUser('Owner');
    await request(app).post('/api/projects').set(as(owner)).send({ name: 'Plan' });
    const before = activityLog.rows.length;
    taskStore.calls.length = 0;
    expect(await sweeper.sweepActivity()).toMatchObject({ hosts: 0, drained: 0, trimmed: 0 });
    expect(activityLog.rows.length).toBe(before);
    expect(taskStore.calls.filter((call) => /create|findOneAndUpdate|pullOutbox|deleteMany/.test(call))).toEqual([]);
  });

  it('never moves rev, updatedAt or membershipRevision', async () => {
    const { task, projectId } = await stranded();
    const host = taskStore.tasks.find((t) => t._id === task.id)!;
    const proj = store.projects.find((p) => p._id === projectId)!;
    const before = JSON.stringify([host.rev, host.updatedAt, proj.updatedAt, proj.membershipRevision, assignmentStore.assignments.map((a) => [a.rev, a.updatedAt])]);
    await sweeper.sweepActivity();
    expect(JSON.stringify([host.rev, host.updatedAt, proj.updatedAt, proj.membershipRevision, assignmentStore.assignments.map((a) => [a.rev, a.updatedAt])])).toBe(before);
  });

  it('a host that cannot be drained does not stall the run: each host is tried once, the failure is counted, the events stay', async () => {
    await stranded();
    const spy = crash();
    const summary = await sweeper.sweepActivity();
    expect(summary).toEqual({ hosts: 3, drained: 0, failed: 3, trimmed: 0, complete: true });
    expect(spy).toHaveBeenCalledTimes(3); // the first event of each host; each stops at its first failure
    expect(pendingEverywhere().length).toBe(4);
    expect(activityLog.rows).toEqual([]);
    spy.mockRestore();
    expect((await sweeper.sweepActivity()).drained).toBe(4); // the next run recovers everything
  });

  it('a failing host does not block the others', async () => {
    await stranded();
    const real = outbox.activityStore.insert;
    const spy = vi.spyOn(outbox.activityStore, 'insert').mockImplementation((row) => (row.type === 'task.created' ? Promise.reject(new Error('down')) : real(row)));
    spies.push(spy, vi.spyOn(console, 'error').mockImplementation(() => undefined));
    const summary = await sweeper.sweepActivity();
    expect(summary.failed).toBe(1);
    expect(feed()).toEqual(['project.created', 'task.assigned']);
    expect(pendingEverywhere().map((e) => e.type).sort()).toEqual(['task.closed', 'task.created']);
  });

  it('honours its time budget, reports incomplete, and the next run finishes the work', async () => {
    await stranded();
    let t = 0;
    const first = await sweeper.sweepActivity({ budgetMs: 10, now: () => (t += 4) }); // 4, 8, 12: out of time after a few reads
    expect(first.complete).toBe(false);
    const second = await sweeper.sweepActivity();
    expect(second.complete).toBe(true);
    expect(activityLog.rows.length).toBe(4);
    expect(pendingEverywhere()).toEqual([]);
  });

  it('many stranded hosts are all drained, in batches', async () => {
    const owner = addUser('Owner');
    const project = addProject(owner);
    const spy = crash();
    for (let i = 0; i < 110; i += 1) {
      await request(app).post(`/api/projects/${project._id}/tasks`).set(as(owner)).send({ mutationId: mid(), title: `T${i}` });
    }
    spy.mockRestore();
    expect(pendingEverywhere().length).toBe(110);
    const summary = await sweeper.sweepActivity();
    expect(summary).toMatchObject({ hosts: 110, drained: 110, failed: 0, complete: true });
    expect(pendingEverywhere()).toEqual([]);
  });
});

describe('retention: the per-project cap', () => {
  const MAX = () => limits.ACTIVITY_MAX_PER_PROJECT;
  const fill = (projectId: string, count: number, startAt = Date.UTC(2026, 0, 1)) => {
    for (let i = 0; i < count; i += 1) {
      activityLog.rows.push({ eventId: `${String(projectId).slice(0, 8)}${String(i).padStart(16, '0')}`, projectId, type: 'task.edited', at: new Date(startAt + i * 1000), actorId: 'a' });
    }
  };

  it('keeps exactly the newest ACTIVITY_MAX_PER_PROJECT entries of a project and deletes the oldest', async () => {
    const owner = addUser('Owner');
    const big = addProject(owner);
    fill(big._id as string, MAX() + 3);
    const summary = await sweeper.sweepActivity();
    expect(summary.trimmed).toBe(3);
    const mine = activityLog.rows.filter((row) => row.projectId === big._id);
    expect(mine.length).toBe(MAX());
    const times = mine.map((row) => (row.at as Date).getTime());
    expect(Math.min(...times)).toBe(Date.UTC(2026, 0, 1) + 3 * 1000); // the three oldest are gone
    expect(Math.max(...times)).toBe(Date.UTC(2026, 0, 1) + (MAX() + 2) * 1000);
  });

  it('a project at or under the cap loses nothing, and another project is never touched', async () => {
    const owner = addUser('Owner');
    const full = addProject(owner);
    const big = addProject(owner);
    fill(full._id as string, MAX());
    fill(big._id as string, MAX() + 1);
    expect((await sweeper.sweepActivity()).trimmed).toBe(1);
    expect(activityLog.rows.filter((row) => row.projectId === full._id).length).toBe(MAX());
    expect(activityLog.rows.filter((row) => row.projectId === big._id).length).toBe(MAX());
    expect((await sweeper.sweepActivity()).trimmed).toBe(0);
  });

  it('entries with the same time are cut deterministically by eventId, never more than the excess', async () => {
    const owner = addUser('Owner');
    const big = addProject(owner);
    const at = new Date(Date.UTC(2026, 0, 1));
    for (let i = 0; i < MAX() + 2; i += 1) activityLog.rows.push({ eventId: `e${String(i).padStart(23, '0')}`, projectId: big._id, type: 'task.edited', at, actorId: 'a' });
    expect((await sweeper.sweepActivity()).trimmed).toBe(2);
    const ids = activityLog.rows.map((row) => String(row.eventId)).sort();
    expect(ids.length).toBe(MAX());
    expect(ids[0]).toBe(`e${String(2).padStart(23, '0')}`); // the lowest two ids went
  });

  it('the cap is the only delete: it runs through the store seam, once per over-cap project', async () => {
    const owner = addUser('Owner');
    const big = addProject(owner);
    fill(big._id as string, MAX() + 1);
    const trim = vi.spyOn(outbox.activityStore, 'trim');
    spies.push(trim);
    await sweeper.sweepActivity();
    expect(trim).toHaveBeenCalledTimes(1);
    expect(trim).toHaveBeenCalledWith(big._id, MAX());
  });

  it('more over-cap projects than one run trims: 25 are trimmed, complete is false, and the next run finishes the rest', async () => {
    const owner = addUser('Owner');
    const ids = Array.from({ length: 26 }, () => addProject(owner)._id as string);
    ids.forEach((id) => fill(id, MAX() + 1));
    const first = await sweeper.sweepActivity();
    expect([first.trimmed, first.complete]).toEqual([25, false]);
    expect(activityLog.rows.length).toBe(26 * MAX() + 1);
    const second = await sweeper.sweepActivity();
    expect([second.trimmed, second.complete]).toEqual([1, true]);
    expect(activityLog.rows.length).toBe(26 * MAX());
  }, 60_000);

  it('exactly as many over-cap projects as one run trims is complete', async () => {
    const owner = addUser('Owner');
    Array.from({ length: 25 }, () => addProject(owner)._id as string).forEach((id) => fill(id, MAX() + 1));
    const summary = await sweeper.sweepActivity();
    expect([summary.trimmed, summary.complete]).toEqual([25, true]);
  }, 60_000);

  it('a failing trim is counted and does not fail the sweep', async () => {
    const owner = addUser('Owner');
    const big = addProject(owner);
    fill(big._id as string, MAX() + 1);
    spies.push(vi.spyOn(outbox.activityStore, 'overLimit').mockRejectedValue(new Error('down')), vi.spyOn(console, 'error').mockImplementation(() => undefined));
    const summary = await sweeper.sweepActivity();
    expect(summary).toMatchObject({ failed: 1, trimmed: 0 });
  });
});

describe('POST /api/internal/activity/sweep', () => {
  it('without the secret configured the route does not exist (404), whatever is presented', async () => {
    delete process.env.ACTIVITY_SWEEP_CRON_SECRET;
    expect((await sweep(CRON)).status).toBe(404);
    expect((await sweep(null)).status).toBe(404);
    process.env.ACTIVITY_SWEEP_CRON_SECRET = '   ';
    expect((await sweep(CRON)).status).toBe(404);
  });

  it('refuses a missing, wrong, partial, prefixed or other-scheme credential with 401', async () => {
    expect((await sweep(null)).status).toBe(401);
    expect((await sweep('wrong')).status).toBe(401);
    expect((await sweep(CRON.slice(0, -1))).status).toBe(401);
    expect((await sweep(`${CRON}x`)).status).toBe(401);
    expect((await request(app).post('/api/internal/activity/sweep').set({ Authorization: `Basic ${CRON}` })).status).toBe(401);
    expect((await request(app).post('/api/internal/activity/sweep').set({ Authorization: CRON })).status).toBe(401);
  });

  it('a user token is not the secret, and the email-reminder secret does not open this route', async () => {
    const owner = addUser('Owner');
    expect((await request(app).post('/api/internal/activity/sweep').set(as(owner))).status).toBe(401);
    process.env.EMAIL_REMINDER_CRON_SECRET = 'e'.repeat(40);
    try {
      expect((await sweep('e'.repeat(40))).status).toBe(401);
    } finally {
      delete process.env.EMAIL_REMINDER_CRON_SECRET;
    }
  });

  it('with the secret it sweeps and answers counts only; the body and query choose nothing', async () => {
    await stranded();
    const res = await request(app).post('/api/internal/activity/sweep?projectId=x&limit=1').set({ Authorization: `Bearer ${CRON}` }).send({ projectId: 'nope', secret: 'x' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ hosts: 3, drained: 4, failed: 0, trimmed: 0, complete: true });
    expect(activityLog.rows.length).toBe(4);
    expect(JSON.stringify(res.body)).not.toMatch(/Plan|Owner|@/);
  });

  it('is replay-safe: a second call finds nothing', async () => {
    await stranded();
    await sweep();
    expect((await sweep()).body).toEqual({ hosts: 0, drained: 0, failed: 0, trimmed: 0, complete: true });
  });

  it('one sweep at a time: an overlapping call gets 409 and nothing is lost', async () => {
    await stranded();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const real = outbox.activityStore.overLimit;
    const spy = vi.spyOn(outbox.activityStore, 'overLimit').mockImplementation(async (...args) => {
      await gate;
      return real(...args);
    });
    spies.push(spy);
    const first = sweep().then((response) => response); // supertest sends on then()
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    const second = await sweep();
    expect(second.status).toBe(409);
    release();
    expect((await first).status).toBe(200);
    expect((await sweep()).status).toBe(200); // the guard is released
  });

  it('a failing trim is counted (200), never detailed', async () => {
    spies.push(vi.spyOn(console, 'error').mockImplementation(() => undefined));
    spies.push(vi.spyOn(outbox.activityStore, 'overLimit').mockImplementation(() => {
      throw new TypeError('secret internals');
    }));
    const res = await sweep();
    expect(res.status).toBe(200);
    expect(res.body.failed).toBe(1);
    expect(JSON.stringify(res.body)).not.toMatch(/internals/);
  });

  it('answers 500 with no detail when the sweep itself cannot run, and releases the guard', async () => {
    spies.push(vi.spyOn(console, 'error').mockImplementation(() => undefined));
    const down = vi.spyOn(ProjectDouble, 'find').mockImplementation(() => {
      throw new Error('secret db detail');
    });
    const res = await sweep();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ message: 'The sweep failed' });
    down.mockRestore();
    expect((await sweep()).status).toBe(200);
  });
});

describe('startup sweep and configuration', () => {
  it('runStartupSweep drains stranded events and never throws, even when the sweep itself fails', async () => {
    await stranded();
    spies.push(vi.spyOn(console, 'log').mockImplementation(() => undefined), vi.spyOn(console, 'error').mockImplementation(() => undefined));
    await sweeper.runStartupSweep();
    expect(activityLog.rows.length).toBe(4);
    spies.push(vi.spyOn(ProjectDouble, 'find').mockImplementation(() => {
      throw new Error('db down');
    }));
    await expect(sweeper.runStartupSweep()).resolves.toBeUndefined();
  });

  it('getActivitySweepCronSecret: unset or blank = null, trimmed, too short throws without echoing the value', async () => {
    const { getActivitySweepCronSecret } = await import('../src/config/env.js');
    expect(getActivitySweepCronSecret({})).toBeNull();
    expect(getActivitySweepCronSecret({ ACTIVITY_SWEEP_CRON_SECRET: '  ' })).toBeNull();
    expect(getActivitySweepCronSecret({ ACTIVITY_SWEEP_CRON_SECRET: ` ${CRON} ` })).toBe(CRON);
    expect(() => getActivitySweepCronSecret({ ACTIVITY_SWEEP_CRON_SECRET: 'short-secret' })).toThrow(/at least 32/);
    try {
      getActivitySweepCronSecret({ ACTIVITY_SWEEP_CRON_SECRET: 'short-secret' });
    } catch (error) {
      expect(String((error as Error).message)).not.toContain('short-secret');
    }
  });

  it('assertDistinctCronSecrets: unset, one set, or different secrets pass; the same secret in both throws without echoing it', async () => {
    const { assertDistinctCronSecrets } = await import('../src/config/env.js');
    const email = 'e'.repeat(40);
    expect(() => assertDistinctCronSecrets({})).not.toThrow();
    expect(() => assertDistinctCronSecrets({ EMAIL_REMINDER_CRON_SECRET: email })).not.toThrow();
    expect(() => assertDistinctCronSecrets({ ACTIVITY_SWEEP_CRON_SECRET: CRON })).not.toThrow();
    expect(() => assertDistinctCronSecrets({ EMAIL_REMINDER_CRON_SECRET: email, ACTIVITY_SWEEP_CRON_SECRET: CRON })).not.toThrow();
    expect(() => assertDistinctCronSecrets({ EMAIL_REMINDER_CRON_SECRET: ` ${CRON}`, ACTIVITY_SWEEP_CRON_SECRET: `${CRON} ` })).toThrow(/must differ/);
    try {
      assertDistinctCronSecrets({ EMAIL_REMINDER_CRON_SECRET: CRON, ACTIVITY_SWEEP_CRON_SECRET: CRON });
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(CRON);
    }
  });

  it('the retention constants are the locked values', () => {
    expect([limits.ACTIVITY_RETENTION_DAYS, limits.ACTIVITY_MAX_PER_PROJECT]).toEqual([180, 5000]);
  });
});
