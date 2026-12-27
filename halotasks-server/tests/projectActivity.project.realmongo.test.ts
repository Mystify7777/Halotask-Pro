import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createMongoMemoryReplSet } from './helpers/mongoMemory';
import type { Express } from 'express';
import { resetAllRateLimiters } from '../src/middleware/rateLimit';
import Project from '../src/models/Project.model';
import ProjectActivity from '../src/models/ProjectActivity.model';
import ProjectInvite from '../src/models/ProjectInvite.model';
import ProjectMember from '../src/models/ProjectMember.model';
import User from '../src/models/User.model';
import { ACTIVITY_OUTBOX_CAPACITY } from '../src/config/projectLimits';
import { setEmailService, type EmailMessage } from '../src/services/emailService';
import { withProjectLock } from '../src/services/membershipTransaction';
import { activityStore, drainHost } from '../src/services/projectActivityOutbox';
import { appendProjectEvent } from '../src/services/projectTaskWrites';
import { TEST_JWT_SECRET } from './testConfig';

// P6b on a REAL one-node replica set: the project document as the outbox host.
//   1. the event of a membership change is written INSIDE the transaction: an abort takes it back, a commit keeps it;
//   2. a projection that fails after the commit loses nothing (the event waits in the project's outbox);
//   3. a full project outbox refuses the change (the transaction aborts, nothing is written), and a drainable one is drained;
//   4. many concurrent accepts and concurrent drains give exactly one entry per event;
//   5. project create/update/archive carry their events in the same write; the sweeper index is partial.
// tests/projectActivity.project.routes.test.ts covers the rules against strict doubles. Needs a MongoDB binary like the other
// *.realmongo tests (CI); it is not skipped when one is unavailable.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
const ORIGINAL_BASE = process.env.APP_BASE_URL;
let mongoServer: MongoMemoryReplSet;
let app: Express;
let sent: EmailMessage[] = [];
const spies: Array<{ mockRestore: () => void }> = [];

const makeUser = async (name: string) => {
  const email = `${name}-${new mongoose.Types.ObjectId().toHexString()}@x.test`;
  const user = await User.create({ name, email, passwordHash: 'x' });
  const token = jwt.sign({ userId: user.id, email, name, tv: user.tokenVersion ?? 0 }, TEST_JWT_SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  return { id: user.id as string, email, auth: { Authorization: `Bearer ${token}` } };
};
type Account = Awaited<ReturnType<typeof makeUser>>;

const createProject = async (owner: Account) => {
  resetAllRateLimiters();
  const res = await request(app).post('/api/projects').set(owner.auth).send({ name: 'P' });
  expect(res.status).toBe(201);
  return res.body.project.id as string;
};
const token = () => /#token=([A-Za-z0-9_-]+)/.exec(sent[sent.length - 1].text)![1];
const invite = (owner: Account, projectId: string, user: Account) => request(app).post(`/api/projects/${projectId}/invitations`).set(owner.auth).send({ email: user.email });
const accept = (user: Account, value: string) => request(app).post('/api/invitations/accept').set(user.auth).send({ token: value });
const stored = (projectId: string) => Project.collection.findOne({ _id: new mongoose.Types.ObjectId(projectId) });
const pending = async (projectId: string) => ((await stored(projectId))?.outbox ?? []) as Array<{ type: string }>;
const types = async (projectId: string) => (await ProjectActivity.find({ projectId }).sort({ at: 1, eventId: 1 }).lean()).map((row) => row.type);
const host = (projectId: string) => ({ kind: 'project' as const, filter: { _id: new mongoose.Types.ObjectId(projectId) } });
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
  process.env.APP_BASE_URL = 'http://localhost:5173';
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  setEmailService({
    isConfigured: () => true,
    send: async (message) => {
      sent.push(message);
      return { status: 'sent', provider: 'smtp' };
    },
  });
  mongoServer = await createMongoMemoryReplSet({ replSet: { count: 1 } });
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([User.init(), Project.init(), ProjectMember.init(), ProjectInvite.init(), ProjectActivity.init()]);
}, 120_000);
beforeEach(async () => {
  sent = [];
  resetAllRateLimiters();
  await Promise.all([User.deleteMany({}), Project.deleteMany({}), ProjectMember.deleteMany({}), ProjectInvite.deleteMany({}), ProjectActivity.collection.deleteMany({})]);
});
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));
afterAll(async () => {
  setEmailService(null);
  await mongoose.disconnect();
  await mongoServer?.stop();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
  if (ORIGINAL_BASE === undefined) delete process.env.APP_BASE_URL;
  else process.env.APP_BASE_URL = ORIGINAL_BASE;
});

describe('real MongoDB: the project as a host', () => {
  it('the partial sweeper index exists on Project', async () => {
    const index = (await Project.collection.indexes()).find((i) => JSON.stringify(i.key) === JSON.stringify({ status: 1 }));
    expect(index?.partialFilterExpression).toEqual({ 'outbox.0': { $exists: true } });
  });

  it('create, update, archive, unarchive: each event is in the same write, and the outbox is empty once projected', async () => {
    const owner = await makeUser('owner');
    const id = await createProject(owner);
    await request(app).patch(`/api/projects/${id}`).set(owner.auth).send({ name: 'Renamed' });
    await request(app).post(`/api/projects/${id}/archive`).set(owner.auth);
    await request(app).post(`/api/projects/${id}/archive`).set(owner.auth);
    await request(app).post(`/api/projects/${id}/unarchive`).set(owner.auth);
    expect(await types(id)).toEqual(['project.created', 'project.updated', 'project.archived', 'project.unarchived']);
    expect(await pending(id)).toEqual([]);
  });

  it('a transaction that aborts after appending its event takes the event back; one that commits keeps it', async () => {
    const owner = await makeUser('owner');
    const id = await createProject(owner);
    await expect(
      withProjectLock(id, async (_project, session) => {
        await appendProjectEvent(id, { type: 'member.left', actorId: owner.id, targetUserId: owner.id }, session);
        throw new Error('abort');
      }),
    ).rejects.toThrow('abort');
    expect(await pending(id)).toEqual([]);
    expect(await types(id)).toEqual(['project.created']);

    const spy = breakProjection();
    await withProjectLock(id, async (_project, session) => appendProjectEvent(id, { type: 'member.left', actorId: owner.id, targetUserId: owner.id }, session));
    expect((await pending(id)).map((e) => e.type)).toEqual(['member.left']);
    spy.mockRestore();
    expect(await drainHost(host(id))).toBe(1);
  });

  it('an accept whose projection fails commits the member AND keeps the event pending; the next drain projects it', async () => {
    const owner = await makeUser('owner');
    const ann = await makeUser('ann');
    const id = await createProject(owner);
    await invite(owner, id, ann);
    const value = token();
    const spy = breakProjection();
    const res = await accept(ann, value);
    expect(res.status).toBe(200);
    expect(await ProjectMember.countDocuments({ projectId: id, userId: ann.id, status: 'active' })).toBe(1);
    // invite.sent was projected inline before the projection went down: only the accept is pending.
    expect((await pending(id)).map((e) => e.type)).toEqual(['member.joined']);
    spy.mockRestore();
    await drainHost(host(id));
    expect(await types(id)).toEqual(['project.created', 'invite.sent', 'member.joined']);
    const joined = await ProjectActivity.findOne({ type: 'member.joined' }).lean();
    expect([joined?.actorName, joined?.targetName]).toEqual(['ann', 'ann']);
  });

  it('a full project outbox that cannot be drained refuses the accept with 503 and writes nothing', async () => {
    const owner = await makeUser('owner');
    const ann = await makeUser('ann');
    const id = await createProject(owner);
    await invite(owner, id, ann);
    const value = token();
    breakProjection();
    const events = Array.from({ length: ACTIVITY_OUTBOX_CAPACITY }, () => ({ eventId: new mongoose.Types.ObjectId().toHexString(), type: 'project.updated', at: new Date(), actorId: new mongoose.Types.ObjectId() }));
    await Project.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { outbox: events } });
    const before = JSON.stringify([await stored(id), await ProjectMember.find({ projectId: id }).lean(), await ProjectInvite.find({ projectId: id }).lean()]);
    const res = await accept(ann, value);
    expect([res.status, res.body.code]).toEqual([503, 'ACTIVITY_BACKLOG']);
    expect(JSON.stringify([await stored(id), await ProjectMember.find({ projectId: id }).lean(), await ProjectInvite.find({ projectId: id }).lean()])).toBe(before);
  });

  it('a full but drainable project outbox is drained and the change then commits', async () => {
    const owner = await makeUser('owner');
    const ann = await makeUser('ann');
    const id = await createProject(owner);
    await invite(owner, id, ann);
    const value = token();
    const events = Array.from({ length: ACTIVITY_OUTBOX_CAPACITY }, () => ({ eventId: new mongoose.Types.ObjectId().toHexString(), type: 'project.updated', at: new Date(), actorId: new mongoose.Types.ObjectId(owner.id) }));
    await Project.collection.updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { outbox: events } });
    expect((await accept(ann, value)).status).toBe(200);
    expect(await pending(id)).toEqual([]);
    expect(await ProjectActivity.countDocuments({ type: 'project.updated' })).toBe(ACTIVITY_OUTBOX_CAPACITY);
  });

  it('several people accepting at once: one member.joined each, and concurrent drains add nothing', async () => {
    const owner = await makeUser('owner');
    const id = await createProject(owner);
    const people = await Promise.all(Array.from({ length: 5 }, (_, i) => makeUser(`p${i}`)));
    const tokens: string[] = [];
    for (const person of people) {
      await invite(owner, id, person);
      tokens.push(token());
    }
    await Promise.all(people.map((person, i) => accept(person, tokens[i])));
    await Promise.all(Array.from({ length: 4 }, () => drainHost(host(id)).catch(() => 0)));
    expect((await types(id)).filter((type) => type === 'member.joined')).toHaveLength(5);
    expect(await pending(id)).toEqual([]);
  });

  it('a removal and a leave each leave one event; a repeated removal leaves none', async () => {
    const owner = await makeUser('owner');
    const ann = await makeUser('ann');
    const bob = await makeUser('bob');
    const id = await createProject(owner);
    for (const person of [ann, bob]) {
      await invite(owner, id, person);
      await accept(person, token());
    }
    await request(app).post(`/api/projects/${id}/leave`).set(ann.auth);
    await request(app).delete(`/api/projects/${id}/members/${bob.id}`).set(owner.auth);
    await request(app).delete(`/api/projects/${id}/members/${bob.id}`).set(owner.auth);
    const all = await types(id);
    expect([all.filter((t) => t === 'member.left').length, all.filter((t) => t === 'member.removed').length]).toEqual([1, 1]);
  });

  it('removing someone who already left revokes their new invitation as an invite.revoked event', async () => {
    const owner = await makeUser('owner');
    const ann = await makeUser('ann');
    const id = await createProject(owner);
    await invite(owner, id, ann);
    await accept(ann, token());
    await request(app).post(`/api/projects/${id}/leave`).set(ann.auth);
    await invite(owner, id, ann);
    const before = (await types(id)).length;
    expect((await request(app).delete(`/api/projects/${id}/members/${ann.id}`).set(owner.auth)).status).toBe(204);
    expect((await types(id)).slice(before)).toEqual(['invite.revoked']);
    expect((await request(app).delete(`/api/projects/${id}/members/${ann.id}`).set(owner.auth)).status).toBe(204);
    expect((await types(id)).length).toBe(before + 1);
  });

  it('an active member with a second pending invitation: leaving records member.left and invite.revoked', async () => {
    const owner = await makeUser('owner');
    const ann = await makeUser('ann');
    const id = await createProject(owner);
    await invite(owner, id, ann);
    await accept(ann, token());
    await invite(owner, id, ann);
    const before = (await types(id)).length;
    expect((await request(app).post(`/api/projects/${id}/leave`).set(ann.auth)).status).toBe(204);
    expect((await types(id)).slice(before)).toEqual(['member.left', 'invite.revoked']);
  });
});
