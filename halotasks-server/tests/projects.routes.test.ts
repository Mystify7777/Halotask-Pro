import { readFileSync } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import type { Express, RequestHandler } from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addInvite, addMember, addProject, addUser, nextId, ProjectDouble, ProjectInviteDouble, ProjectMemberDouble, resetStore,
  startSessionDouble, store, UserDouble, type Row,
} from './helpers/projectDoubles';
import { addAssignment, addTask, assignmentStore, ProjectActivityDouble, ProjectTaskDouble, resetTaskStore, TaskAssignmentDouble, taskStore } from './helpers/projectTaskDoubles';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// Issue #70: /api/projects against the REAL app (flag on, requireAuth, limiter, middleware, controller, service) with
// strict in-memory models. Database behaviour is NOT covered here: see tests/projects.realmongo.test.ts.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;

let app: Express;
let projectRouter: { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: unknown[] }; handle: unknown }> };
let requireAuth: RequestHandler;
let resetAllRateLimiters: () => void;
let createAuthToken: (userId: string, email: string, name: string, tokenVersion: number) => string;
let MAX_OWNED: number;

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
  (await import('../src/services/emailService.js')).setEmailService({ isConfigured: () => true, send: async () => ({ status: 'sent', provider: 'smtp' }) });
  process.env.APP_BASE_URL = 'http://localhost:5173';
  projectRouter = (await import('../src/routes/project.routes.js')).projectRouter as unknown as typeof projectRouter;
  requireAuth = (await import('../src/middleware/auth.middleware.js')).requireAuth as unknown as RequestHandler;
  resetAllRateLimiters = (await import('../src/middleware/rateLimit.js')).resetAllRateLimiters;
  createAuthToken = (await import('../src/controllers/auth.controller.js')).createAuthToken as typeof createAuthToken;
  MAX_OWNED = (await import('../src/config/projectLimits.js')).MAX_OWNED_ACTIVE_PROJECTS;
});

afterAll(() => {
  vi.resetModules();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

beforeEach(() => {
  resetStore();
  resetTaskStore();
  resetAllRateLimiters();
});
// Not restoreAllMocks: the startSession double must stay for the whole file.
const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => spies.splice(0).forEach((spy) => spy.mockRestore()));
const muteErrors = () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  spies.push(spy);
  return spy;
};

const sign = (user: Row, extra: Row = {}) =>
  jwt.sign({ userId: user._id, email: user.email, name: user.name, tv: user.tokenVersion, ...extra }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
const as = (user: Row) => ({ Authorization: `Bearer ${sign(user)}` });

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';
const call = (method: Method, url: string, user?: Row, body?: object) => {
  let test = request(app)[method](url);
  if (user) test = test.set(as(user));
  return body === undefined ? test : test.send(body);
};

const NOT_FOUND = { message: 'Project not found' };
// 'Project.lock' is not listed: a refused transaction takes the lock and rolls it back, which the snapshot shows.
const WRITE_CALLS = [
  'Project.create', 'Project.findOneAndUpdate', 'ProjectMember.create', 'ProjectMember.updateOne', 'ProjectInvite.create',
  'ProjectInvite.findOneAndUpdate', 'ProjectInvite.updateOne', 'ProjectInvite.updateMany',
];
const TASK_WRITE_CALLS = ['ProjectTask.create', 'ProjectTask.findOneAndUpdate', 'TaskAssignment.create', 'TaskAssignment.findOneAndUpdate'];
const writes = () => [...store.calls.filter((entry) => WRITE_CALLS.includes(entry)), ...taskStore.calls.filter((entry) => TASK_WRITE_CALLS.includes(entry))];
const snapshot = () => JSON.stringify([store.projects, store.members, store.invites, taskStore.tasks, assignmentStore.assignments]);

// ── The isolation matrix ────────────────────────────────────────────────────────────────────────
// Every route on the router must be listed in exactly one of the two tables (checked by introspection below).

/** Routes about the caller, not about one project: authentication is their whole access rule. */
const COLLECTION_ROUTES: Array<{ method: Method; path: string; body?: object }> = [
  { method: 'get', path: '/' },
  { method: 'post', path: '/', body: { name: 'New' } },
];

type Expected = { active: number; archived: number };
/** Ids a route can point at: another member of the same project, and a pending invitation of it. */
type Targets = { otherId: string; inviteId: string; taskId: string };
const PROJECT_ROUTES: Array<{
  method: Method;
  path: string;
  body?: object | ((targets: Targets) => object);
  /** The `code` of a 409, when it is not PROJECT_ARCHIVED. */
  conflict?: string;
  owner: Expected;
  member: Expected;
}> = [
  { method: 'get', path: '/:projectId', owner: { active: 200, archived: 200 }, member: { active: 200, archived: 200 } },
  { method: 'patch', path: '/:projectId', body: { name: 'Renamed' }, owner: { active: 200, archived: 409 }, member: { active: 403, archived: 403 } },
  { method: 'post', path: '/:projectId/archive', owner: { active: 200, archived: 200 }, member: { active: 403, archived: 403 } },
  { method: 'post', path: '/:projectId/unarchive', owner: { active: 200, archived: 200 }, member: { active: 403, archived: 403 } },
  { method: 'get', path: '/:projectId/members', owner: { active: 200, archived: 200 }, member: { active: 200, archived: 200 } },
  { method: 'post', path: '/:projectId/invitations', body: { email: 'new@x.test' }, owner: { active: 201, archived: 409 }, member: { active: 403, archived: 403 } },
  { method: 'get', path: '/:projectId/invitations', owner: { active: 200, archived: 409 }, member: { active: 403, archived: 403 } },
  { method: 'delete', path: '/:projectId/invitations/:inviteId', owner: { active: 204, archived: 409 }, member: { active: 403, archived: 403 } },
  { method: 'post', path: '/:projectId/leave', conflict: 'OWNER_CANNOT_LEAVE', owner: { active: 409, archived: 409 }, member: { active: 204, archived: 204 } },
  { method: 'delete', path: '/:projectId/members/:userId', owner: { active: 204, archived: 409 }, member: { active: 403, archived: 403 } },
  { method: 'post', path: '/:projectId/transfer-ownership', body: (t) => ({ userId: t.otherId }), owner: { active: 204, archived: 409 }, member: { active: 403, archived: 403 } },
  // Activity feed (P6d): `activity.read`, members and the Owner, archived included.
  { method: 'get', path: '/:projectId/activity', owner: { active: 200, archived: 200 }, member: { active: 200, archived: 200 } },
  // Project tasks (P5a). A member may do every task action except that, once the task has an assignee who is not the member (the
  // fixture assigns someone else, P5b), close and reopen are for the creator, an assignee or an Owner (D5.2: 403 here); restore carries the extra Owner-only rule (C1a), which the service
  // answers with 403 once the project is active (an archived project is refused first, with 409).
  { method: 'get', path: '/:projectId/tasks', owner: { active: 200, archived: 200 }, member: { active: 200, archived: 200 } },
  { method: 'post', path: '/:projectId/tasks', body: { mutationId: 'create-0001', title: 'New task' }, owner: { active: 201, archived: 409 }, member: { active: 201, archived: 409 } },
  { method: 'get', path: '/:projectId/tasks/:taskId', owner: { active: 200, archived: 200 }, member: { active: 200, archived: 200 } },
  { method: 'patch', path: '/:projectId/tasks/:taskId', body: { mutationId: 'patch-0001', title: 'Renamed' }, owner: { active: 200, archived: 409 }, member: { active: 200, archived: 409 } },
  { method: 'post', path: '/:projectId/tasks/:taskId/close', body: { mutationId: 'close-0001' }, owner: { active: 200, archived: 409 }, member: { active: 403, archived: 409 } },
  { method: 'post', path: '/:projectId/tasks/:taskId/reopen', body: { mutationId: 'reopen-0001' }, owner: { active: 200, archived: 409 }, member: { active: 403, archived: 409 } },
  { method: 'post', path: '/:projectId/tasks/:taskId/delete', body: { mutationId: 'delete-0001' }, owner: { active: 200, archived: 409 }, member: { active: 200, archived: 409 } },
  { method: 'post', path: '/:projectId/tasks/:taskId/restore', body: { mutationId: 'restore-0001' }, owner: { active: 200, archived: 409 }, member: { active: 403, archived: 409 } },
  // Assignments (P5b). The fixture assigns the "other" member, so each call has a real row to act on. Any member may assign and
  // unassign; changing an assignment's status is the assignee's own, or an Owner's: a member acting on another member's row is 403.
  { method: 'put', path: '/:projectId/tasks/:taskId/assignees/:userId', owner: { active: 200, archived: 409 }, member: { active: 200, archived: 409 } },
  { method: 'delete', path: '/:projectId/tasks/:taskId/assignees/:userId', owner: { active: 200, archived: 409 }, member: { active: 200, archived: 409 } },
  { method: 'patch', path: '/:projectId/tasks/:taskId/assignees/:userId', body: { status: 'doing' }, owner: { active: 200, archived: 409 }, member: { active: 403, archived: 409 } },
];

const urlFor = (path: string, id: string, targets: Targets = { otherId: nextId(), inviteId: nextId(), taskId: nextId() }) =>
  `/api/projects${path.replace(':projectId', id).replace(':userId', targets.otherId).replace(':inviteId', targets.inviteId).replace(':taskId', targets.taskId)}`;

describe('the matrix covers the whole router', () => {
  it('every mounted route is listed, and nothing but requireAuth is mounted outside a route', () => {
    const mounted = projectRouter.stack.flatMap((layer) =>
      layer.route ? Object.keys(layer.route.methods).map((method) => `${method} ${layer.route!.path}`) : [],
    );
    const listed = [...COLLECTION_ROUTES, ...PROJECT_ROUTES].map((r) => `${r.method} ${r.path}`);
    expect([...mounted].sort()).toEqual([...listed].sort());

    // A nested router or a router.use() handler would be invisible to the list above, so there must be none.
    const outside = projectRouter.stack.filter((layer) => !layer.route);
    expect(outside).toHaveLength(1);
    expect(outside[0].handle).toBe(requireAuth);
    expect(projectRouter.stack[0].handle).toBe(requireAuth);
  });

  it('a route with a path parameter cannot be filed as a collection route', () => {
    expect(COLLECTION_ROUTES.filter((r) => r.path.includes(':'))).toEqual([]);
    expect(PROJECT_ROUTES.filter((r) => !r.path.startsWith('/:projectId'))).toEqual([]);
  });
});

const bodyOf = (body: object | ((targets: Targets) => object) | undefined, targets: Targets = { otherId: nextId(), inviteId: nextId(), taskId: nextId() }) =>
  typeof body === 'function' ? body(targets) : body;

describe.each([...COLLECTION_ROUTES, ...PROJECT_ROUTES])('anonymous: $method $path', ({ method, path, body: routeBody }) => {
  it('401 without a token, with a bad token and with a revoked session; no project model is read', async () => {
    const owner = addUser('Owner');
    const target = addProject(owner);
    const url = urlFor(path, target._id);
    const body = bodyOf(routeBody);
    const stale = as(owner);
    owner.tokenVersion = 1;

    expect((await call(method, url, undefined, body)).status).toBe(401);
    expect((await call(method, url, undefined, body).set('Authorization', 'Bearer nonsense')).status).toBe(401);
    expect((await call(method, url, undefined, body).set(stale)).status).toBe(401);
    expect(store.calls.filter((entry) => !entry.startsWith('User.'))).toEqual([]);
  });
});

describe.each(PROJECT_ROUTES)('isolation: $method $path', ({ method, path, body: routeBody, conflict, owner: ownerWants, member: memberWants }) => {
  // Real targets, so that only authorization stands between a caller and the change.
  let body: object | undefined;
  const world = (status: 'active' | 'archived') => {
    const owner = addUser('Owner');
    const target = addProject(owner, { status });
    const member = addUser('Member');
    addMember(target, member, 'member');
    const other = addUser('Other');
    addMember(target, other, 'member');
    const targets = { otherId: other._id as string, inviteId: addInvite(target, 'pending@x.test')._id as string, taskId: addTask(target._id, owner._id)._id as string };
    addAssignment(target._id, targets.taskId, targets.otherId);
    body = bodyOf(routeBody, targets);
    return { owner, member, target, url: urlFor(path, target._id, targets) };
  };

  const expectHidden = async (user: Row, url: string) => {
    const before = snapshot();
    const res = await call(method, url, user, body);
    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
    expect(writes()).toEqual([]);
    expect(snapshot()).toBe(before);
  };

  it.each(['active', 'archived'] as const)('non-member of a %s project: 404, even when they own another project', async (status) => {
    const { url } = world(status);
    const stranger = addUser('Stranger');
    addProject(stranger);
    await expectHidden(stranger, url);
  });

  it.each(['removed', 'left'] as const)('%s member (either role): 404', async (gone) => {
    const { target, url } = world('active');
    for (const role of ['member', 'owner'] as const) {
      const former = addUser('Former');
      addMember(target, former, role, gone);
      await expectHidden(former, url);
    }
  });

  it('nonexistent project: the same 404', async () => {
    const { owner } = world('active');
    await expectHidden(owner, urlFor(path, nextId()));
  });

  it.each(['abc', '123456789012', 'zzzzzzzzzzzzzzzzzzzzzzzz', `${'a'.repeat(25)}`, '%20', 'null'])('malformed id %j: the same 404, without a membership query', async (id) => {
    const { owner } = world('active');
    await expectHidden(owner, urlFor(path, id));
    expect(store.calls).toEqual(['User.findById']);
  });

  it.each(['%', '%ff', '%zz', '%E0%A4%A'])('undecodable id %j: the same 404 once signed in, 401 before, and nothing is logged', async (id) => {
    const logged = muteErrors();
    const { owner } = world('active');
    await expectHidden(owner, urlFor(path, id));
    expect((await call(method, urlFor(path, id), undefined, body)).status).toBe(401);
    expect(logged).not.toHaveBeenCalled();
  });

  it('a stranger gets the same answer whatever the body is (nothing is validated before authorization)', async () => {
    const { url } = world('active');
    const res = await call(method, url, addUser('Stranger'), { status: 'nonsense', name: 7 });
    expect(res.status).toBe(404);
    expect(res.body).toEqual(NOT_FOUND);
  });

  it.each([
    ['owner', 'active', ownerWants.active],
    ['owner', 'archived', ownerWants.archived],
    ['member', 'active', memberWants.active],
    ['member', 'archived', memberWants.archived],
  ] as const)('%s on a %s project: %i', async (role, status, expected) => {
    const w = world(status);
    const before = snapshot();
    const res = await call(method, w.url, w[role], body);
    expect(res.status).toBe(expected);
    if (expected === 403) expect(res.body.code).toBe('FORBIDDEN');
    if (expected === 409) expect(res.body.code).toBe(conflict ?? 'PROJECT_ARCHIVED');
    if (expected >= 400) {
      expect(writes()).toEqual([]);
      expect(snapshot()).toBe(before);
    }
  });
});

describe('membership is read on every request, never from the token', () => {
  it('removal takes effect on the next request with the same token', async () => {
    const owner = addUser('Owner');
    const target = addProject(owner);
    const member = addUser('Member');
    const row = addMember(target, member, 'member');
    const auth = as(member);

    expect((await request(app).get(`/api/projects/${target._id}`).set(auth)).status).toBe(200);
    row.status = 'removed';
    expect((await request(app).get(`/api/projects/${target._id}`).set(auth)).status).toBe(404);
    expect((await request(app).get('/api/projects').set(auth)).body).toEqual({ projects: [] });
  });

  it('a role change takes effect on the next request, both ways', async () => {
    const owner = addUser('Owner');
    const target = addProject(owner);
    const member = addUser('Member');
    const row = addMember(target, member, 'member');
    const auth = as(member);
    const rename = () => request(app).patch(`/api/projects/${target._id}`).set(auth).send({ name: 'X' });

    expect((await rename()).status).toBe(403);
    row.role = 'owner';
    expect((await rename()).status).toBe(200);
    row.role = 'member';
    expect((await rename()).status).toBe(403);
  });

  it('claims added to a validly signed token grant nothing', async () => {
    const owner = addUser('Owner');
    const target = addProject(owner);
    const stranger = addUser('Stranger');
    const forged = sign(stranger, { role: 'owner', projectId: target._id, projects: { [target._id]: 'owner' } });
    const res = await request(app).get(`/api/projects/${target._id}`).set('Authorization', `Bearer ${forged}`);
    expect(res.status).toBe(404);
  });

  it('the login token carries exactly the same claims as before: no project or role', () => {
    const user = addUser('Owner');
    const token = createAuthToken(user._id, user.email, user.name, 0);
    expect(Object.keys(jwt.decode(token) as object).sort()).toEqual(['email', 'exp', 'iat', 'name', 'tv', 'userId']);
  });

  it('a failed membership lookup fails closed with 500', async () => {
    muteErrors();
    const owner = addUser('Owner');
    const target = addProject(owner);
    store.fault.memberRead = true;
    const res = await call('patch', `/api/projects/${target._id}`, owner, { name: 'X' });
    expect(res.status).toBe(500);
    expect(writes()).toEqual([]);
  });
});

describe('POST /api/projects', () => {
  it('creates an active project and the creator as its active owner, from the token identity', async () => {
    const user = addUser('Owner');
    const res = await call('post', '/api/projects', user, { name: '  Apollo  ', description: '  Moon  ' });

    expect(res.status).toBe(201);
    expect(res.body.project).toMatchObject({ name: 'Apollo', description: 'Moon', status: 'active', archivedAt: null, createdBy: user._id, role: 'owner' });
    expect(store.members).toHaveLength(1);
    expect(store.members[0]).toMatchObject({ projectId: res.body.project.id, userId: user._id, role: 'owner', status: 'active' });
    expect(writes()).toEqual(['Project.create', 'ProjectMember.create']); // project first: see services/projects.ts
  });

  it('two identical creates are two distinct projects, with no error', async () => {
    const user = addUser('Owner');
    const first = await call('post', '/api/projects', user, { name: 'Same' });
    const second = await call('post', '/api/projects', user, { name: 'Same' });
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.body.project.id).not.toBe(second.body.project.id);
  });

  it('if the membership write fails, the project left behind is unreachable and unlisted, and does not use up the limit', async () => {
    muteErrors();
    const user = addUser('Owner');
    store.fault.memberCreate = true;
    expect((await call('post', '/api/projects', user, { name: 'Orphan' })).status).toBe(500);
    store.fault.memberCreate = false;

    expect(store.projects).toHaveLength(1);
    expect((await call('get', `/api/projects/${store.projects[0]._id}`, user)).status).toBe(404);
    expect((await call('get', '/api/projects?includeArchived=true', user)).body).toEqual({ projects: [] });
    for (let i = 0; i < MAX_OWNED; i += 1) expect((await call('post', '/api/projects', user, { name: `P${i}` })).status).toBe(201);
  });

  it.each([
    ['no body', undefined],
    ['an array', []],
    ['no name', {}],
    ['a blank name', { name: '   ' }],
    ['a non-string name', { name: 5 }],
    ['a name of 81 characters', { name: 'a'.repeat(81) }],
    ['a non-string description', { name: 'A', description: 5 }],
    ['a description of 1001 characters', { name: 'A', description: 'a'.repeat(1001) }],
    ['a status', { name: 'A', status: 'archived' }],
    ['createdBy', { name: 'A', createdBy: 'f'.repeat(24) }],
    ['an unknown field', { name: 'A', nme: 'B' }],
  ])('400 for %s, writing nothing', async (_label, body) => {
    const res = await call('post', '/api/projects', addUser('Owner'), body as object | undefined);
    expect(res.status).toBe(400);
    expect(writes()).toEqual([]);
  });

  it('accepts a name of exactly 80 characters (after trimming) and a description of exactly 1000', async () => {
    const res = await call('post', '/api/projects', addUser('Owner'), { name: ` ${'a'.repeat(80)} `, description: 'd'.repeat(1000) });
    expect(res.status).toBe(201);
  });

  it.each([null, '', '   '])('description %j stores no description', async (description) => {
    const res = await call('post', '/api/projects', addUser('Owner'), { name: 'A', description });
    expect(res.status).toBe(201);
    expect(res.body.project.description).toBeNull();
    expect('description' in store.projects[0]).toBe(false);
  });
});

describe('the ownership limit', () => {
  const own = (user: Row, count: number, extra: Row = {}) => Array.from({ length: count }, () => addProject(user, extra));
  const create = (user: Row) => call('post', '/api/projects', user, { name: 'One more' });

  it('is 10', () => expect(MAX_OWNED).toBe(10));

  it('allows the 10th owned active project and refuses the 11th with a clear error', async () => {
    const user = addUser('Owner');
    own(user, 9);
    expect((await create(user)).status).toBe(201);
    const res = await create(user);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ code: 'PROJECT_LIMIT_REACHED', message: 'You can own at most 10 active projects. Archive one to create another.' });
    expect(store.projects).toHaveLength(10);
  });

  it('does not count archived projects, member-only projects, ownerships that ended, or other users', async () => {
    const user = addUser('Owner');
    const other = addUser('Other');
    own(user, 9);
    own(user, 5, { status: 'archived' });
    for (const target of own(other, 10)) addMember(target, user, 'member');
    addMember(addProject(other), user, 'owner', 'left');
    addMember(addProject(other), user, 'owner', 'removed');
    expect((await create(user)).status).toBe(201);
    expect((await create(user)).status).toBe(409);
  });

  it('archiving frees a slot; unarchive is NOT checked (the limit is enforced at creation only)', async () => {
    const user = addUser('Owner');
    const [first] = own(user, 10);
    expect((await call('post', `/api/projects/${first._id}/archive`, user)).status).toBe(200);
    expect((await create(user)).status).toBe(201);
    expect((await call('post', `/api/projects/${first._id}/unarchive`, user)).status).toBe(200);
    expect(store.projects.filter((p) => p.status === 'active')).toHaveLength(11);
    expect((await create(user)).status).toBe(409);
  });
});

describe('the creation rate limit', () => {
  it('allows 20 attempts per user per hour, then 429; other users and other project routes are unaffected', async () => {
    const user = addUser('Owner');
    const other = addUser('Other');
    for (let i = 0; i < 20; i += 1) expect((await call('post', '/api/projects', user, {})).status).toBe(400);

    const limited = await call('post', '/api/projects', user, { name: 'A' });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(writes()).toEqual([]);
    expect((await call('get', '/api/projects', user)).status).toBe(200);
    expect((await call('post', '/api/projects', other, { name: 'A' })).status).toBe(201);
  });

  it('successful creates count too (nothing is refunded)', async () => {
    const user = addUser('Owner');
    for (let i = 0; i < 20; i += 1) {
      const res = await call('post', '/api/projects', user, { name: 'A' });
      expect(res.status).toBe(i < 10 ? 201 : 409);
    }
    expect((await call('post', '/api/projects', user, { name: 'A' })).status).toBe(429);
  });

  it('unauthenticated requests never reach the limiter', async () => {
    for (let i = 0; i < 25; i += 1) expect((await call('post', '/api/projects', undefined, { name: 'A' })).status).toBe(401);
  });
});

describe('GET /api/projects', () => {
  it("returns only the caller's active memberships, newest first, with the caller's role", async () => {
    const user = addUser('User');
    const other = addUser('Other');
    const older = addProject(user, { name: 'older' });
    const joined = addProject(other, { name: 'joined' });
    addMember(joined, user, 'member');
    addProject(other, { name: 'not mine' });
    addMember(addProject(other, { name: 'left' }), user, 'member', 'left');
    addMember(addProject(other, { name: 'removed' }), user, 'member', 'removed');
    addProject(user, { name: 'archived', status: 'archived' });

    const res = await call('get', '/api/projects', user);
    expect(res.status).toBe(200);
    expect(res.body.projects.map((p: Row) => [p.id, p.name, p.role])).toEqual([
      [joined._id, 'joined', 'member'],
      [older._id, 'older', 'owner'],
    ]);
  });

  it('includes archived projects only for exactly includeArchived=true, and still only the caller\'s', async () => {
    const user = addUser('User');
    addProject(user, { name: 'live' });
    addProject(user, { name: 'old', status: 'archived' });
    addProject(addUser('Other'), { name: 'theirs', status: 'archived' });
    const names = async (qs: string) => (await call('get', `/api/projects${qs}`, user)).body.projects.map((p: Row) => p.name);

    expect(await names('?includeArchived=true')).toEqual(['old', 'live']);
    for (const qs of ['', '?includeArchived=false', '?includeArchived=1', '?includeArchived=TRUE', '?includeArchived=true&includeArchived=true']) {
      expect(await names(qs)).toEqual(['live']);
    }
  });

  it('a userId in the query or body changes nothing', async () => {
    const owner = addUser('Owner');
    addProject(owner);
    const res = await call('get', `/api/projects?userId=${owner._id}`, addUser('Stranger'));
    expect(res.body).toEqual({ projects: [] });
  });
});

describe('PATCH /api/projects/:projectId', () => {
  const setup = (extra: Row = {}) => {
    const owner = addUser('Owner');
    const target = addProject(owner, { description: 'before', ...extra });
    const patch = (body: object) => call('patch', `/api/projects/${target._id}`, owner, body);
    return { owner, target, patch };
  };

  it('changes only what was sent', async () => {
    const { target, patch } = setup();
    expect((await patch({ name: ' New ' })).body.project).toMatchObject({ name: 'New', description: 'before' });
    expect((await patch({ description: 'after' })).body.project).toMatchObject({ name: 'New', description: 'after' });
    expect(target.status).toBe('active');
  });

  it.each([null, '', '  '])('description %j clears it', async (description) => {
    const { target, patch } = setup();
    const res = await patch({ description });
    expect(res.status).toBe(200);
    expect(res.body.project.description).toBeNull();
    expect('description' in target).toBe(false);
  });

  it.each([{}, { name: '' }, { name: null }, { status: 'archived' }, { archivedAt: null }, { createdBy: 'x' }, { name: 'ok', role: 'owner' }])('400 for %j', async (body) => {
    const { patch } = setup();
    expect((await patch(body)).status).toBe(400);
    expect(writes()).toEqual([]);
  });

  it('an archive that lands between the permission check and the write is not written over: 409', async () => {
    const { target, patch } = setup();
    store.hooks.beforeProjectUpdate = () => {
      target.status = 'archived';
    };
    const res = await patch({ name: 'Too late' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('PROJECT_ARCHIVED');
    expect(target.name).toBe('Apollo');
  });
});

describe('archive and unarchive', () => {
  it('archiving twice keeps the first archivedAt; unarchiving twice stays active; the project is never removed', async () => {
    const owner = addUser('Owner');
    const target = addProject(owner);
    const post = (action: string) => call('post', `/api/projects/${target._id}/${action}`, owner);

    const first = await post('archive');
    expect(first.body.project).toMatchObject({ status: 'archived' });
    expect(first.body.project.archivedAt).toEqual(expect.any(String));
    const again = await post('archive');
    expect(again.status).toBe(200);
    expect(again.body.project).toEqual(first.body.project);

    for (let i = 0; i < 2; i += 1) {
      const res = await post('unarchive');
      expect(res.status).toBe(200);
      expect(res.body.project).toMatchObject({ status: 'active', archivedAt: null });
    }
    expect(store.projects).toHaveLength(1);
    expect('archivedAt' in target).toBe(false);
  });
});

describe('GET /api/projects/:projectId/members', () => {
  it('lists active members oldest first with exactly userId, name, role and joinedAt: no e-mail', async () => {
    const owner = addUser('Owner');
    const target = addProject(owner);
    const member = addUser('Member');
    addMember(target, member, 'member');
    addMember(target, addUser('Gone'), 'member', 'removed');
    addMember(target, addUser('Quit'), 'member', 'left');
    addProject(addUser('Elsewhere'));

    const res = await call('get', `/api/projects/${target._id}/members`, member);
    expect(res.status).toBe(200);
    expect(res.body.members.map((m: Row) => [m.userId, m.name, m.role])).toEqual([
      [owner._id, 'Owner', 'owner'],
      [member._id, 'Member', 'member'],
    ]);
    for (const entry of res.body.members) expect(Object.keys(entry).sort()).toEqual(['joinedAt', 'name', 'role', 'userId']);
    expect(JSON.stringify(res.body)).not.toMatch(/@|secret-hash|tokenVersion/);
  });
});

// The client's New project form is verified against THIS file's answers: tests/contracts/projectCreate.json is the canonical
// contract. Here the real app must produce it exactly; halotasks-client/src/projects/projectCreate.contract.test.ts feeds the
// same file through the real client code.
describe('the create contract the client relies on', () => {
  const canonical = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectCreate.json'), 'utf8'));
  const contract = canonical.responses;
  const answers = (res: request.Response) => [res.status, res.body];

  const send = (body: Record<string, unknown>, user = addUser('Owner')) =>
    (request(app) as any)[canonical.request.method.toLowerCase()](canonical.request.path).set(as(user)).send(body);
  const bodyOf = (keys: string[]) => Object.fromEntries(keys.map((key) => [key, key === 'name' ? 'Apollo' : 'Moon']));

  it('the request is the canonical one: the method, the path, and exactly the body keys it documents', async () => {
    expect(canonical.request.method).toBe('POST');
    expect(canonical.request.path).toBe('/api/projects');
    expect([...canonical.request.bodyKeys].sort()).toEqual(['description', 'name']);
    expect(canonical.request.required).toEqual(['name']);
    for (const key of canonical.request.required) expect(canonical.request.bodyKeys).toContain(key);
    const res = await send(bodyOf(canonical.request.bodyKeys));
    expect(res.status).toBe(contract.created.status);
    expect(res.body.project.name).toBe('Apollo');
    expect(res.body.project.description).toBe('Moon'); // every documented key is read by the server
  });

  it('the required keys alone are a complete request; the optional keys may be left out', async () => {
    const optional = canonical.request.bodyKeys.filter((key: string) => !canonical.request.required.includes(key));
    const res = await send(bodyOf(canonical.request.required));
    expect(res.status).toBe(contract.created.status);
    expect(optional).toEqual(['description']);
    expect(res.body.project.description).toBeNull();
  });

  it('leaving out any required key is the pinned refusal, and nothing is created', async () => {
    const user = addUser('Owner');
    for (const key of canonical.request.required) {
      const body = bodyOf(canonical.request.bodyKeys);
      delete body[key];
      expect(answers(await send(body, user))).toEqual([contract.nameRequired.status, contract.nameRequired.body]);
    }
    const list = await call('get', '/api/projects', user);
    expect(list.body.projects).toEqual([]);
  });

  it('keys outside the documented request are refused, not read: the documented keys are the whole request', async () => {
    const user = addUser('Owner');
    for (const extra of ['status', 'role', 'createdBy', 'id']) {
      expect(answers(await send({ ...bodyOf(canonical.request.bodyKeys), [extra]: 'x' }, user))).toEqual([contract.unknownKey.status, contract.unknownKey.body]);
    }
    expect((await call('get', '/api/projects', user)).body.projects).toEqual([]);
  });

  it('created: 201 with exactly {project}, the canonical project keys, the caller as owner of an active project', async () => {
    const res = await call('post', '/api/projects', addUser('Owner'), { name: 'Apollo' });
    expect(res.status).toBe(contract.created.status);
    expect(Object.keys(res.body)).toEqual(contract.created.bodyKeys);
    expect(Object.keys(res.body.project).sort()).toEqual(contract.created.projectKeys);
    expect(res.body.project.role).toBe(contract.created.role);
    expect(res.body.project.status).toBe(contract.created.projectStatus);
  });

  it('the three validation refusals, by their exact bodies', async () => {
    const user = addUser('Owner');
    expect(answers(await call('post', '/api/projects', user, {}))).toEqual([contract.nameRequired.status, contract.nameRequired.body]);
    expect(answers(await call('post', '/api/projects', user, { name: 'a'.repeat(81) }))).toEqual([contract.nameLength.status, contract.nameLength.body]);
    expect(answers(await call('post', '/api/projects', user, { name: 'A', description: 'd'.repeat(1001) }))).toEqual([
      contract.descriptionLength.status,
      contract.descriptionLength.body,
    ]);
  });

  it('the ownership limit, the rate limit and a server failure, by their exact bodies', async () => {
    muteErrors();
    const user = addUser('Owner');
    for (let i = 0; i < MAX_OWNED; i += 1) addProject(user);
    expect(answers(await call('post', '/api/projects', user, { name: 'One more' }))).toEqual([contract.limitReached.status, contract.limitReached.body]);

    const failing = addUser('Failing');
    store.fault.memberCreate = true;
    const failed = await call('post', '/api/projects', failing, { name: 'Orphan' });
    expect(failed.status).toBe(contract.serverError.status);
    expect(Object.keys(failed.body)).toEqual(contract.serverError.bodyKeys); // the text differs between development and production
    store.fault.memberCreate = false;

    resetAllRateLimiters();
    const busy = addUser('Busy');
    for (let i = 0; i < 20; i += 1) await call('post', '/api/projects', busy, {});
    expect(answers(await call('post', '/api/projects', busy, { name: 'A' }))).toEqual([contract.rateLimited.status, contract.rateLimited.body]);
  });
});

// ── The settings and read contract the client relies on (Patch A of P4c) ─────────────────────────
// tests/contracts/projectAdmin.json is read here (the real app must answer exactly that) and by the client's contract test
// (the real client must read exactly that). No server behaviour is changed or asserted beyond what the contract pins.
describe('the settings and read contract the client relies on', () => {
  const admin = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectAdmin.json'), 'utf8'));
  const r = admin.responses;
  const urlOf = (template: string, id: string) => template.replace('{projectId}', id);
  const send = (operation: 'update' | 'archive' | 'unarchive', id: string, user: Row, body?: object) => {
    const spec = admin.operations[operation];
    const t = (request(app) as any)[spec.method.toLowerCase()](urlOf(admin.urls[operation], id)).set(as(user));
    return body === undefined ? t : t.send(body);
  };
  const world = (extra: Row = {}) => {
    const owner = addUser('Owner');
    const target = addProject(owner, extra);
    const member = addUser('Member');
    addMember(target, member, 'member');
    return { owner, member, target, stranger: addUser('Stranger') };
  };
  const exactly = (res: request.Response, expected: { status: number; body: unknown }) => expect([res.status, res.body]).toEqual([expected.status, expected.body]);

  it('each operation has the documented method, path and body keys', async () => {
    expect(admin.operations.update).toEqual({ method: 'PATCH', bodyKeys: ['name', 'description'], needsOneOf: ['name', 'description'] });
    expect(admin.operations.archive).toMatchObject({ method: 'POST', bodyKeys: [] });
    expect(admin.operations.unarchive).toMatchObject({ method: 'POST', bodyKeys: [] });
    const { owner, target } = world();
    expect((await send('update', target._id, owner, { name: 'N', description: 'D' })).status).toBe(r.ok.status);
    expect((await send('archive', target._id, owner)).status).toBe(r.ok.status);
    expect((await send('unarchive', target._id, owner)).status).toBe(r.ok.status);
    expect(admin.urls.list).toBe('/api/projects?includeArchived=true');
    expect((await call('get', admin.urls.list, owner)).status).toBe(200);
    expect((await call('get', urlOf(admin.urls.detail, target._id), owner)).status).toBe(200);
  });

  it('ok: 200 with exactly {project}, the nine canonical keys, the caller as owner; every documented field is read', async () => {
    const { owner, target } = world();
    const res = await send('update', target._id, owner, { name: '  Renamed  ', description: ' Words ' });
    expect(res.status).toBe(r.ok.status);
    expect(Object.keys(res.body)).toEqual(r.ok.bodyKeys);
    expect(Object.keys(res.body.project).sort()).toEqual(admin.project.keys);
    expect(res.body.project).toMatchObject({ id: String(target._id), name: 'Renamed', description: 'Words', status: 'active', archivedAt: null, role: 'owner' });
    const cleared = await send('update', target._id, owner, { description: null });
    expect(cleared.body.project.description).toBeNull();
    expect(Object.keys(cleared.body.project).sort()).toEqual(admin.project.keys);
  });

  it('archive and unarchive answer the full project in its new state, with the same keys', async () => {
    const { owner, target } = world();
    const archived = await send('archive', target._id, owner);
    expect(Object.keys(archived.body)).toEqual(r.ok.bodyKeys);
    expect(Object.keys(archived.body.project).sort()).toEqual(admin.project.keys);
    expect(archived.body.project).toMatchObject({ id: String(target._id), status: 'archived', role: 'owner' });
    expect(archived.body.project.archivedAt).toEqual(expect.any(String));
    const active = await send('unarchive', target._id, owner);
    expect(Object.keys(active.body.project).sort()).toEqual(admin.project.keys);
    expect(active.body.project).toMatchObject({ id: String(target._id), status: 'active', archivedAt: null, role: 'owner' });
  });

  it('notFound: a stranger, a removed member and an id that cannot exist get exactly the same 404 on every operation and on reads', async () => {
    const { owner, stranger, target } = world();
    const removed = addUser('Removed');
    addMember(target, removed, 'member', 'removed');
    for (const user of [stranger, removed]) {
      for (const operation of ['update', 'archive', 'unarchive'] as const) exactly(await send(operation, target._id, user, { name: 'x' }), r.notFound);
      exactly(await call('get', urlOf(admin.urls.detail, target._id), user), r.notFound);
    }
    for (const operation of ['update', 'archive', 'unarchive'] as const) {
      exactly(await send(operation, 'nope', owner, { name: 'x' }), r.notFound);
      exactly(await send(operation, 'f'.repeat(24), owner, { name: 'x' }), r.notFound);
    }
    exactly(await call('get', urlOf(admin.urls.detail, 'f'.repeat(24)), owner), r.notFound);
  });

  it('forbidden: a member is refused every settings operation with exactly the pinned 403 (also on an archived project), and nothing is written', async () => {
    for (const extra of [{}, { status: 'archived' }]) {
      const { member, target } = world(extra);
      const before = snapshot();
      for (const operation of ['update', 'archive', 'unarchive'] as const) exactly(await send(operation, target._id, member, { name: 'x' }), r.forbidden);
      expect(snapshot()).toBe(before);
    }
  });

  it('archived: the owner renaming an archived project gets exactly the pinned 409 and nothing is written; archive and unarchive still work', async () => {
    const { owner, target } = world({ status: 'archived' });
    const before = snapshot();
    exactly(await send('update', target._id, owner, { name: 'x' }), r.archived);
    expect(snapshot()).toBe(before);
    expect((await send('unarchive', target._id, owner)).status).toBe(r.ok.status);
  });

  it('validation: exactly the pinned 400 bodies, each one reachable, and nothing else is a 400 for these inputs', async () => {
    const { owner, target } = world();
    const cases: Array<[unknown, string]> = [
      [[], 'Request body must be a JSON object.'],
      [{ name: 'a', status: 'archived' }, 'Only name and description can be set'],
      [{ name: 5 }, 'name must be a string'],
      [{ name: ' ' }, 'name must be 1 to 80 characters'],
      [{ name: 'a'.repeat(81) }, 'name must be 1 to 80 characters'],
      [{ description: 5 }, 'description must be a string or null'],
      [{ description: 'd'.repeat(1001) }, 'description must be at most 1000 characters'],
      [{}, 'Provide name or description'],
    ];
    const seen = new Set<string>();
    for (const [body, message] of cases) {
      const res = await send('update', target._id, owner, body as object);
      expect([res.status, res.body]).toEqual([r.validation.status, { message }]);
      seen.add(message);
    }
    expect([...seen].sort()).toEqual(r.validation.bodies.map((b: { message: string }) => b.message).sort());
  });
});
