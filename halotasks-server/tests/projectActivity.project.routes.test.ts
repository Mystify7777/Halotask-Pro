import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addMember, addProject, addUser, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore, startSessionDouble, store, UserDouble, type Row,
} from './helpers/projectDoubles';
import { activityLog, ProjectActivityDouble, resetTaskStore } from './helpers/projectTaskDoubles';
import type { EmailMessage } from '../src/services/emailService';
import { TEST_JWT_SECRET as SECRET } from './testConfig';
import contract from './contracts/projectActivity.json';

// P6b: activity events of the Project document: project created/updated/archived/unarchived, invitation sent/revoked, member
// joined/left/removed, ownership transferred. Strict in-memory models with a transaction double that rolls back. What it cannot
// show (real atomicity of the Project write inside a real transaction, the room condition on a real array, concurrent drains):
// tests/projectActivity.realmongo.test.ts (CI only).

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
const ORIGINAL_BASE = process.env.APP_BASE_URL;
let app: Express;
let resetAllRateLimiters: () => void;
let outbox: typeof import('../src/services/projectActivityOutbox');
let limits: typeof import('../src/config/projectLimits');
const mail = { sent: [] as EmailMessage[] };
const spies: Array<{ mockRestore: () => void }> = [];

beforeAll(async () => {
  vi.resetModules();
  process.env.JWT_SECRET = SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  delete process.env.TRUST_PROXY_HOPS;
  delete process.env.MCP_ENABLED;
  vi.doMock('../src/models/Project.model', () => ({ default: ProjectDouble }));
  vi.doMock('../src/models/ProjectActivity.model', () => ({ default: ProjectActivityDouble }));
  vi.doMock('../src/models/ProjectMember.model', () => ({ default: ProjectMemberDouble }));
  vi.doMock('../src/models/ProjectInvite.model', () => ({ default: ProjectInviteDouble }));
  vi.doMock('../src/models/User.model', () => ({ default: UserDouble }));
  for (const model of ['Task', 'CompletionRecord', 'DayHistory']) vi.doMock(`../src/models/${model}.model`, () => ({ default: {} }));
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  const mongoose = (await import('mongoose')).default;
  vi.spyOn(mongoose, 'startSession').mockImplementation(startSessionDouble as never);
  resetAllRateLimiters = (await import('../src/middleware/rateLimit.js')).resetAllRateLimiters;
  outbox = await import('../src/services/projectActivityOutbox.js');
  limits = await import('../src/config/projectLimits.js');
  (await import('../src/services/emailService.js')).setEmailService({
    isConfigured: () => true,
    send: async (message) => {
      mail.sent.push(message);
      return { status: 'sent', provider: 'smtp' };
    },
  });
});

afterAll(() => {
  vi.resetModules();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
  if (ORIGINAL_BASE === undefined) delete process.env.APP_BASE_URL;
  else process.env.APP_BASE_URL = ORIGINAL_BASE;
});

beforeEach(() => {
  resetStore();
  resetTaskStore();
  resetAllRateLimiters();
  mail.sent = [];
  process.env.APP_BASE_URL = 'https://app.example.test';
});
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

const as = (user: Row) => ({
  Authorization: `Bearer ${jwt.sign({ userId: user._id, email: user.email, name: user.name, tv: user.tokenVersion }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`,
});
const world = () => {
  const owner = addUser('Owner');
  const target = addProject(owner);
  const ann = addUser('Ann');
  return { owner, ann, target, base: `/api/projects/${target._id}` };
};
type World = ReturnType<typeof world>;
const feed = () => activityLog.rows.map((row) => row.type);
const pending = (w: World) => (w.target.outbox ?? []) as Row[];
const invite = (w: World, user: Row) => request(app).post(`${w.base}/invitations`).set(as(w.owner)).send({ email: user.email });
const token = () => /#token=([A-Za-z0-9_-]+)/.exec(mail.sent[mail.sent.length - 1].text)![1];
const accept = (user: Row, value: string) => request(app).post('/api/invitations/accept').set(as(user)).send({ token: value });
const join = async (w: World, user: Row) => {
  await invite(w, user);
  return accept(user, token());
};
const crash = () => {
  spies.push(vi.spyOn(console, 'error').mockImplementation(() => undefined));
  const spy = vi.spyOn(outbox.activityStore, 'insert').mockRejectedValue(new Error('projection down'));
  spies.push(spy);
  return spy;
};
const snapshot = () => JSON.stringify([store.projects, store.members, store.invites]);

describe('project events', () => {
  it('create: the project is created WITH its event; the entry names the actor and the project', async () => {
    const owner = addUser('Owner');
    const res = await request(app).post('/api/projects').set(as(owner)).send({ name: 'Launch', description: 'secret plans' });
    expect(res.status).toBe(201);
    expect(JSON.stringify(res.body)).not.toMatch(/outbox/);
    expect(activityLog.rows).toEqual([expect.objectContaining({ type: 'project.created', actorName: 'Owner', data: { name: 'Launch' }, projectId: res.body.project.id })]);
    expect(JSON.stringify(activityLog.rows)).not.toMatch(/secret plans/);
    expect(store.projects[0].outbox).toEqual([]);
  });

  it('update records field NAMES only; archive and unarchive are events, a repeated one is not', async () => {
    const w = world();
    await request(app).patch(w.base).set(as(w.owner)).send({ name: 'Renamed', description: null });
    await request(app).post(`${w.base}/archive`).set(as(w.owner));
    await request(app).post(`${w.base}/archive`).set(as(w.owner)); // idempotent
    await request(app).post(`${w.base}/unarchive`).set(as(w.owner));
    await request(app).post(`${w.base}/unarchive`).set(as(w.owner));
    expect(feed()).toEqual(['project.updated', 'project.archived', 'project.unarchived']);
    expect(activityLog.rows[0].data).toEqual({ fields: ['name', 'description'] });
    expect(JSON.stringify(activityLog.rows)).not.toMatch(/Renamed/);
    expect(pending(w)).toEqual([]);
  });

  it('an update refused because the project is archived leaves no event', async () => {
    const w = world();
    await request(app).post(`${w.base}/archive`).set(as(w.owner));
    const before = feed().length;
    expect((await request(app).patch(w.base).set(as(w.owner)).send({ name: 'Late' })).status).toBe(409);
    expect(feed().length).toBe(before);
  });
});

describe('invitation and membership events', () => {
  it('invite sent (never the address), resent, revoked; revoking twice is one event', async () => {
    const w = world();
    expect((await invite(w, w.ann)).status).toBe(201);
    expect((await invite(w, w.ann)).status).toBe(201);
    const id = store.invites[0]._id;
    expect((await request(app).delete(`${w.base}/invitations/${id}`).set(as(w.owner))).status).toBe(204);
    expect((await request(app).delete(`${w.base}/invitations/${id}`).set(as(w.owner))).status).toBe(204);
    expect(feed()).toEqual(['invite.sent', 'invite.sent', 'invite.revoked']);
    expect(JSON.stringify(activityLog.rows)).not.toContain(w.ann.email);
    expect(activityLog.rows[0]).toMatchObject({ actorName: 'Owner' });
  });

  it('accepting is ONE member.joined event with actor and target the joiner; accepting again adds nothing', async () => {
    const w = world();
    await invite(w, w.ann);
    const value = token();
    expect((await accept(w.ann, value)).status).toBe(200);
    expect((await accept(w.ann, value)).status).toBe(200);
    expect(feed()).toEqual(['invite.sent', 'member.joined']);
    expect(activityLog.rows[1]).toMatchObject({ actorName: 'Ann', targetName: 'Ann' });
    expect(String(activityLog.rows[1].actorId)).toBe(w.ann._id);
    expect(String(activityLog.rows[1].targetUserId)).toBe(w.ann._id);
  });

  it('leave, rejoin, removal, a repeated removal and a transfer', async () => {
    const w = world();
    const bob = addUser('Bob');
    await join(w, w.ann);
    await join(w, bob);
    expect((await request(app).post(`${w.base}/leave`).set(as(w.ann))).status).toBe(204);
    expect((await request(app).delete(`${w.base}/members/${bob._id}`).set(as(w.owner))).status).toBe(204);
    const after = feed().length;
    expect((await request(app).delete(`${w.base}/members/${bob._id}`).set(as(w.owner))).status).toBe(204); // already gone: no new event
    expect(feed().length).toBe(after);
    expect(feed().slice(-2)).toEqual(['member.left', 'member.removed']);
    expect(activityLog.rows[after - 1]).toMatchObject({ actorName: 'Owner', targetName: 'Bob' });

    await join(w, w.ann); // comes back through a new invitation
    expect(feed()[feed().length - 1]).toBe('member.joined');
    expect((await request(app).post(`${w.base}/transfer-ownership`).set(as(w.owner)).send({ userId: w.ann._id })).status).toBe(204);
    expect(feed()[feed().length - 1]).toBe('owner.transferred');
    expect(activityLog.rows[activityLog.rows.length - 1]).toMatchObject({ actorName: 'Owner', targetName: 'Ann' });
    expect(pending(w)).toEqual([]);
  });

  it('removing someone who is already gone: a pending re-invitation is an invite.revoked, nothing pending is no event', async () => {
    const w = world();
    await join(w, w.ann);
    expect((await request(app).post(`${w.base}/leave`).set(as(w.ann))).status).toBe(204);
    expect((await invite(w, w.ann)).status).toBeLessThan(300); // invited again, not yet accepted
    const before = feed().length;
    expect((await request(app).delete(`${w.base}/members/${w.ann._id}`).set(as(w.owner))).status).toBe(204);
    expect(feed().slice(before)).toEqual(['invite.revoked']);
    const row = activityLog.rows[activityLog.rows.length - 1];
    expect(row).toMatchObject({ actorName: 'Owner', targetName: 'Ann' });
    expect(JSON.stringify(row)).not.toContain(w.ann.email);
    expect(store.invites.every((i) => i.status !== 'pending')).toBe(true);
    // again: nothing pending, so nothing recorded
    expect((await request(app).delete(`${w.base}/members/${w.ann._id}`).set(as(w.owner))).status).toBe(204);
    expect(feed().length).toBe(before + 1);
    expect(pending(w)).toEqual([]);
  });

  it.each(['leave', 'remove'])('an active member with a second pending invitation: %s records the membership event AND invite.revoked', async (how) => {
    const w = world();
    await join(w, w.ann);
    expect((await invite(w, w.ann)).status).toBeLessThan(300); // invited again while already a member
    const before = feed().length;
    const res = how === 'leave' ? await request(app).post(`${w.base}/leave`).set(as(w.ann)) : await request(app).delete(`${w.base}/members/${w.ann._id}`).set(as(w.owner));
    expect(res.status).toBe(204);
    expect(feed().slice(before)).toEqual([how === 'leave' ? 'member.left' : 'member.removed', 'invite.revoked']);
    const row = activityLog.rows[activityLog.rows.length - 1];
    expect(row).toMatchObject({ targetName: 'Ann', actorName: how === 'leave' ? 'Ann' : 'Owner' });
    expect(JSON.stringify(row)).not.toContain(w.ann.email);
    expect(store.invites.every((i) => i.status !== 'pending')).toBe(true);
  });

  it('leaving or being removed with NO pending invitation records only the membership event', async () => {
    const w = world();
    await join(w, w.ann);
    const before = feed().length;
    expect((await request(app).post(`${w.base}/leave`).set(as(w.ann))).status).toBe(204);
    expect(feed().slice(before)).toEqual(['member.left']);
  });

  it('refusals leave no event and no trace', async () => {
    const w = world();
    await join(w, w.ann);
    const events = feed().length;
    const before = snapshot();
    expect((await request(app).post(`${w.base}/leave`).set(as(w.owner))).status).toBe(409); // an owner cannot leave
    expect((await request(app).delete(`${w.base}/members/${w.owner._id}`).set(as(w.owner))).status).toBe(409); // not yourself
    expect((await request(app).post(`${w.base}/transfer-ownership`).set(as(w.owner)).send({ userId: addUser('Stranger')._id })).status).toBe(404);
    expect((await accept(w.ann, 'not-a-token')).status).toBe(400);
    expect(feed().length).toBe(events);
    expect(snapshot()).toBe(before);
  });

  it('the event commits with the change or not at all: a commit that fails leaves neither the member nor the event', async () => {
    const w = world();
    await invite(w, w.ann);
    const value = token();
    const before = snapshot();
    store.fault.commit = true;
    spies.push(vi.spyOn(console, 'error').mockImplementation(() => undefined));
    const res = await accept(w.ann, value);
    expect(res.status).toBeGreaterThanOrEqual(500);
    store.fault.commit = false;
    expect(snapshot()).toBe(before);
    expect(feed()).toEqual(['invite.sent']);
  });

  it('a lock the transaction takes is the only thing a drain leaves behind: updatedAt is not moved by projection', async () => {
    const w = world();
    await join(w, w.ann);
    const updatedAt = w.target.updatedAt;
    await outbox.drainHost({ kind: 'project', filter: { _id: w.target._id } });
    expect(w.target.updatedAt).toBe(updatedAt);
  });
});

describe('G1/G3 for project events', () => {
  it('a failed projection never fails the change; the next change to the project drains the older event first', async () => {
    const w = world();
    await invite(w, w.ann);
    const value = token();
    const spy = crash();
    const res = await accept(w.ann, value);
    expect(res.status).toBe(200);
    expect(pending(w).map((e) => e.type)).toEqual(['member.joined']);
    expect(feed()).toEqual(['invite.sent']); // projected before the projection went down
    spy.mockRestore();
    await request(app).patch(w.base).set(as(w.owner)).send({ name: 'Next' });
    expect(feed()).toEqual(['invite.sent', 'member.joined', 'project.updated']);
    expect(pending(w)).toEqual([]);
  });

  it('concurrent drains of the project produce one entry per event', async () => {
    const w = world();
    const spy = crash();
    await join(w, w.ann);
    spy.mockRestore();
    const host = { kind: 'project' as const, filter: { _id: w.target._id } };
    await Promise.all([outbox.drainHost(host), outbox.drainHost(host), outbox.drainHost(host)]);
    expect(feed()).toEqual(['invite.sent', 'member.joined']);
  });

  it('reads and listings do not drain or write', async () => {
    const w = world();
    const spy = crash();
    await join(w, w.ann);
    spy.mockRestore();
    const events = JSON.stringify(pending(w));
    store.calls.length = 0;
    for (const url of [w.base, `${w.base}/members`, `${w.base}/invitations`, '/api/projects']) expect((await request(app).get(url).set(as(w.owner))).status).toBe(200);
    expect(store.calls.filter((name) => /appendEvent|pullOutbox|findOneAndUpdate|create/.test(name))).toEqual([]);
    expect(JSON.stringify(pending(w))).toBe(events);
    expect(feed()).toEqual([]);
  });
});

describe('G5 for project events', () => {
  const fill = (w: World, count: number) => {
    w.target.outbox = Array.from({ length: count }, (_, i) => ({ eventId: String(i).padStart(24, '0'), type: 'project.updated', at: new Date(), actorId: w.owner._id }));
  };

  it('full and not drainable: 503 ACTIVITY_BACKLOG, the transaction ran twice and aborted both times, nothing changed', async () => {
    const w = world();
    await invite(w, w.ann);
    const value = token();
    crash();
    fill(w, limits.ACTIVITY_OUTBOX_CAPACITY);
    const before = snapshot();
    const res = await accept(w.ann, value);
    expect([res.status, res.body.code]).toEqual([503, 'ACTIVITY_BACKLOG']);
    expect(Object.keys(res.body).sort()).toEqual(['code', 'message']);
    expect([res.status, res.body]).toEqual([contract.writeRefusals.activityBacklog.status, contract.writeRefusals.activityBacklog.body]); // the client pins exactly this
    expect(snapshot()).toBe(before);
    expect(store.transactions.slice(-2).map((t) => t.outcome)).toEqual(['aborted', 'aborted']);
  });

  it('full but drainable: the first attempt aborts, the drain makes room, the second attempt commits', async () => {
    const w = world();
    await invite(w, w.ann);
    fill(w, limits.ACTIVITY_OUTBOX_CAPACITY);
    const res = await accept(w.ann, token());
    expect(res.status).toBe(200);
    expect(store.transactions.slice(-2).map((t) => t.outcome)).toEqual(['aborted', 'committed']);
    expect(feed().filter((type) => type === 'project.updated')).toHaveLength(limits.ACTIVITY_OUTBOX_CAPACITY);
    expect(feed()).toContain('member.joined');
  });

  it('the same for the single-document writes: update and archive are refused, nothing changes', async () => {
    const w = world();
    crash();
    fill(w, limits.ACTIVITY_OUTBOX_CAPACITY);
    const before = snapshot();
    for (const res of [
      await request(app).patch(w.base).set(as(w.owner)).send({ name: 'Nope' }),
      await request(app).post(`${w.base}/archive`).set(as(w.owner)),
    ]) expect([res.status, res.body]).toEqual([contract.writeRefusals.activityBacklog.status, contract.writeRefusals.activityBacklog.body]);
    expect(snapshot()).toBe(before);
  });

  it('49 pending is not full', async () => {
    const w = world();
    crash();
    fill(w, limits.ACTIVITY_OUTBOX_CAPACITY - 1);
    expect((await request(app).patch(w.base).set(as(w.owner)).send({ name: 'Fits' })).status).toBe(200);
    expect(pending(w)).toHaveLength(limits.ACTIVITY_OUTBOX_CAPACITY);
  });
});
