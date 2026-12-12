import { readFileSync } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express, RequestHandler } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addInvite, addMember, addProject, addUser, nextId, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble,
  resetStore, startSessionDouble, store, transactionOpen, UserDouble, type Row,
} from './helpers/projectDoubles';
import type { EmailMessage, SendResult } from '../src/services/emailService';
import { ProjectActivityDouble } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// P3: invitations and membership against the REAL app with strict in-memory models and a transaction double that rolls
// back but never conflicts. Atomicity and concurrency on a real database: tests/projectInvitations.realmongo.test.ts.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
const ORIGINAL_BASE = process.env.APP_BASE_URL;
const DAY = 24 * 60 * 60 * 1000;

let app: Express;
let invitationRouter: { stack: Array<{ route?: { path: string; methods: Record<string, boolean> }; handle: unknown }> };
let requireAuth: RequestHandler;
let resetAllRateLimiters: () => void;
let hashInviteToken: (token: string) => string;

const mail = { sent: [] as EmailMessage[], policies: [] as string[], duringTransaction: [] as boolean[], configured: true, result: { status: 'sent', provider: 'smtp' } as SendResult };
/** Everything written to the console during a test. */
let output: string[] = [];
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
  invitationRouter = (await import('../src/routes/invitation.routes.js')).invitationRouter as unknown as typeof invitationRouter;
  requireAuth = (await import('../src/middleware/auth.middleware.js')).requireAuth as unknown as RequestHandler;
  resetAllRateLimiters = (await import('../src/middleware/rateLimit.js')).resetAllRateLimiters;
  hashInviteToken = (await import('../src/utils/inviteToken.js')).hashInviteToken;
  (await import('../src/services/emailService.js')).setEmailService({
    isConfigured: () => mail.configured,
    send: async (message, policy) => {
      mail.sent.push(message);
      mail.policies.push(policy);
      mail.duringTransaction.push(transactionOpen());
      return mail.result;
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
  resetAllRateLimiters();
  process.env.APP_BASE_URL = 'https://app.example.test';
  Object.assign(mail, { sent: [], policies: [], duringTransaction: [], configured: true, result: { status: 'sent', provider: 'smtp' } });
  output = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    spies.push(vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      output.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack} ${JSON.stringify(a)}` : JSON.stringify(a))).join(' '));
    }));
  }
});
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));

const as = (user: Row) => ({
  Authorization: `Bearer ${jwt.sign({ userId: user._id, email: user.email, name: user.name, tv: user.tokenVersion }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`,
});

const world = () => {
  const owner = addUser('Owner');
  const target = addProject(owner);
  const base = `/api/projects/${target._id}`;
  return { owner, target, base };
};
type World = ReturnType<typeof world>;

const invite = (w: World, email: unknown, by: Row = w.owner) => request(app).post(`${w.base}/invitations`).set(as(by)).send({ email });
const accept = (user: Row, token: unknown) => request(app).post('/api/invitations/accept').set(as(user)).send({ token });
const leave = (w: World, user: Row) => request(app).post(`${w.base}/leave`).set(as(user));
const remove = (w: World, target: Row, by: Row = w.owner) => request(app).delete(`${w.base}/members/${target._id}`).set(as(by));
const transfer = (w: World, to: unknown, by: Row = w.owner) => request(app).post(`${w.base}/transfer-ownership`).set(as(by)).send({ userId: to });

const lastToken = () => /#token=([A-Za-z0-9_-]+)/.exec(mail.sent[mail.sent.length - 1].text)![1];
/** Invites through the API and returns the token from the e-mail, the only place it goes. */
const invitedToken = async (w: World, user: Row) => {
  expect((await invite(w, user.email)).status).toBe(201);
  return lastToken();
};
const rowOf = (w: World, user: Row) => store.members.find((m) => m.projectId === w.target._id && m.userId === user._id);
const owners = (w: World) => store.members.filter((m) => m.projectId === w.target._id && m.role === 'owner' && m.status === 'active').map((m) => m.userId);
const snapshot = () => JSON.stringify([store.projects, store.members, store.invites]);

const INVALID = { code: 'INVITATION_INVALID', message: 'This invitation is invalid or has expired' };

const expectUnchanged = async (act: () => request.Test, status: number, body: object) => {
  const before = snapshot();
  const res = await act();
  expect([res.status, res.body]).toEqual([status, body]);
  expect(snapshot()).toBe(before);
};

describe('the accept router', () => {
  it('has exactly POST /accept, behind requireAuth and nothing else outside a route', () => {
    const routes = invitationRouter.stack.flatMap((l) => (l.route ? Object.keys(l.route.methods).map((m) => `${m} ${l.route!.path}`) : []));
    expect(routes).toEqual(['post /accept']);
    expect(invitationRouter.stack.filter((l) => !l.route).map((l) => l.handle)).toEqual([requireAuth]);
    expect(invitationRouter.stack[0].handle).toBe(requireAuth);
  });

  it('401 without or with a revoked session, reading nothing about invitations', async () => {
    const user = addUser('U');
    const stale = as(user);
    user.tokenVersion = 1;
    for (const res of [await request(app).post('/api/invitations/accept').send({ token: 'x' }), await request(app).post('/api/invitations/accept').set(stale).send({ token: 'x' })]) {
      expect(res.status).toBe(401);
    }
    expect(store.calls.filter((c) => !c.startsWith('User.'))).toEqual([]);
  });

  it('there is no preview or lookup route', async () => {
    const user = addUser('U');
    for (const path of ['/api/invitations', '/api/invitations/accept', `/api/invitations/${'a'.repeat(43)}`]) {
      expect((await request(app).get(path).set(as(user))).status).toBe(404);
    }
  });
});

describe('sending an invitation', () => {
  it('stores only the hash, mails the link in the fragment, and never returns or logs the token', async () => {
    const w = world();
    const res = await invite(w, '  Alice@X.Test ');
    expect(res.status).toBe(201);
    const token = lastToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(store.invites).toHaveLength(1);
    expect(store.invites[0]).toMatchObject({ projectId: w.target._id, email: 'alice@x.test', status: 'pending', invitedBy: w.owner._id, tokenHash: hashInviteToken(token) });
    expect(store.invites[0].expiresAt.getTime() - store.invites[0].issuedAt.getTime()).toBe(7 * DAY);
    expect(mail.sent[0].to).toBe('alice@x.test');
    expect(mail.sent[0].text).toContain(`https://app.example.test/invitations/accept#token=${token}`);
    expect(mail.policies).toEqual(['definite-only']);
    expect(res.body).toEqual({
      delivery: 'sent',
      invitation: { id: store.invites[0]._id, email: 'alice@x.test', status: 'pending', expired: false, invitedBy: w.owner._id, sentAt: expect.any(String), expiresAt: expect.any(String) },
    });

    const list = await request(app).get(`${w.base}/invitations`).set(as(w.owner));
    for (const text of [JSON.stringify(res.body), JSON.stringify(list.body), JSON.stringify(store.invites), output.join('\n')]) {
      expect(text).not.toContain(token);
    }
    expect(JSON.stringify([res.body, list.body])).not.toContain(store.invites[0].tokenHash);
  });

  it('uses the stored inviter name, not the one in the token', async () => {
    const w = world();
    const token = jwt.sign({ userId: w.owner._id, email: w.owner.email, name: 'Forged Name', tv: 0 }, SECRET, { algorithm: 'HS256' });
    await request(app).post(`${w.base}/invitations`).set('Authorization', `Bearer ${token}`).send({ email: 'a@x.test' }).expect(201);
    expect(mail.sent[0].text).toContain('Owner invited you');
    expect(mail.sent[0].text).not.toContain('Forged');
  });

  it('answers the same, and reads no account by address, whether the address is unknown, registered or already a member', async () => {
    const w = world();
    const registered = addUser('Registered');
    const member = addUser('Member');
    addMember(w.target, member, 'member');
    const shapes: unknown[] = [];
    for (const email of ['nobody@x.test', registered.email, member.email, w.owner.email]) {
      store.calls.length = 0;
      const res = await invite(w, email);
      shapes.push([res.status, Object.keys(res.body).sort(), Object.keys(res.body.invitation).sort(), res.body.delivery, [...store.calls]]);
    }
    for (const shape of shapes) expect(shape).toEqual(shapes[0]);
    // The only account lookup besides the inviter's name is the projector's name snapshot AFTER the commit (P6b), and the double's
    // User.find accepts an _id filter only, so a lookup by address would have thrown. Inside the transaction there is none.
    expect(store.transactions.flatMap((t) => t.ops)).not.toContain('User.find');
  });

  it('inviting again rotates the one pending row: the old link dies, the new one works', async () => {
    const w = world();
    const alice = addUser('Alice');
    const first = await invitedToken(w, alice);
    const second = await invitedToken(w, alice);
    expect(second).not.toBe(first);
    expect(store.invites).toHaveLength(1);
    await expectUnchanged(() => accept(alice, first), 400, INVALID);
    expect((await accept(alice, second)).status).toBe(200);
  });

  it('an expired pending row is revived with a new expiry', async () => {
    const w = world();
    const old = addInvite(w.target, 'a@x.test', { expiresAt: new Date(Date.now() - 1000) });
    await invite(w, 'a@x.test').expect(201);
    expect(store.invites).toHaveLength(1);
    expect(old.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * DAY);
  });

  it('after an accepted or revoked invitation a new row is created', async () => {
    const w = world();
    addInvite(w.target, 'a@x.test', { status: 'revoked' });
    addInvite(w.target, 'a@x.test', { status: 'accepted' });
    await invite(w, 'a@x.test').expect(201);
    expect(store.invites.map((i) => i.status).sort()).toEqual(['accepted', 'pending', 'revoked']);
  });

  it('stores under the project lock, and mails only after the commit with no transaction open', async () => {
    await invite(world(), 'a@x.test').expect(201);
    expect(store.transactions.map((t) => [t.outcome, t.ops[0]])).toEqual([['committed', 'Project.lock']]);
    expect(store.transactions[0].ops).toEqual(expect.arrayContaining(['ProjectMember.findOne', 'ProjectInvite.countDocuments', 'ProjectInvite.create']));
    expect(mail.duringTransaction).toEqual([false]);
  });

  it('a transaction the driver runs again leaves one row and sends one e-mail, whose link is the stored one', async () => {
    const w = world();
    store.fault.transientOnce = true;
    await invite(w, 'a@x.test').expect(201);
    expect(store.transactions.map((t) => t.outcome)).toEqual(['aborted', 'committed']);
    expect(store.invites).toHaveLength(1);
    expect(mail.sent).toHaveLength(1);
    expect(store.invites[0].tokenHash).toBe(hashInviteToken(lastToken()));
  });

  it('nothing is mailed when the write does not commit', async () => {
    const w = world();
    store.fault.commit = true;
    expect((await invite(w, 'a@x.test')).status).toBe(500);
    expect(store.transactions[0].ops).toContain('ProjectInvite.create'); // it failed after the write, not before
    expect([store.invites.length, mail.sent.length]).toEqual([0, 0]);
  });

  it.each([
    ['demoted', (w: World) => { rowOf(w, w.owner)!.role = 'member'; }, 403, 'FORBIDDEN'],
    ['removed', (w: World) => { rowOf(w, w.owner)!.status = 'removed'; }, 404, undefined],
    ['looking at a project that was archived', (w: World) => { w.target.status = 'archived'; }, 409, 'PROJECT_ARCHIVED'],
  ] as const)('a sender %s after the route check: refused inside the transaction, nothing stored or mailed', async (_label, change, status, code) => {
    const w = world();
    store.hooks.beforeTransaction = () => change(w);
    const res = await invite(w, 'a@x.test');
    expect([res.status, res.body.code]).toEqual([status, code]);
    expect([store.invites.length, mail.sent.length]).toEqual([0, 0]);
    expect(store.transactions.map((t) => t.outcome)).toEqual(['aborted']);
  });

  it('on a standalone database: 503, nothing stored or mailed', async () => {
    const w = world();
    store.fault.standalone = true;
    await expectUnchanged(() => invite(w, 'a@x.test'), 503, { code: 'TRANSACTIONS_UNAVAILABLE', message: 'This change is not available on this server' });
    expect(mail.sent).toEqual([]);
  });

  it.each([
    ['no email provider', () => { mail.configured = false; }],
    ['no APP_BASE_URL', () => { delete process.env.APP_BASE_URL; }],
    ['a non-http APP_BASE_URL', () => { process.env.APP_BASE_URL = 'javascript:alert(1)'; }],
    ['an APP_BASE_URL with credentials', () => { process.env.APP_BASE_URL = 'https://u:p@app.example.test'; }],
    ['an APP_BASE_URL that is not a URL', () => { process.env.APP_BASE_URL = 'app.example.test'; }],
  ])('503 with %s: nothing is created or sent', async (_label, arrange) => {
    const w = world();
    arrange();
    await expectUnchanged(() => invite(w, 'a@x.test'), 503, { code: 'INVITATIONS_UNAVAILABLE', message: 'Invitations are not available on this server' });
    expect(mail.sent).toEqual([]);
  });

  it('the link uses only the configured origin, whatever headers say', async () => {
    const w = world();
    process.env.APP_BASE_URL = 'https://app.example.test/some/path?x=1#y';
    await invite(w, 'a@x.test').set('Host', 'evil.test').set('Origin', 'https://evil.test').set('X-Forwarded-Host', 'evil.test').expect(201);
    expect(mail.sent[0].text).toContain('\nhttps://app.example.test/invitations/accept#token=');
    expect(mail.sent[0].text + mail.sent[0].html).not.toContain('evil');
  });

  it.each([
    [{ status: 'failed', codes: ['smtp:EAUTH'] }, 'failed'],
    [{ status: 'unknown', codes: ['smtp:ETIMEDOUT'] }, 'unknown'],
    [{ status: 'unconfigured' }, 'failed'],
  ] as const)('a send result of %j keeps the invitation and reports %s', async (result, delivery) => {
    const w = world();
    mail.result = result as unknown as SendResult;
    const res = await invite(w, 'a@x.test');
    expect([res.status, res.body.delivery]).toEqual([201, delivery]);
    expect(store.invites).toHaveLength(1);
    expect(store.invites[0].status).toBe('pending');
    expect(output.join('\n')).not.toContain(lastToken());
  });

  it.each([
    undefined, [], {}, { email: 5 }, { email: '' }, { email: 'not-an-email' }, { email: 'a@x.test', role: 'owner' }, { email: 'a@x.test,b@x.test' },
    { email: 'evil,a@x.test' }, { email: 'evil;a@x.test' }, { email: '<a@x.test>' }, { email: 'a"b@x.test' }, { email: 'a\u0000@x.test' }, { email: 'a‮@x.test' },
    { email: 'group:a@x.test' }, { email: 'a\\b@x.test' }, { email: `${'a'.repeat(250)}@x.test` },
  ])('400 for %j', async (body) => {
    const w = world();
    const res = await request(app).post(`${w.base}/invitations`).set(as(w.owner)).send(body as object);
    expect(res.status).toBe(400);
    expect([store.invites.length, mail.sent.length]).toEqual([0, 0]);
  });

  it("allows an apostrophe, a plus and dots in the address", async () => {
    await invite(world(), "o'brien+team.a@mail.x.test").expect(201);
  });

  describe('the 100 pending limit', () => {
    const fill = (w: World, count: number, extra: Row = {}) => Array.from({ length: count }, (_, i) => addInvite(w.target, `p${i}-${nextId()}@x.test`, extra));

    it('allows the 100th and refuses the 101st, mailing nothing', async () => {
      const w = world();
      fill(w, 99);
      await invite(w, 'a@x.test').expect(201);
      const sent = mail.sent.length;
      await expectUnchanged(() => invite(w, 'b@x.test'), 409, { code: 'INVITE_LIMIT_REACHED', message: 'A project can have at most 100 pending invitations' });
      expect(mail.sent).toHaveLength(sent);
    });

    it('does not count expired, accepted, revoked or other projects; a resend of a live one is always allowed', async () => {
      const w = world();
      const live = fill(w, 99);
      fill(w, 5, { expiresAt: new Date(Date.now() - 1) });
      fill(w, 5, { status: 'revoked' });
      fill(w, 5, { status: 'accepted' });
      fill(world(), 100);
      await invite(w, 'a@x.test').expect(201);
      await invite(w, live[0].email).expect(201);
    });

    it('reviving an expired row counts as adding one', async () => {
      const w = world();
      fill(w, 100);
      addInvite(w.target, 'old@x.test', { expiresAt: new Date(Date.now() - 1) });
      expect((await invite(w, 'old@x.test')).status).toBe(409);
    });
  });
});

describe('invitation rate limits', () => {
  it('3 per sender and address per hour, in any spelling; another sender and another address are unaffected', async () => {
    const w = world();
    for (const email of ['a@x.test', 'A@x.test', ' a@X.test ']) await invite(w, email).expect(201);
    const limited = await invite(w, 'a@x.test');
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    await invite(w, 'b@x.test').expect(201);
    await invite(world(), 'a@x.test').expect(201);
    expect(mail.sent).toHaveLength(5);
  });

  it('20 per user per hour', async () => {
    const w = world();
    for (let i = 0; i < 20; i += 1) await invite(w, `u${i}@x.test`).expect(201);
    expect((await invite(w, 'last@x.test')).status).toBe(429);
  });

  it('60 per IP per hour across users', async () => {
    for (let u = 0; u < 3; u += 1) {
      const w = world();
      for (let i = 0; i < 20; i += 1) await invite(w, `u${u}-${i}@x.test`).expect(201);
    }
    expect((await invite(world(), 'z@x.test')).status).toBe(429);
  });

  it('someone not allowed to invite spends nothing', async () => {
    const w = world();
    const member = addUser('Member');
    addMember(w.target, member, 'member');
    for (let i = 0; i < 25; i += 1) expect((await invite(w, 'a@x.test', member)).status).toBe(403);
    await invite(w, 'a@x.test').expect(201);
  });

  it('accepting: 20 attempts per user per 15 minutes', async () => {
    const user = addUser('U');
    for (let i = 0; i < 20; i += 1) expect((await accept(user, 'nope')).status).toBe(400);
    expect((await accept(user, 'nope')).status).toBe(429);
    expect((await accept(addUser('V'), 'nope')).status).toBe(400);
  });

  it('accepting: 60 attempts per IP per 15 minutes', async () => {
    for (let u = 0; u < 3; u += 1) {
      const user = addUser(`U${u}`);
      for (let i = 0; i < 20; i += 1) await accept(user, 'nope').expect(400);
    }
    expect((await accept(addUser('W'), 'nope')).status).toBe(429);
  });
});

describe('listing and revoking', () => {
  it('lists this project\'s pending invitations, newest first, expired ones marked', async () => {
    const w = world();
    const older = addInvite(w.target, 'old@x.test', { issuedAt: new Date(Date.now() - 8 * DAY), expiresAt: new Date(Date.now() - DAY) });
    const newer = addInvite(w.target, 'new@x.test');
    addInvite(w.target, 'done@x.test', { status: 'accepted' });
    addInvite(w.target, 'no@x.test', { status: 'revoked' });
    addInvite(world().target, 'theirs@x.test');
    const res = await request(app).get(`${w.base}/invitations`).set(as(w.owner));
    expect(res.body.invitations.map((i: Row) => [i.id, i.expired])).toEqual([[newer._id, false], [older._id, true]]);
    for (const entry of res.body.invitations) expect(Object.keys(entry).sort()).toEqual(['email', 'expired', 'expiresAt', 'id', 'invitedBy', 'sentAt', 'status']);
  });

  const revoke = (w: World, id: string) => request(app).delete(`${w.base}/invitations/${id}`).set(as(w.owner));

  it('revoking stops the link, and repeating it succeeds', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    await revoke(w, store.invites[0]._id).expect(204);
    await revoke(w, store.invites[0]._id).expect(204);
    await expectUnchanged(() => accept(alice, token), 400, INVALID);
  });

  it("another project's invitation id is 404 and untouched, even for an owner of both", async () => {
    const w = world();
    const other = addProject(w.owner);
    const theirs = addInvite(other, 'a@x.test');
    await expectUnchanged(() => revoke(w, theirs._id), 404, { message: 'Invitation not found' });
    expect(theirs.status).toBe('pending');
  });

  it.each(['abc', nextId()])('unknown or malformed id %j: 404', async (id) => {
    const w = world();
    await expectUnchanged(() => revoke(w, id), 404, { message: 'Invitation not found' });
  });

  it('revokes under the project lock', async () => {
    const w = world();
    const row = addInvite(w.target, 'a@x.test');
    await revoke(w, row._id).expect(204);
    expect(store.transactions.map((t) => [t.outcome, t.ops[0]])).toEqual([['committed', 'Project.lock']]);
    expect(store.transactions[0].ops).toEqual(expect.arrayContaining(['ProjectMember.findOne', 'ProjectInvite.updateOne']));
  });

  it.each([
    ['demoted', (w: World) => { rowOf(w, w.owner)!.role = 'member'; }, 403],
    ['removed', (w: World) => { rowOf(w, w.owner)!.status = 'removed'; }, 404],
    ['looking at a project that was archived', (w: World) => { w.target.status = 'archived'; }, 409],
  ] as const)('a revoker %s after the route check is refused inside the transaction', async (_label, change, status) => {
    const w = world();
    const row = addInvite(w.target, 'a@x.test');
    store.hooks.beforeTransaction = () => change(w);
    expect((await revoke(w, row._id)).status).toBe(status);
    expect(row.status).toBe('pending');
  });

  // The two orders the lock allows (that it allows no other is projectInvitations.realmongo.test.ts).
  it('resend then revoke: the one row is revoked and neither link works', async () => {
    const w = world();
    const alice = addUser('Alice');
    const first = await invitedToken(w, alice);
    const second = await invitedToken(w, alice);
    await revoke(w, store.invites[0]._id).expect(204);
    expect(store.invites.map((i) => i.status)).toEqual(['revoked']);
    for (const token of [first, second]) await expectUnchanged(() => accept(alice, token), 400, INVALID);
  });

  it('revoke then invite again: the revoked row stays revoked and the new invitation is a new row', async () => {
    const w = world();
    const alice = addUser('Alice');
    const first = await invitedToken(w, alice);
    const revoked = store.invites[0];
    await revoke(w, revoked._id).expect(204);
    const second = await invitedToken(w, alice);
    expect(store.invites.map((i) => i.status)).toEqual(['revoked', 'pending']);
    expect(revoked.tokenHash).toBe(hashInviteToken(first));
    await expectUnchanged(() => accept(alice, first), 400, INVALID);
    await accept(alice, second).expect(200);
  });

  it('on a standalone database: 503 and the invitation is untouched', async () => {
    const w = world();
    const row = addInvite(w.target, 'a@x.test');
    store.fault.standalone = true;
    await expectUnchanged(() => revoke(w, row._id), 503, { code: 'TRANSACTIONS_UNAVAILABLE', message: 'This change is not available on this server' });
  });

  it('an accepted invitation cannot be revoked', async () => {
    const w = world();
    const done = addInvite(w.target, 'a@x.test', { status: 'accepted' });
    await expectUnchanged(() => revoke(w, done._id), 409, { code: 'INVITATION_ALREADY_ACCEPTED', message: 'This invitation has already been accepted' });
  });
});

describe('accepting', () => {
  it('adds the invitee as a member and consumes the invitation in one transaction under the project lock', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    const updatedAt = w.target.updatedAt;
    store.transactions.length = 0;

    const res = await accept(alice, token);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ alreadyMember: false, project: expect.objectContaining({ id: w.target._id, role: 'member' }) });
    expect(res.body.project).not.toHaveProperty('membershipRevision');
    expect(rowOf(w, alice)).toMatchObject({ role: 'member', status: 'active' });
    expect(store.invites[0]).toMatchObject({ status: 'accepted', acceptedBy: alice._id });
    expect(w.target.updatedAt).toBe(updatedAt);
    expect(store.transactions).toHaveLength(1);
    expect(store.transactions[0].outcome).toBe('committed');
    expect(store.transactions[0].ops[0]).toBe('Project.lock');
    expect(store.transactions[0].ops).toEqual(expect.arrayContaining(['ProjectMember.create', 'ProjectInvite.updateOne']));
    expect(output.join('\n')).not.toContain(token);
  });

  it('repeating it, even after expiry, answers success and changes nothing about the membership', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    await accept(alice, token).expect(200);
    const joinedAt = rowOf(w, alice)!.joinedAt;
    store.invites[0].expiresAt = new Date(Date.now() - 1);
    const res = await accept(alice, token);
    expect([res.status, res.body.alreadyMember]).toEqual([200, true]);
    expect(rowOf(w, alice)!.joinedAt).toBe(joinedAt);
  });

  it('is bound to the invited address: another account holding the token is refused like an unknown token', async () => {
    const w = world();
    const alice = addUser('Alice');
    const bob = addUser('Bob');
    const token = await invitedToken(w, alice);
    await expectUnchanged(() => accept(bob, token), 400, INVALID);
    expect(store.invites[0].status).toBe('pending');
    await accept(alice, token).expect(200);
    await expectUnchanged(() => accept(bob, token), 400, INVALID);
  });

  it('the address compared is the stored account one, not a claim in the token', async () => {
    const w = world();
    const alice = addUser('Alice');
    const bob = addUser('Bob');
    const token = await invitedToken(w, alice);
    const forged = jwt.sign({ userId: bob._id, email: alice.email, name: 'Bob', tv: 0 }, SECRET, { algorithm: 'HS256' });
    const res = await request(app).post('/api/invitations/accept').set('Authorization', `Bearer ${forged}`).send({ token });
    expect([res.status, res.body]).toEqual([400, INVALID]);
    expect(rowOf(w, bob)).toBeUndefined();
  });

  it('compares addresses case-insensitively', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    alice.email = ` ${alice.email.toUpperCase()} `;
    await accept(alice, token).expect(200);
  });

  it.each([
    ['expired', { expiresAt: new Date(Date.now() - 1) }],
    ['expiring right now', { expiresAt: new Date(0) }],
    ['revoked', { status: 'revoked' }],
    ['used by someone else', { status: 'accepted', acceptedBy: nextId() }],
  ])('an invitation that is %s: the one invalid answer', async (_label, extra) => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    Object.assign(store.invites[0], extra);
    await expectUnchanged(() => accept(alice, token), 400, INVALID);
  });

  it.each([undefined, '', 'short', 'a'.repeat(43), 'a'.repeat(42) + '!', 'a'.repeat(5000), 5, null, ['a'.repeat(43)], { $ne: null }])(
    'a bad token %j: the same answer',
    async (token) => {
      await expectUnchanged(() => accept(addUser('U'), token), 400, INVALID);
    },
  );

  it('extra fields are refused with the same answer', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    await expectUnchanged(() => request(app).post('/api/invitations/accept').set(as(alice)).send({ token, role: 'owner' }), 400, INVALID);
  });

  it('a malformed JSON body carrying the token is not logged', async () => {
    const token = 'b'.repeat(43);
    const res = await request(app).post('/api/invitations/accept').set(as(addUser('U'))).set('Content-Type', 'application/json').send(`{"token":"${token}"`);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body) + output.join('\n')).not.toContain(token);
  });

  it('an active member is not changed and the invitation is not used: an owner opening a link stays owner', async () => {
    const w = world();
    const token = await invitedToken(w, w.owner);
    const res = await accept(w.owner, token);
    expect([res.status, res.body.alreadyMember, res.body.project.role]).toEqual([200, true, 'owner']);
    expect(rowOf(w, w.owner)!.role).toBe('owner');
    expect(store.invites[0].status).toBe('pending');
  });

  it.each([
    ['revoked', { status: 'revoked' }],
    ['expired', { expiresAt: new Date(0) }],
    ['used by someone else', { status: 'accepted', acceptedBy: nextId() }],
  ])('being a member already does not make a %s invitation answer success', async (_label, extra) => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    addMember(w.target, alice, 'member');
    Object.assign(store.invites[0], extra);
    await expectUnchanged(() => accept(alice, token), 400, INVALID);
  });

  it('archived: a distinct error to the rightful invitee only, nothing consumed', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    w.target.status = 'archived';
    await expectUnchanged(() => accept(addUser('Bob'), token), 400, INVALID);
    await expectUnchanged(() => accept(alice, token), 409, { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' });
    w.target.status = 'active';
    await accept(alice, token).expect(200);
  });

  it('25 members: the 25th joins, the 26th is told the project is full and keeps the invitation; ended rows do not count', async () => {
    const w = world();
    const rows = Array.from({ length: 23 }, (_, i) => addMember(w.target, addUser(`M${i}`), 'member'));
    addMember(w.target, addUser('Left'), 'member', 'left');
    addMember(w.target, addUser('Gone'), 'member', 'removed');
    const [alice, bob] = [addUser('Alice'), addUser('Bob')];
    const a = await invitedToken(w, alice);
    const b = await invitedToken(w, bob);
    await accept(alice, a).expect(200);
    await expectUnchanged(() => accept(addUser('Eve'), b), 400, INVALID);
    await expectUnchanged(() => accept(bob, b), 409, { code: 'MEMBER_LIMIT_REACHED', message: 'This project already has 25 members' });
    rows[0].status = 'left';
    await accept(bob, b).expect(200);
  });

  it('if consuming the invitation fails, no membership is left behind', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    store.fault.inviteConsume = true;
    const before = snapshot();
    expect((await accept(alice, token)).status).toBe(500);
    expect(snapshot()).toBe(before);
    expect(output.join('\n')).not.toContain(token);
    store.fault.inviteConsume = false;
    await accept(alice, token).expect(200);
  });

  it('if the membership write fails, the invitation is not consumed', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    store.fault.memberCreate = true;
    expect((await accept(alice, token)).status).toBe(500);
    expect(store.invites[0].status).toBe('pending');
  });

  it('a transaction the driver runs again ends the same way', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    store.transactions.length = 0;
    store.fault.transientOnce = true;
    const res = await accept(alice, token);
    expect([res.status, res.body.alreadyMember]).toEqual([200, false]);
    expect(store.transactions.map((t) => t.outcome)).toEqual(['aborted', 'committed']);
    expect(store.members.filter((m) => m.userId === alice._id)).toHaveLength(1);
  });

  it.each([
    ['revoked', () => { store.invites[0].status = 'revoked'; }],
    ['rotated by a resend', () => { store.invites[0].tokenHash = 'newer'; }],
  ])('an invitation %s after the first lookup is refused: the transaction decides on its own read', async (_label, change) => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    store.hooks.beforeTransaction = change;
    const res = await accept(alice, token);
    expect([res.status, res.body]).toEqual([400, INVALID]);
    expect(rowOf(w, alice)).toBeUndefined();
  });

  it('on a standalone database: 503, nothing written, and the log says why without the token', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    store.fault.standalone = true;
    await expectUnchanged(() => accept(alice, token), 503, { code: 'TRANSACTIONS_UNAVAILABLE', message: 'This change is not available on this server' });
    expect(output.join('\n')).toContain('replica set');
    expect(output.join('\n')).not.toContain(token);
  });
});

describe('an old invitation never brings back someone who left or was removed', () => {
  /** A member who also holds an unused invitation. */
  const memberWithSpare = async () => {
    const w = world();
    const alice = addUser('Alice');
    const spare = await invitedToken(w, alice);
    const row = addMember(w.target, alice, 'member');
    return { w, alice, spare, row };
  };

  it.each(['removed', 'left'] as const)('%s: the pending invitation is revoked in the same transaction', async (how) => {
    const { w, alice, spare, row } = await memberWithSpare();
    const elsewhere = addInvite(world().target, alice.email);
    const someoneElse = addInvite(w.target, 'other@x.test');
    store.transactions.length = 0;
    await (how === 'removed' ? remove(w, alice) : leave(w, alice)).expect(204);
    expect(row).toMatchObject({ status: how, endedAt: expect.any(Date) });
    expect(store.invites[0].status).toBe('revoked');
    expect([elsewhere.status, someoneElse.status]).toEqual(['pending', 'pending']);
    expect(store.transactions).toHaveLength(1);
    expect(store.transactions[0].ops).toEqual(expect.arrayContaining(['ProjectMember.updateOne', 'ProjectInvite.updateMany']));
    await expectUnchanged(() => accept(alice, spare), 400, INVALID);
  });

  it('even a pending invitation that escaped revocation is refused if issued at or before the exit', async () => {
    const { w, alice, spare, row } = await memberWithSpare();
    await remove(w, alice).expect(204);
    store.invites[0].status = 'pending';
    for (const issuedAt of [new Date(row.endedAt.getTime() - 1), new Date(row.endedAt.getTime())]) {
      store.invites[0].issuedAt = issuedAt;
      await expectUnchanged(() => accept(alice, spare), 400, INVALID);
    }
  });

  it('a departed row without an end time is refused', async () => {
    const w = world();
    const alice = addUser('Alice');
    addMember(w.target, alice, 'member', 'removed');
    const token = await invitedToken(w, alice);
    await expectUnchanged(() => accept(alice, token), 400, INVALID);
  });

  it('the used invitation of a removed member does not work again', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    await accept(alice, token).expect(200);
    await remove(w, alice).expect(204);
    await expectUnchanged(() => accept(alice, token), 400, INVALID);
  });

  it('an invitation sent afterwards reactivates the same row, as a member, even for a former owner', async () => {
    const w = world();
    const alice = addUser('Alice');
    const row = addMember(w.target, alice, 'member');
    await transfer(w, alice._id).expect(204);
    await transfer(w, w.owner._id, alice).expect(204);
    await remove(w, alice).expect(204);
    row.role = 'owner';
    row.endedAt = new Date(Date.now() - 1000);
    const token = await invitedToken(w, alice);
    await accept(alice, token).expect(200);
    expect(rowOf(w, alice)).toBe(row);
    expect(row).toMatchObject({ role: 'member', status: 'active' });
    expect('endedAt' in row).toBe(false);
    expect(owners(w)).toEqual([w.owner._id]);
  });
});

describe('leaving and removing', () => {
  const NOT_FOUND = { message: 'Project not found' };
  const OWNER_CANNOT_LEAVE = { code: 'OWNER_CANNOT_LEAVE', message: 'Transfer ownership to another member before leaving' };

  it('a member leaves, also from an archived project, and loses access at once', async () => {
    const w = world();
    const alice = addUser('Alice');
    addMember(w.target, alice, 'member');
    w.target.status = 'archived';
    await leave(w, alice).expect(204);
    await expectUnchanged(() => leave(w, alice), 404, NOT_FOUND);
    expect((await request(app).get(w.base).set(as(alice))).status).toBe(404);
  });

  it('the owner cannot leave', async () => {
    const w = world();
    await expectUnchanged(() => leave(w, w.owner), 409, OWNER_CANNOT_LEAVE);
  });

  it('a member made owner just before leaving still cannot leave', async () => {
    const w = world();
    const alice = addUser('Alice');
    const row = addMember(w.target, alice, 'member');
    store.hooks.beforeTransaction = () => {
      rowOf(w, w.owner)!.role = 'member';
      row.role = 'owner';
    };
    const res = await leave(w, alice);
    expect([res.status, res.body]).toEqual([409, OWNER_CANNOT_LEAVE]);
    expect(row.status).toBe('active');
  });

  it('removing twice succeeds and keeps the first end time', async () => {
    const w = world();
    const alice = addUser('Alice');
    const row = addMember(w.target, alice, 'member');
    await remove(w, alice).expect(204);
    const ended = row.endedAt;
    await remove(w, alice).expect(204);
    expect(row.endedAt).toBe(ended);
  });

  it.each(['removed', 'left'] as const)(
    'removing someone already %s revokes the invitation sent since, and leaves their row as it was',
    async (how) => {
      const w = world();
      const alice = addUser('Alice');
      const row = addMember(w.target, alice, 'member');
      await (how === 'removed' ? remove(w, alice) : leave(w, alice)).expect(204);
      row.endedAt = new Date(Date.now() - 1000);
      const token = await invitedToken(w, alice);
      const elsewhere = addInvite(world().target, alice.email);
      const someoneElse = addInvite(w.target, 'other@x.test');
      const before = { ...row };
      store.transactions.length = 0;

      await remove(w, alice).expect(204);
      expect(row).toEqual(before);
      expect(store.invites[0]).toMatchObject({ status: 'revoked', revokedAt: expect.any(Date) });
      expect([elsewhere.status, someoneElse.status]).toEqual(['pending', 'pending']);
      expect(store.transactions.map((t) => t.outcome)).toEqual(['committed']);
      await expectUnchanged(() => accept(alice, token), 400, INVALID);
    },
  );

  it('a repeated removal is refused to a caller who stopped being owner after the route check', async () => {
    const w = world();
    const alice = addUser('Alice');
    addMember(w.target, alice, 'member', 'removed');
    const spare = addInvite(w.target, alice.email);
    store.hooks.beforeTransaction = () => { rowOf(w, w.owner)!.role = 'member'; };
    expect((await remove(w, alice)).status).toBe(403);
    expect(spare.status).toBe('pending');
  });

  it('an owner cannot remove themself; strangers, members of other projects and bad ids are 404 and revoke nothing', async () => {
    const w = world();
    await expectUnchanged(() => remove(w, w.owner), 409, { code: 'CANNOT_REMOVE_SELF', message: 'You cannot remove yourself' });
    const stranger = addUser('Stranger');
    const elsewhere = addUser('Elsewhere');
    const theirs = addProject(addUser('Other'));
    addMember(theirs, elsewhere, 'member');
    // Invitations to people who never belonged here are revoked by id, not through removal.
    addInvite(w.target, stranger.email);
    addInvite(w.target, elsewhere.email);
    for (const target of [stranger, elsewhere, { _id: 'nonsense' }]) {
      await expectUnchanged(() => remove(w, target), 404, { message: 'Member not found' });
    }
  });

  // The transaction checks permission again; this shows the route's own check is there too.
  it.each(['active', 'archived'] as const)('a member is refused remove and transfer on a %s project before any transaction starts', async (status) => {
    const w = world();
    const [alice, bob] = [addUser('Alice'), addUser('Bob')];
    addMember(w.target, alice, 'member');
    addMember(w.target, bob, 'member');
    w.target.status = status;
    expect((await remove(w, bob, alice)).status).toBe(403);
    expect((await transfer(w, bob._id, alice)).status).toBe(403);
    expect(store.transactions).toEqual([]);
  });

  it.each([
    ['demoted', 'member', 'active', 403],
    ['removed', 'owner', 'removed', 404],
  ] as const)('a caller %s after the route check is refused inside the transaction', async (_label, role, status, expected) => {
    const w = world();
    const alice = addUser('Alice');
    const row = addMember(w.target, alice, 'member');
    store.hooks.beforeTransaction = () => Object.assign(rowOf(w, w.owner)!, { role, status });
    expect((await remove(w, alice)).status).toBe(expected);
    expect(row.status).toBe('active');
  });

  it('a project archived after the route check: 409, nothing removed', async () => {
    const w = world();
    const alice = addUser('Alice');
    const row = addMember(w.target, alice, 'member');
    store.hooks.beforeTransaction = () => { w.target.status = 'archived'; };
    expect((await remove(w, alice)).body.code).toBe('PROJECT_ARCHIVED');
    expect(row.status).toBe('active');
  });
});

describe('ownership transfer', () => {
  const pair = () => {
    const w = world();
    const alice = addUser('Alice');
    addMember(w.target, alice, 'member');
    return { w, alice };
  };

  it('swaps both roles in one transaction; the new roles apply to the next request', async () => {
    const { w, alice } = pair();
    await transfer(w, alice._id).expect(204);
    expect(owners(w)).toEqual([alice._id]);
    expect(rowOf(w, w.owner)).toMatchObject({ role: 'member', status: 'active' });
    expect(store.transactions).toHaveLength(1);
    expect(store.transactions[0].ops.filter((o) => o === 'ProjectMember.updateOne')).toHaveLength(2);
    expect((await transfer(w, alice._id)).status).toBe(403);
    await leave(w, w.owner).expect(204);
  });

  it('to someone who is not an active member: 404 and the caller is still the owner', async () => {
    const w = world();
    const removed = addUser('Removed');
    addMember(w.target, removed, 'member', 'removed');
    for (const target of [removed, addUser('Stranger')]) {
      await expectUnchanged(() => transfer(w, target._id), 404, { message: 'Member not found' });
    }
    expect(owners(w)).toEqual([w.owner._id]);
  });

  it('to yourself: 409', async () => {
    const w = world();
    await expectUnchanged(() => transfer(w, w.owner._id.toUpperCase()), 409, { code: 'ALREADY_OWNER', message: 'You already own this project' });
  });

  it.each([undefined, {}, { userId: 5 }, { userId: 'abc' }, { userId: 'a'.repeat(24), role: 'owner' }])('400 for %j', async (body) => {
    const w = world();
    expect((await request(app).post(`${w.base}/transfer-ownership`).set(as(w.owner)).send(body as object)).status).toBe(400);
    expect(store.transactions).toEqual([]);
  });

  it('a caller who stopped being owner after the route check changes nothing', async () => {
    const { w, alice } = pair();
    const bob = addUser('Bob');
    const bobRow = addMember(w.target, bob, 'member');
    store.hooks.beforeTransaction = () => {
      rowOf(w, w.owner)!.role = 'member';
      bobRow.role = 'owner';
    };
    expect((await transfer(w, alice._id)).status).toBe(403);
    expect(owners(w)).toEqual([bob._id]);
  });

  it('does not check the 10 owned project limit', async () => {
    const { w, alice } = pair();
    for (let i = 0; i < 10; i += 1) addProject(alice);
    await transfer(w, alice._id).expect(204);
  });

  it('invitations sent by the former owner stay usable', async () => {
    const { w, alice } = pair();
    const carol = addUser('Carol');
    const token = await invitedToken(w, carol);
    await transfer(w, alice._id).expect(204);
    await leave(w, w.owner).expect(204);
    await accept(carol, token).expect(200);
  });
});

// The client's P4b invitation page is verified against THIS file's answers: tests/contracts/invitationAccept.json is the
// canonical contract. Here the real app must produce it exactly; halotasks-client/src/invitations/invitationContract.test.ts
// feeds the same file through the real client code. Neither side can drift without one of the two failing.
describe('the accept contract the client relies on', () => {
  const canonical = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'invitationAccept.json'), 'utf8'));
  const contract = canonical.responses;
  const answers = (res: request.Response) => [res.status, res.body];
  const sentBy = canonical.request;

  it('the request is the canonical one: its method, its path, and a body of exactly the canonical keys', async () => {
    expect(sentBy.method).toBe('POST');
    expect(sentBy.path).toBe('/api/invitations/accept');
    expect(Object.keys(sentBy.body)).toEqual(['token']);
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // the shape the file documents
    // Sent exactly as the contract describes, built from the file rather than from the test's own helper.
    const body = Object.fromEntries(Object.keys(sentBy.body).map((key) => [key, token]));
    const res = await (request(app) as any)[sentBy.method.toLowerCase()](sentBy.path).set(as(alice)).send(body);
    expect(res.status).toBe(contract.joined.status);
  });

  it('valid invited account: 200 with the project view and alreadyMember', async () => {
    const w = world();
    const alice = addUser('Alice');
    const res = await accept(alice, await invitedToken(w, alice));
    expect(res.status).toBe(contract.joined.status);
    expect(Object.keys(res.body).sort()).toEqual(['alreadyMember', 'project']);
    expect(res.body.alreadyMember).toBe(contract.joined.alreadyMember);
    expect(Object.keys(res.body.project).sort()).toEqual(contract.joined.projectKeys);
    expect(res.body.project.role).toBe(contract.joined.role);
  });

  it('a second accept by a member: 200 with alreadyMember true', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    await accept(alice, token).expect(200);
    const res = await accept(alice, token);
    expect([res.status, res.body.alreadyMember]).toEqual([contract.alreadyMember.status, contract.alreadyMember.alreadyMember]);
  });

  it('wrong account, garbage token and expired token: the same 400 INVITATION_INVALID', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    expect(answers(await accept(addUser('Bob'), token))).toEqual([contract.wrongAccount.status, contract.wrongAccount.body]);
    expect(answers(await accept(alice, 'nope'))).toEqual([contract.invalidToken.status, contract.invalidToken.body]);
    store.invites[0].expiresAt = new Date(Date.now() - 1);
    expect(answers(await accept(alice, token))).toEqual([contract.expired.status, contract.expired.body]);
  });

  it('archived and full are two distinct 409s', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    w.target.status = 'archived';
    expect(answers(await accept(alice, token))).toEqual([contract.archived.status, contract.archived.body]);
    w.target.status = 'active';

    const f = world();
    for (let i = 0; i < 24; i += 1) addMember(f.target, addUser(`M${i}`), 'member');
    const bob = addUser('Bob');
    const t = await invitedToken(f, bob);
    addMember(f.target, addUser('Last'), 'member');
    expect(answers(await accept(bob, t))).toEqual([contract.full.status, contract.full.body]);
  });

  it('standalone database 503 and the per-user rate limit 429', async () => {
    const w = world();
    const alice = addUser('Alice');
    const token = await invitedToken(w, alice);
    store.fault.standalone = true;
    expect(answers(await accept(alice, token))).toEqual([contract.unavailable.status, contract.unavailable.body]);
    store.fault.standalone = false;
    const user = addUser('U');
    for (let i = 0; i < 20; i += 1) await accept(user, 'nope').expect(400);
    expect((await accept(user, 'nope')).status).toBe(contract.rateLimited.status);
  });
});

// P4c Patch B: the client's leave, remove, transfer and member-list reads are verified against THIS file's answers:
// tests/contracts/projectMembership.json is the canonical contract. Here the real app must produce it exactly;
// halotasks-client/src/projects/projectMembership.contract.test.ts proves the real client reads exactly it.
describe('the membership contract the client relies on', () => {
  const canonical = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectMembership.json'), 'utf8'));
  const contract = canonical.responses;
  const fill = (url: string, w: World, user?: Row) => url.replace('{projectId}', w.target._id).replace('{userId}', user ? user._id : '');
  const answers = (res: request.Response) => [res.status, res.body];
  const pair = () => {
    const w = world();
    const alice = addUser('Alice');
    addMember(w.target, alice, 'member');
    return { w, alice };
  };

  it('the requests are the canonical ones: method, path and body keys', async () => {
    const { w, alice } = pair();
    expect(Object.keys(canonical.operations)).toEqual(['leave', 'removeMember', 'transfer']);
    const send = async (op: string, url: string, by: Row, body?: object) => {
      const spec = canonical.operations[op];
      expect(Object.keys(body ?? {})).toEqual(spec.bodyKeys);
      const req = (request(app) as any)[spec.method.toLowerCase()](url).set(as(by));
      return body ? req.send(body) : req;
    };
    // The transfer first (the owner), then the member who is now the owner removes the old owner, then someone leaves.
    expect((await send('transfer', fill(canonical.urls.transfer, w), w.owner, { userId: alice._id })).status).toBe(contract.done.status);
    expect((await send('removeMember', fill(canonical.urls.removeMember, w, w.owner), alice)).status).toBe(contract.done.status);
    const bob = addUser('Bob');
    addMember(w.target, bob, 'member');
    expect((await send('leave', fill(canonical.urls.leave, w), bob)).status).toBe(contract.done.status);
  });

  it('the member list: 200 {members} and rows of exactly the canonical keys', async () => {
    const { w } = pair();
    const res = await request(app).get(fill(canonical.urls.members, w)).set(as(w.owner));
    expect(res.status).toBe(contract.members.status);
    expect(Object.keys(res.body).sort()).toEqual(contract.members.bodyKeys);
    expect(res.body.members).toHaveLength(2);
    for (const row of res.body.members) expect(Object.keys(row).sort()).toEqual(canonical.member.keys);
  });

  it('every success is 204 with an empty body', async () => {
    const { w, alice } = pair();
    const bob = addUser('Bob');
    addMember(w.target, bob, 'member');
    const carol = addUser('Carol');
    addMember(w.target, carol, 'member');
    for (const res of [await leave(w, bob), await remove(w, carol), await transfer(w, alice._id)]) {
      expect([res.status, res.text]).toEqual([contract.done.status, '']);
    }
  });

  it('a non-member, a removed member and a malformed id: the same 404 for every operation', async () => {
    const { w, alice } = pair();
    const stranger = addUser('Stranger');
    await remove(w, alice).expect(204);
    for (const res of [
      await leave(w, stranger), await leave(w, alice), await remove(w, alice, stranger), await transfer(w, alice._id, stranger),
      await request(app).post('/api/projects/not-an-id/leave').set(as(stranger)),
    ]) {
      expect(answers(res)).toEqual([contract.notFound.status, contract.notFound.body]);
    }
  });

  it('a member is refused what only an owner may do: 403, and nothing changes', async () => {
    const { w, alice } = pair();
    const bob = addUser('Bob');
    addMember(w.target, bob, 'member');
    await expectUnchanged(() => remove(w, bob, alice), contract.forbidden.status, contract.forbidden.body);
    await expectUnchanged(() => transfer(w, bob._id, alice), contract.forbidden.status, contract.forbidden.body);
  });

  it('an archived project refuses remove and transfer (409) and still lets a member leave', async () => {
    const { w, alice } = pair();
    w.target.status = 'archived';
    await expectUnchanged(() => remove(w, alice), contract.archived.status, contract.archived.body);
    await expectUnchanged(() => transfer(w, alice._id), contract.archived.status, contract.archived.body);
    await leave(w, alice).expect(contract.done.status);
  });

  it('the impossible requests: the owner cannot leave, remove themselves or transfer to themselves', async () => {
    const { w } = pair();
    await expectUnchanged(() => leave(w, w.owner), contract.ownerCannotLeave.status, contract.ownerCannotLeave.body);
    await expectUnchanged(() => remove(w, w.owner), contract.cannotRemoveSelf.status, contract.cannotRemoveSelf.body);
    await expectUnchanged(() => transfer(w, w.owner._id), contract.alreadyOwner.status, contract.alreadyOwner.body);
  });

  it('Member not found: someone who was never a member, and an id that is not an id', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    await expectUnchanged(() => remove(w, stranger), contract.memberNotFound.status, contract.memberNotFound.body);
    await expectUnchanged(() => request(app).delete(`${w.base}/members/not-an-id`).set(as(w.owner)), contract.memberNotFound.status, contract.memberNotFound.body);
    await expectUnchanged(() => transfer(w, stranger._id), contract.memberNotFound.status, contract.memberNotFound.body);
  });

  it('removing someone who already left is still 204 (the server repeats it harmlessly)', async () => {
    const { w, alice } = pair();
    await leave(w, alice).expect(204);
    expect((await remove(w, alice)).status).toBe(contract.done.status);
  });

  it('transfer bodies: each validation message is the canonical one', async () => {
    const w = world();
    const bodies: Array<[string, (r: request.Test) => request.Test]> = [ // in the order of the contract's messages

      ['an array', (r) => r.set('Content-Type', 'application/json').send('[]')],
      ['an extra key', (r) => r.send({ userId: 'a'.repeat(24), role: 'owner' })],
      ['a number', (r) => r.send({ userId: 5 })],
      ['not an id', (r) => r.send({ userId: 'abc' })],
    ];
    const seen: unknown[] = [];
    for (const [, shape] of bodies) {
      const res = await shape(request(app).post(`${w.base}/transfer-ownership`).set(as(w.owner)));
      expect(res.status).toBe(contract.transferValidation.status);
      seen.push(res.body);
    }
    expect(seen).toEqual(contract.transferValidation.bodies);
  });

  it('a database that cannot run transactions: 503, nothing written, for every operation', async () => {
    const { w, alice } = pair();
    store.fault.standalone = true;
    await expectUnchanged(() => leave(w, alice), contract.unavailable.status, contract.unavailable.body);
    await expectUnchanged(() => remove(w, alice), contract.unavailable.status, contract.unavailable.body);
    await expectUnchanged(() => transfer(w, alice._id), contract.unavailable.status, contract.unavailable.body);
  });
});

// P4c Patch C: the client's invite, resend, list and revoke are verified against THIS file's answers:
// tests/contracts/projectInvitations.json is the canonical contract. Here the real app must produce it exactly;
// halotasks-client/src/projects/projectInvitations.contract.test.ts proves the real client reads exactly it.
describe('the owner-side invitation contract the client relies on', () => {
  const canonical = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectInvitations.json'), 'utf8'));
  const contract = canonical.responses;
  const fill = (url: string, w: World, inviteId = '') => url.replace('{projectId}', w.target._id).replace('{inviteId}', inviteId);
  const answers = (res: request.Response) => [res.status, res.body];
  const list = (w: World, by: Row = w.owner) => request(app).get(fill(canonical.urls.list, w)).set(as(by));
  const revoke = (w: World, id: string, by: Row = w.owner) => request(app).delete(fill(canonical.urls.revoke, w, id)).set(as(by));

  it('the requests are the canonical ones: method, path and body keys', async () => {
    const w = world();
    expect(Object.keys(canonical.operations)).toEqual(['invite', 'list', 'revoke']);
    const send = (op: string, url: string, body?: object) => {
      const spec = canonical.operations[op];
      expect(Object.keys(body ?? {})).toEqual(spec.bodyKeys);
      const req = (request(app) as any)[spec.method.toLowerCase()](url).set(as(w.owner));
      return body ? req.send(body) : req;
    };
    const sent = await send('invite', fill(canonical.urls.invite, w), { email: 'a@x.test' });
    expect(sent.status).toBe(contract.invited.status);
    expect((await send('invite', fill(canonical.urls.invite, w), { email: 'a@x.test' })).status).toBe(contract.invited.status); // a resend is the same request
    expect((await send('list', fill(canonical.urls.list, w))).status).toBe(contract.list.status);
    expect((await send('revoke', fill(canonical.urls.revoke, w, sent.body.invitation.id))).status).toBe(contract.done.status);
  });

  it('an invitation: 201 {invitation, delivery}, exactly the canonical keys, the address as the server normalized it', async () => {
    const w = world();
    const res = await invite(w, '  Alice@X.Test ');
    expect(res.status).toBe(contract.invited.status);
    expect(Object.keys(res.body).sort()).toEqual(contract.invited.bodyKeys);
    expect(Object.keys(res.body.invitation).sort()).toEqual(canonical.invitation.keys);
    expect(res.body.invitation).toMatchObject({ email: 'alice@x.test', status: 'pending', expired: false });
    expect(res.body.delivery).toBe('sent');
  });

  it.each([
    [{ status: 'sent', provider: 'smtp' }, 'sent'],
    [{ status: 'failed', codes: ['smtp:EAUTH'] }, 'failed'],
    [{ status: 'unknown', codes: ['smtp:ETIMEDOUT'] }, 'unknown'],
  ] as const)('a send result of %j is reported as %s, and the canonical file lists exactly these three', async (result, delivery) => {
    const w = world();
    mail.result = result as unknown as SendResult;
    expect((await invite(w, 'a@x.test')).body.delivery).toBe(delivery);
    expect([...contract.invited.deliveries].sort()).toEqual(['failed', 'sent', 'unknown']);
  });

  it('a resend is the same request: one pending row for the address, a new sentAt, the same id, and the list says so', async () => {
    const w = world();
    const first = await invite(w, 'a@x.test');
    const before = store.invites[0].issuedAt.getTime();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await invite(w, 'A@x.test');
    expect(second.status).toBe(contract.invited.status);
    expect(second.body.invitation.id).toBe(first.body.invitation.id);
    expect(second.body.invitation.sentAt).not.toBe(first.body.invitation.sentAt);
    expect(store.invites).toHaveLength(1);
    expect(store.invites[0].issuedAt.getTime()).toBeGreaterThan(before);
    const res = await list(w);
    expect(res.body.invitations.map((i: Row) => [i.id, i.sentAt])).toEqual([[second.body.invitation.id, second.body.invitation.sentAt]]);
  });

  it('the list: 200 {invitations}, rows of exactly the canonical keys, pending only, expired ones marked', async () => {
    const w = world();
    addInvite(w.target, 'old@x.test', { issuedAt: new Date(Date.now() - 8 * DAY), expiresAt: new Date(Date.now() - DAY) });
    addInvite(w.target, 'new@x.test');
    addInvite(w.target, 'done@x.test', { status: 'accepted' });
    addInvite(w.target, 'no@x.test', { status: 'revoked' });
    const res = await list(w);
    expect(res.status).toBe(contract.list.status);
    expect(Object.keys(res.body)).toEqual(contract.list.bodyKeys);
    expect(res.body.invitations.map((i: Row) => [i.email, i.status, i.expired])).toEqual([['new@x.test', 'pending', false], ['old@x.test', 'pending', true]]);
    for (const row of res.body.invitations) expect(Object.keys(row).sort()).toEqual(canonical.invitation.keys);
  });

  it('revoke is 204 with an empty body, repeating it is also 204, and the row leaves the pending list', async () => {
    const w = world();
    const id = (await invite(w, 'a@x.test')).body.invitation.id;
    for (const res of [await revoke(w, id), await revoke(w, id)]) expect([res.status, res.text]).toEqual([contract.done.status, '']);
    expect((await list(w)).body.invitations).toEqual([]);
  });

  it('a non-member, a removed member and a malformed project id: the same 404 for every operation', async () => {
    const w = world();
    const stranger = addUser('Stranger');
    const id = (await invite(w, 'a@x.test')).body.invitation.id;
    for (const res of [
      await invite(w, 'b@x.test', stranger), await list(w, stranger), await revoke(w, id, stranger),
      await request(app).post('/api/projects/not-an-id/invitations').set(as(stranger)).send({ email: 'b@x.test' }),
    ]) {
      expect(answers(res)).toEqual([contract.notFound.status, contract.notFound.body]);
    }
  });

  it('a member is refused every owner-side operation: 403, and nothing changes', async () => {
    const w = world();
    const alice = addUser('Alice');
    addMember(w.target, alice, 'member');
    const id = (await invite(w, 'a@x.test')).body.invitation.id;
    await expectUnchanged(() => invite(w, 'b@x.test', alice), contract.forbidden.status, contract.forbidden.body);
    await expectUnchanged(() => list(w, alice), contract.forbidden.status, contract.forbidden.body);
    await expectUnchanged(() => revoke(w, id, alice), contract.forbidden.status, contract.forbidden.body);
  });

  it('an archived project refuses invite, list and revoke (409) and changes nothing', async () => {
    const w = world();
    const id = (await invite(w, 'a@x.test')).body.invitation.id;
    w.target.status = 'archived';
    await expectUnchanged(() => invite(w, 'b@x.test'), contract.archived.status, contract.archived.body);
    await expectUnchanged(() => list(w), contract.archived.status, contract.archived.body);
    await expectUnchanged(() => revoke(w, id), contract.archived.status, contract.archived.body);
  });

  it('Invitation not found: another project\'s invitation and an id that is not an id', async () => {
    const w = world();
    const other = addProject(w.owner);
    const theirs = addInvite(other, 'a@x.test');
    await expectUnchanged(() => revoke(w, theirs._id), contract.invitationNotFound.status, contract.invitationNotFound.body);
    await expectUnchanged(() => revoke(w, 'not-an-id'), contract.invitationNotFound.status, contract.invitationNotFound.body);
  });

  it('revoking an invitation that was accepted: 409, and it stays accepted', async () => {
    const w = world();
    const row = addInvite(w.target, 'a@x.test', { status: 'accepted' });
    await expectUnchanged(() => revoke(w, row._id), contract.alreadyAccepted.status, contract.alreadyAccepted.body);
    expect(row.status).toBe('accepted');
  });

  it('the 100 pending limit: 409, nothing created and nothing mailed', async () => {
    const w = world();
    for (let i = 0; i < 100; i += 1) addInvite(w.target, `p${i}@x.test`);
    await expectUnchanged(() => invite(w, 'b@x.test'), contract.inviteLimit.status, contract.inviteLimit.body);
    expect(mail.sent).toHaveLength(0);
  });

  it('a server that cannot deliver mail: 503, checked BEFORE anything is created', async () => {
    const w = world();
    mail.configured = false;
    await expectUnchanged(() => invite(w, 'a@x.test'), contract.invitationsUnavailable.status, contract.invitationsUnavailable.body);
    expect(mail.sent).toHaveLength(0);
  });

  it('a database that cannot run transactions: 503, nothing written, for invite and revoke', async () => {
    const w = world();
    const id = addInvite(w.target, 'a@x.test')._id;
    store.fault.standalone = true;
    await expectUnchanged(() => invite(w, 'b@x.test'), contract.unavailable.status, contract.unavailable.body);
    await expectUnchanged(() => revoke(w, id), contract.unavailable.status, contract.unavailable.body);
    expect(mail.sent).toHaveLength(0);
  });

  it('invite bodies: each validation message is the canonical one, in the canonical order', async () => {
    const w = world();
    const bodies: Array<(r: request.Test) => request.Test> = [
      (r) => r.set('Content-Type', 'application/json').send('[]'),
      (r) => r.send({ email: 'a@x.test', role: 'owner' }),
      (r) => r.send({ email: 5 }),
      (r) => r.send({ email: 'not-an-email' }),
    ];
    const seen: unknown[] = [];
    for (const shape of bodies) {
      const res = await shape(request(app).post(fill(canonical.urls.invite, w)).set(as(w.owner)));
      expect(res.status).toBe(contract.inviteValidation.status);
      seen.push(res.body);
    }
    expect(seen).toEqual(contract.inviteValidation.bodies);
    expect(store.invites).toHaveLength(0);
  });

  it('the rate limit: 429 with exactly the canonical body, nothing created, and a refused request (400) still spends budget', async () => {
    const w = world();
    for (let i = 0; i < 20; i += 1) await request(app).post(fill(canonical.urls.invite, w)).set(as(w.owner)).send({ email: `not-an-email-${i}` }).expect(400);
    const before = snapshot();
    const res = await invite(w, 'a@x.test');
    expect(answers(res)).toEqual([contract.rateLimited.status, contract.rateLimited.body]);
    expect(snapshot()).toBe(before);
    expect(mail.sent).toHaveLength(0);
  });

  it('the invitation addresses are not written to the console by any of this', async () => {
    const w = world();
    const id = (await invite(w, 'secret-person@x.test')).body.invitation.id;
    await list(w);
    await revoke(w, id);
    expect(output.join('\n')).not.toContain('secret-person');
  });
});
