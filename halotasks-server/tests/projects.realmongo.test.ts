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
import User from '../src/models/User.model';
import * as projects from '../src/services/projects';
import { TEST_JWT_SECRET } from './testConfig';

// Issue #70 — what only a REAL MongoDB can show:
//   1. the unique (projectId, userId) index really refuses a second membership, including under concurrent inserts;
//   2. the real filters isolate: casting, status filters and $in against stored ObjectIds;
//   3. the conditional writes: concurrent archives apply once, and an update cannot write over an archived project.
// tests/projects.routes.test.ts covers the routes against doubles. Needs a MongoDB binary, like the other *.realmongo
// tests; it is not skipped when one is unavailable.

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

const create = async (user: Account, name = 'P') => {
  const res = await request(app).post('/api/projects').set(user.auth).send({ name });
  expect(res.status).toBe(201);
  return res.body.project.id as string;
};
const listedIds = async (user: Account, qs = '') =>
  ((await request(app).get(`/api/projects${qs}`).set(user.auth)).body.projects as { id: string }[]).map((p) => p.id);

beforeAll(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([User.init(), Project.init(), ProjectMember.init()]);
});
beforeEach(async () => {
  resetAllRateLimiters();
  await Promise.all([User.deleteMany({}), Project.deleteMany({}), ProjectMember.deleteMany({})]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

describe('real MongoDB: one membership per user per project', () => {
  type Extra = { role?: 'owner' | 'member'; status?: 'active' | 'left' | 'removed' };
  const row = (projectId: mongoose.Types.ObjectId, userId: string, extra: Extra = {}) => ({ projectId, userId, role: 'member' as const, status: 'active' as const, ...extra });

  it('the indexes exist in the database', async () => {
    const indexes = await ProjectMember.collection.indexes();
    expect(indexes.find((i) => JSON.stringify(i.key) === '{"projectId":1,"userId":1}')?.unique).toBe(true);
    expect(indexes.some((i) => JSON.stringify(i.key) === '{"userId":1,"status":1}')).toBe(true);
  });

  it('a second row is refused whatever its role or status (a returning member must reuse the row)', async () => {
    const projectId = new mongoose.Types.ObjectId();
    const user = await makeUser('u');
    await ProjectMember.create(row(projectId, user.id, { status: 'left' }));
    for (const extra of [{}, { role: 'owner' }, { status: 'removed' }] satisfies Extra[]) {
      await expect(ProjectMember.create(row(projectId, user.id, extra))).rejects.toMatchObject({ code: 11000 });
    }
    expect(await ProjectMember.countDocuments({ projectId })).toBe(1);
  });

  it('of 10 concurrent inserts for one (project, user), exactly one succeeds', async () => {
    const projectId = new mongoose.Types.ObjectId();
    const user = await makeUser('u');
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => ProjectMember.create(row(projectId, user.id))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 11000 });
    expect(await ProjectMember.countDocuments({ projectId, userId: user.id })).toBe(1);
  });

  it('the same user in two projects, and two users in one project, are allowed', async () => {
    const [a, b] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    const [u, v] = [await makeUser('u'), await makeUser('v')];
    await ProjectMember.create([row(a, u.id), row(b, u.id), row(a, v.id)]);
    expect(await ProjectMember.countDocuments({})).toBe(3);
  });
});

describe('real MongoDB: isolation', () => {
  it("lists and reads never cross users; archived only when asked; left and removed lose access", async () => {
    const [alice, bob] = [await makeUser('alice'), await makeUser('bob')];
    const mine = await create(alice, 'mine');
    const archived = await create(alice, 'archived');
    const theirs = await create(bob, 'theirs');
    await request(app).post(`/api/projects/${archived}/archive`).set(alice.auth).expect(200);

    expect(await listedIds(alice)).toEqual([mine]);
    expect(await listedIds(alice, '?includeArchived=true')).toEqual([archived, mine]);
    expect(await listedIds(bob, '?includeArchived=true')).toEqual([theirs]);
    for (const path of ['', '/members']) {
      const res = await request(app).get(`/api/projects/${theirs}${path}`).set(alice.auth);
      expect([res.status, res.body]).toEqual([404, { message: 'Project not found' }]);
    }

    await ProjectMember.create({ projectId: theirs, userId: alice.id, role: 'member', status: 'active' });
    expect((await request(app).get(`/api/projects/${theirs}`).set(alice.auth)).status).toBe(200);
    for (const status of ['removed', 'left']) {
      await ProjectMember.updateOne({ projectId: theirs, userId: alice.id }, { $set: { status } });
      expect((await request(app).get(`/api/projects/${theirs}`).set(alice.auth)).status).toBe(404);
      expect(await listedIds(alice)).toEqual([mine]);
    }
  });

  it('the member list returns names, never e-mail addresses', async () => {
    const alice = await makeUser('alice');
    const id = await create(alice);
    const res = await request(app).get(`/api/projects/${id}/members`).set(alice.auth);
    expect(res.body.members).toEqual([{ userId: alice.id, name: 'alice', role: 'owner', joinedAt: expect.any(String) }]);
  });

  it('nonexistent, malformed and upper-case ids behave as designed', async () => {
    const alice = await makeUser('alice');
    const id = await create(alice);
    for (const bad of [new mongoose.Types.ObjectId().toHexString(), '123456789012', 'nope']) {
      expect((await request(app).get(`/api/projects/${bad}`).set(alice.auth)).status).toBe(404);
    }
    expect((await request(app).get(`/api/projects/${id.toUpperCase()}`).set(alice.auth)).body.project.id).toBe(id);
  });

  it('the ownership limit counts real rows: archived projects do not count', async () => {
    const alice = await makeUser('alice');
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) ids.push(await create(alice, `P${i}`));
    expect((await request(app).post('/api/projects').set(alice.auth).send({ name: 'x' })).status).toBe(409);
    await request(app).post(`/api/projects/${ids[0]}/archive`).set(alice.auth).expect(200);
    await create(alice);
  });
});

describe('real MongoDB: lifecycle writes', () => {
  const stored = (id: string) => Project.collection.findOne({ _id: new mongoose.Types.ObjectId(id) });

  it('10 concurrent archives all answer 200 with one archivedAt', async () => {
    const alice = await makeUser('alice');
    const id = await create(alice);
    const results = await Promise.all(Array.from({ length: 10 }, () => request(app).post(`/api/projects/${id}/archive`).set(alice.auth)));
    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(new Set(results.map((r) => r.body.project.archivedAt)).size).toBe(1);
    expect((await stored(id))?.archivedAt?.toISOString()).toBe(results[0].body.project.archivedAt);
  });

  it('unarchive removes archivedAt, and repeating it is harmless', async () => {
    const alice = await makeUser('alice');
    const id = await create(alice);
    await request(app).post(`/api/projects/${id}/archive`).set(alice.auth).expect(200);
    for (let i = 0; i < 2; i += 1) await request(app).post(`/api/projects/${id}/unarchive`).set(alice.auth).expect(200);
    const doc = await stored(id);
    expect(doc?.status).toBe('active');
    expect(doc && 'archivedAt' in doc).toBe(false);
  });

  it('an update after the archive writes nothing (the status is part of the write filter)', async () => {
    const alice = await makeUser('alice');
    const id = await create(alice, 'before');
    await projects.setProjectStatus(id, alice.id, 'archived');
    expect(await projects.updateProject(id, alice.id, { name: 'after', description: null })).toBeNull();
    expect((await stored(id))?.name).toBe('before');
  });

  it('an update sets and clears the description', async () => {
    const alice = await makeUser('alice');
    const id = await create(alice);
    expect((await projects.updateProject(id, alice.id, { description: 'text' }))?.description).toBe('text');
    await projects.updateProject(id, alice.id, { description: null });
    const doc = await stored(id);
    expect(doc && 'description' in doc).toBe(false);
  });
});
