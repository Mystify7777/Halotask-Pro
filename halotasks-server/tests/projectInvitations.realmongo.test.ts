import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { createMongoMemoryReplSet } from './helpers/mongoMemory';
import type { Express } from 'express';
import { resetAllRateLimiters } from '../src/middleware/rateLimit';
import Project from '../src/models/Project.model';
import ProjectInvite from '../src/models/ProjectInvite.model';
import ProjectMember from '../src/models/ProjectMember.model';
import User from '../src/models/User.model';
import { setEmailService, type EmailMessage } from '../src/services/emailService';
import { acceptInvitation } from '../src/services/projectMembership';
import { withProjectLock } from '../src/services/membershipTransaction';
import { generateInviteToken, hashInviteToken } from '../src/utils/inviteToken';
import { TEST_JWT_SECRET } from './testConfig';

// P3 on a REAL one-node replica set: what only a database can show.
//   1. transactions commit or roll back as a whole;
//   2. the project lock really serializes concurrent membership changes (and an archive);
//   3. the unique indexes: token hash, one pending invitation per address, one active owner;
//   4. real casting and filters in the invitation lifecycle.
// Needs a MongoDB binary like the other *.realmongo tests; it is not skipped when one is unavailable.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
const ORIGINAL_BASE = process.env.APP_BASE_URL;
const ROUNDS = 5;

let mongoServer: MongoMemoryReplSet;
let app: Express;
let outbox: EmailMessage[] = [];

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

/** An invitation stored directly, with a known token. */
const seedInvite = async (projectId: string, invitedBy: Account, email: string) => {
  const token = generateInviteToken();
  const now = new Date();
  await ProjectInvite.create({
    projectId, email, tokenHash: hashInviteToken(token), status: 'pending', invitedBy: invitedBy.id, issuedAt: now,
    expiresAt: new Date(now.getTime() + 60_000),
  });
  return token;
};
const addMember = (projectId: string, user: Account) => ProjectMember.create({ projectId, userId: user.id, role: 'member', status: 'active' });

const accept = (user: Account, token: string) => request(app).post('/api/invitations/accept').set(user.auth).send({ token });
const act = (user: Account, projectId: string) => ({
  invite: (email: string) => request(app).post(`/api/projects/${projectId}/invitations`).set(user.auth).send({ email }),
  leave: () => request(app).post(`/api/projects/${projectId}/leave`).set(user.auth),
  remove: (target: Account) => request(app).delete(`/api/projects/${projectId}/members/${target.id}`).set(user.auth),
  transfer: (target: Account) => request(app).post(`/api/projects/${projectId}/transfer-ownership`).set(user.auth).send({ userId: target.id }),
  revoke: (inviteId: unknown) => request(app).delete(`/api/projects/${projectId}/invitations/${String(inviteId)}`).set(user.auth),
  archive: () => request(app).post(`/api/projects/${projectId}/archive`).set(user.auth),
});

const activeOwners = async (projectId: string) =>
  (await ProjectMember.find({ projectId, role: 'owner', status: 'active' }).lean()).map((m) => String(m.userId));
const activeCount = (projectId: string) => ProjectMember.countDocuments({ projectId, status: 'active' });
const memberRow = (projectId: string, user: Account) => ProjectMember.findOne({ projectId, userId: user.id }).lean();
const tokenIn = (message: EmailMessage) => /#token=([A-Za-z0-9_-]+)/.exec(message.text)![1];
const lastToken = () => tokenIn(outbox[outbox.length - 1]);
const invitesOf = (projectId: string) => ProjectInvite.find({ projectId }).lean();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  process.env.JWT_SECRET = TEST_JWT_SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  process.env.PROJECTS_ENABLED = 'true';
  process.env.APP_BASE_URL = 'http://localhost:5173';
  app = ((await import('../src/app.js')) as unknown as { default: Express }).default;
  setEmailService({
    isConfigured: () => true,
    send: async (message) => {
      outbox.push(message);
      return { status: 'sent', provider: 'smtp' };
    },
  });
  mongoServer = await createMongoMemoryReplSet({ replSet: { count: 1 } });
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([User.init(), Project.init(), ProjectMember.init(), ProjectInvite.init()]);
}, 120_000);
beforeEach(async () => {
  outbox = [];
  resetAllRateLimiters();
  await Promise.all([User.deleteMany({}), Project.deleteMany({}), ProjectMember.deleteMany({}), ProjectInvite.deleteMany({})]);
});
afterAll(async () => {
  setEmailService(null);
  await mongoose.disconnect();
  await mongoServer?.stop();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
  if (ORIGINAL_BASE === undefined) delete process.env.APP_BASE_URL;
  else process.env.APP_BASE_URL = ORIGINAL_BASE;
});

describe('real MongoDB: indexes', () => {
  it('exist with their uniqueness and partial filters', async () => {
    const find = async (model: typeof ProjectInvite | typeof ProjectMember, key: object) =>
      (await model.collection.indexes()).find((i) => JSON.stringify(i.key) === JSON.stringify(key));
    expect(await find(ProjectInvite, { tokenHash: 1 })).toMatchObject({ unique: true });
    expect(await find(ProjectInvite, { projectId: 1, email: 1 })).toMatchObject({ unique: true, partialFilterExpression: { status: 'pending' } });
    expect(await find(ProjectMember, { projectId: 1 })).toMatchObject({ unique: true, partialFilterExpression: { role: 'owner', status: 'active' } });
  });

  it('the database refuses a second active owner, but not ended owner rows', async () => {
    const [a, b, c] = [await makeUser('a'), await makeUser('b'), await makeUser('c')];
    const id = await createProject(a);
    await expect(ProjectMember.create({ projectId: id, userId: b.id, role: 'owner', status: 'active' })).rejects.toMatchObject({ code: 11000 });
    await ProjectMember.create({ projectId: id, userId: c.id, role: 'owner', status: 'left' });
  });

  it('allows one pending invitation per address, plus any number of finished ones', async () => {
    const owner = await makeUser('o');
    const id = await createProject(owner);
    await seedInvite(id, owner, 'a@x.test');
    await expect(seedInvite(id, owner, 'a@x.test')).rejects.toMatchObject({ code: 11000 });
    await ProjectInvite.updateMany({}, { $set: { status: 'revoked' } });
    await seedInvite(id, owner, 'a@x.test');
    expect(await ProjectInvite.countDocuments({ projectId: id })).toBe(2);
  });

  it('simultaneous invitations to one address all succeed on one row, whose link is one of those mailed', async () => {
    const owner = await makeUser('o');
    const id = await createProject(owner);
    const results = await Promise.all(Array.from({ length: 3 }, () => act(owner, id).invite('a@x.test')));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const rows = await invitesOf(id);
    expect(rows.map((r) => r.status)).toEqual(['pending']);
    expect(outbox).toHaveLength(3);
    expect(outbox.map((m) => hashInviteToken(tokenIn(m)))).toContain(rows[0].tokenHash);
  });
});

describe('real MongoDB: the lifecycle end to end', () => {
  it('invite, list, accept, remove, old link refused, invite again, rejoin on the same row', async () => {
    const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
    const id = await createProject(owner);
    await act(owner, id).invite(alice.email.toUpperCase()).expect(201);
    const first = lastToken();
    expect((await request(app).get(`/api/projects/${id}/invitations`).set(owner.auth)).body.invitations).toHaveLength(1);
    expect(JSON.stringify(await ProjectInvite.collection.find({}).toArray())).not.toContain(first);

    await accept(alice, first).expect(200);
    const joined = await memberRow(id, alice);
    await act(owner, id).remove(alice).expect(204);
    expect((await memberRow(id, alice))?.endedAt).toBeInstanceOf(Date);
    await accept(alice, first).expect(400);

    await new Promise((resolve) => setTimeout(resolve, 5)); // the new link is issued after the removal
    await act(owner, id).invite(alice.email).expect(201);
    await accept(alice, lastToken()).expect(200);
    const rejoined = await memberRow(id, alice);
    expect(String(rejoined?._id)).toBe(String(joined?._id));
    expect(rejoined).toMatchObject({ role: 'member', status: 'active' });
    expect(rejoined && 'endedAt' in rejoined).toBe(false);
  });

  it('the lock leaves updatedAt alone and advances the revision', async () => {
    const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
    const id = await createProject(owner);
    const before = await Project.findById(id).lean();
    await accept(alice, await seedInvite(id, owner, alice.email)).expect(200);
    const after = await Project.findById(id).lean();
    expect(after?.updatedAt?.getTime()).toBe(before?.updatedAt?.getTime());
    expect(after?.membershipRevision).toBe((before?.membershipRevision ?? 0) + 1);
  });

  it('a transaction that throws keeps nothing', async () => {
    const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
    const id = await createProject(owner);
    await expect(
      withProjectLock(id, async (_project, session) => {
        await ProjectMember.create([{ projectId: id, userId: alice.id, role: 'member', status: 'active' }], { session });
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(await memberRow(id, alice)).toBeNull();
    expect((await Project.findById(id).lean())?.membershipRevision).toBe(0);
  });
});

describe('real MongoDB: concurrency', () => {
  it(`the same account accepting one token 5 times at once: all succeed, one membership (${ROUNDS} rounds)`, async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
      const id = await createProject(owner);
      const token = await seedInvite(id, owner, alice.email);
      const results = await Promise.all(Array.from({ length: 5 }, () => acceptInvitation(alice.id, token)));
      expect(results.map((r) => r.ok)).toEqual(Array(5).fill(true));
      expect(results.filter((r) => r.ok && !r.value.alreadyMember)).toHaveLength(1);
      expect(await ProjectMember.countDocuments({ projectId: id, userId: alice.id })).toBe(1);
      expect(await ProjectInvite.countDocuments({ projectId: id, status: 'accepted' })).toBe(1);
    }
  });

  it('with one place left, only one of two invitees gets it (the lock makes the member limit hold)', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      const owner = await makeUser('owner');
      const id = await createProject(owner);
      await ProjectMember.insertMany(Array.from({ length: 23 }, () => ({ projectId: id, userId: new mongoose.Types.ObjectId(), role: 'member' as const, status: 'active' as const })));
      const invitees = [await makeUser('a'), await makeUser('b')];
      const tokens = await Promise.all(invitees.map((u) => seedInvite(id, owner, u.email)));
      const results = await Promise.all(invitees.map((u, i) => acceptInvitation(u.id, tokens[i])));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: 'MEMBER_LIMIT_REACHED' });
      expect(await activeCount(id)).toBe(25);
      expect(await ProjectInvite.countDocuments({ projectId: id, status: 'pending' })).toBe(1);
    }
  });

  it('accept racing revoke: exactly one wins and the records agree', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      resetAllRateLimiters();
      const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
      const id = await createProject(owner);
      const token = await seedInvite(id, owner, alice.email);
      const invite = await ProjectInvite.findOne({ projectId: id }).lean();
      const [accepted, revoked] = await Promise.all([accept(alice, token), act(owner, id).revoke(invite!._id)]);
      const status = (await ProjectInvite.findById(invite!._id).lean())?.status;
      if (accepted.status === 200) expect([revoked.status, status, Boolean(await memberRow(id, alice))]).toEqual([409, 'accepted', true]);
      else expect([accepted.status, revoked.status, status, Boolean(await memberRow(id, alice))]).toEqual([400, 204, 'revoked', false]);
    }
  });

  // Checks only that the answer and the stored row agree in either order. That no accept can commit across an archive is
  // what the next test shows.
  it('accept racing archive: the answer and the membership agree', async () => {
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      resetAllRateLimiters();
      const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
      const id = await createProject(owner);
      const token = await seedInvite(id, owner, alice.email);
      const [accepted, archived] = await Promise.all([accept(alice, token), act(owner, id).archive()]);
      expect(archived.status).toBe(200);
      expect([200, 409]).toContain(accepted.status);
      expect(Boolean(await memberRow(id, alice))).toBe(accepted.status === 200);
    }
  });

  // The deterministic half of that race: without the lock an accept could commit after an archive it never saw.
  it('an archive cannot commit while a membership transaction on the project is open', async () => {
    const owner = await makeUser('owner');
    const id = await createProject(owner);
    let settled = false;
    let archive!: Promise<unknown>;
    await withProjectLock(id, async () => {
      archive = Project.updateOne({ _id: id }, { $set: { status: 'archived', archivedAt: new Date() } }).then(() => {
        settled = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(settled).toBe(false);
    });
    await archive;
    expect((await Project.findById(id).lean())?.status).toBe('archived');
  });

  it('accept racing removal of the same person: they never end up active again through the old link', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      resetAllRateLimiters();
      const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
      const id = await createProject(owner);
      await addMember(id, alice);
      const token = await seedInvite(id, owner, alice.email);
      const [accepted, removed] = await Promise.all([accept(alice, token), act(owner, id).remove(alice)]);
      expect(removed.status).toBe(204);
      expect([200, 400]).toContain(accepted.status); // 200 only as "already a member", before the removal
      expect((await memberRow(id, alice))?.status).toBe('removed');
    }
  });

  // The races between sending, revoking and removal. A lock gives one of the two orders, never a mixture, so each test
  // accepts either order and checks that everything agrees with it.

  it(`removal racing a resend to the same person: no link issued before the removal survives it (${ROUNDS * 2} rounds)`, async () => {
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      resetAllRateLimiters();
      outbox = [];
      const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
      const id = await createProject(owner);
      await addMember(id, alice);
      const old = await seedInvite(id, owner, alice.email);
      const [invited, removed] = await Promise.all([act(owner, id).invite(alice.email), act(owner, id).remove(alice)]);
      expect([invited.status, removed.status]).toEqual([201, 204]);

      const endedAt = (await memberRow(id, alice))!.endedAt!.getTime();
      const rows = await invitesOf(id);
      const pending = rows.filter((r) => r.status === 'pending');
      if (pending.length === 0) {
        // Resend first: it rotated the one row, which the removal then revoked.
        expect(rows.map((r) => r.status)).toEqual(['revoked']);
        await accept(alice, lastToken()).expect(400);
      } else {
        // Removal first: the old row is revoked and the invitation is a new one, dated no earlier than the removal.
        expect(rows.map((r) => r.status).sort()).toEqual(['pending', 'revoked']);
        expect(pending[0].issuedAt.getTime()).toBeGreaterThanOrEqual(endedAt);
        expect(String(pending[0]._id)).toBe(invited.body.invitation.id);
        // It works, except on a same-millisecond tie with the removal, which fails closed.
        await accept(alice, lastToken()).expect(pending[0].issuedAt.getTime() > endedAt ? 200 : 400);
      }
      await accept(alice, old).expect(400);
    }
  });

  it(`revoke racing a resend: the revoked row never comes back (${ROUNDS * 2} rounds)`, async () => {
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      resetAllRateLimiters();
      outbox = [];
      const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
      const id = await createProject(owner);
      const old = await seedInvite(id, owner, alice.email);
      const original = String((await invitesOf(id))[0]._id);
      const [revoked, resent] = await Promise.all([act(owner, id).revoke(original), act(owner, id).invite(alice.email)]);
      expect([revoked.status, resent.status]).toEqual([204, 201]);

      const rows = await invitesOf(id);
      expect(rows.find((r) => String(r._id) === original)?.status).toBe('revoked');
      if (resent.body.invitation.id === original) {
        // Resend first: the revoke ended the row it had just given a new link.
        expect(rows).toHaveLength(1);
        await accept(alice, lastToken()).expect(400);
      } else {
        // Revoke first: the later invitation is a separate, working one.
        expect(rows.map((r) => r.status).sort()).toEqual(['pending', 'revoked']);
        expect(String(rows.find((r) => r.status === 'pending')!._id)).toBe(resent.body.invitation.id);
        await accept(alice, lastToken()).expect(200);
      }
      await accept(alice, old).expect(400);
    }
  });

  /** Someone already removed, who then received a new invitation. */
  const removedWithPendingInvite = async () => {
    const [owner, alice] = [await makeUser('owner'), await makeUser('alice')];
    const id = await createProject(owner);
    await addMember(id, alice);
    await act(owner, id).remove(alice).expect(204);
    await pause(5); // the new link is issued after the removal
    const token = await seedInvite(id, owner, alice.email);
    return { owner, alice, id, token };
  };

  it('repeated removal revokes the pending invitation, also when sent twice at once', async () => {
    const { owner, alice, id, token } = await removedWithPendingInvite();
    const endedAt = (await memberRow(id, alice))!.endedAt!.getTime();
    const results = await Promise.all([act(owner, id).remove(alice), act(owner, id).remove(alice)]);
    expect(results.map((r) => r.status)).toEqual([204, 204]);
    expect((await invitesOf(id)).map((r) => r.status)).toEqual(['revoked']);
    expect((await memberRow(id, alice))!.endedAt!.getTime()).toBe(endedAt);
    await accept(alice, token).expect(400);
  });

  it(`repeated removal racing the accept of that invitation: they end up removed in either order (${ROUNDS * 2} rounds)`, async () => {
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      resetAllRateLimiters();
      const { owner, alice, id, token } = await removedWithPendingInvite();
      const [accepted, removed] = await Promise.all([accept(alice, token), act(owner, id).remove(alice)]);
      expect(removed.status).toBe(204);
      // 200: they rejoined and were then removed. 400: the invitation was revoked first.
      expect([200, 400]).toContain(accepted.status);
      expect((await memberRow(id, alice))?.status).toBe('removed');
      expect((await invitesOf(id))[0].status).toBe(accepted.status === 200 ? 'accepted' : 'revoked');
      await accept(alice, token).expect(400);
    }
  });

  // The deterministic half of the races above: while one membership transaction is open on the project, neither a send
  // nor a revoke can commit, and nothing is mailed.
  it.each(['send', 'revoke'] as const)('a %s cannot commit while a membership transaction on the project is open', async (kind) => {
    const owner = await makeUser('owner');
    const id = await createProject(owner);
    await seedInvite(id, owner, 'a@x.test');
    const before = (await invitesOf(id))[0];
    let settled = false;
    let outcomeOfRequest!: Promise<{ status: number }>;
    await withProjectLock(id, async () => {
      const pending = kind === 'send' ? act(owner, id).invite('a@x.test') : act(owner, id).revoke(before._id);
      outcomeOfRequest = pending.then((res) => {
        settled = true;
        return res;
      });
      await pause(500);
      expect(settled).toBe(false);
      expect(outbox).toEqual([]);
      const [during] = await invitesOf(id);
      expect([during.status, during.tokenHash]).toEqual(['pending', before.tokenHash]);
    });
    expect((await outcomeOfRequest).status).toBe(kind === 'send' ? 201 : 204);
  });

  it('with one pending place left, only one of three simultaneous invitations gets it', async () => {
    const owner = await makeUser('owner');
    const id = await createProject(owner);
    const now = new Date();
    await ProjectInvite.insertMany(
      Array.from({ length: 99 }, (_, i) => ({
        projectId: id, email: `p${i}@x.test`, tokenHash: `seed-${id}-${i}`, status: 'pending' as const, invitedBy: owner.id, issuedAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
      })),
    );
    const results = await Promise.all(['a@x.test', 'b@x.test', 'c@x.test'].map((email) => act(owner, id).invite(email)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await ProjectInvite.countDocuments({ projectId: id, status: 'pending' })).toBe(100);
    expect(outbox).toHaveLength(1);
  });

  it('two transfers from the same owner at once: one wins, exactly one owner', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      resetAllRateLimiters();
      const [owner, a, b] = [await makeUser('owner'), await makeUser('a'), await makeUser('b')];
      const id = await createProject(owner);
      await addMember(id, a);
      await addMember(id, b);
      const results = await Promise.all([act(owner, id).transfer(a), act(owner, id).transfer(b)]);
      expect(results.map((r) => r.status).sort()).toEqual([204, 403]);
      expect(await activeOwners(id)).toEqual([results[0].status === 204 ? a.id : b.id]);
      expect(await activeCount(id)).toBe(3);
    }
  });

  it('the target leaving while ownership is transferred to them: never zero owners', async () => {
    for (let round = 0; round < ROUNDS * 2; round += 1) {
      resetAllRateLimiters();
      const [owner, a] = [await makeUser('owner'), await makeUser('a')];
      const id = await createProject(owner);
      await addMember(id, a);
      const [moved, left] = await Promise.all([act(owner, id).transfer(a), act(a, id).leave()]);
      expect([[204, 409], [404, 204]]).toContainEqual([moved.status, left.status]);
      expect(await activeOwners(id)).toEqual([moved.status === 204 ? a.id : owner.id]);
    }
  });

  it('removing the target while ownership is transferred between others: one owner, and a former owner cannot remove', async () => {
    for (let round = 0; round < ROUNDS; round += 1) {
      resetAllRateLimiters();
      const [owner, a, b] = [await makeUser('owner'), await makeUser('a'), await makeUser('b')];
      const id = await createProject(owner);
      await addMember(id, a);
      await addMember(id, b);
      const [moved, removed] = await Promise.all([act(owner, id).transfer(a), act(owner, id).remove(b)]);
      expect(moved.status).toBe(204);
      expect([204, 403]).toContain(removed.status);
      expect((await memberRow(id, b))?.status).toBe(removed.status === 204 ? 'removed' : 'active');
      expect(await activeOwners(id)).toEqual([a.id]);
    }
  });
});
