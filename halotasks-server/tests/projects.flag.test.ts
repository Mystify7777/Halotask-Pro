import { readFileSync } from 'node:fs';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import request from 'supertest';
import type { Express } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isProjectsEnabled } from '../src/config/env';
import { TEST_JWT_SECRET as SECRET } from './testConfig';

// Issue #70: the PROJECTS_ENABLED opt-in. Every case builds one app from a fresh module registry. The project modules are
// replaced by factories that record being loaded, so "no project code runs" is asserted, and the "on" case proves the same
// recorder does move.

const ORIGINAL_FLAG = process.env.PROJECTS_ENABLED;
const ID = '665f1c2e9b1e8a00000000a1';

let loaded: string[] = [];
let userReads = 0;

async function appWithFlag(value: string | undefined): Promise<Express> {
  vi.resetModules();
  loaded = [];
  userReads = 0;
  process.env.JWT_SECRET = SECRET;
  process.env.CLIENT_ORIGIN = 'http://localhost:5173';
  delete process.env.TRUST_PROXY_HOPS;
  delete process.env.MCP_ENABLED;
  if (value === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = value;

  for (const name of ['Project', 'ProjectActivity', 'ProjectMember', 'ProjectInvite', 'ProjectTask', 'TaskAssignment']) {
    vi.doMock(`../src/models/${name}.model`, () => {
      loaded.push(name);
      return { default: {} };
    });
  }
  vi.doMock('../src/services/projects', async (importOriginal) => {
    loaded.push('service');
    return importOriginal();
  });
  vi.doMock('../src/models/User.model', () => ({
    default: { findById: () => ({ select: () => ({ lean: async () => { userReads += 1; return { tokenVersion: 0 }; } }) }) },
  }));
  for (const model of ['Task', 'CompletionRecord', 'DayHistory']) vi.doMock(`../src/models/${model}.model`, () => ({ default: {} }));
  return ((await import('../src/app.js')) as unknown as { default: Express }).default;
}

afterEach(() => {
  vi.resetModules();
  if (ORIGINAL_FLAG === undefined) delete process.env.PROJECTS_ENABLED;
  else process.env.PROJECTS_ENABLED = ORIGINAL_FLAG;
});

describe('isProjectsEnabled', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['false', false],
    ['TRUE', false],
    ['True', false],
    ['1', false],
    ['yes', false],
    ['on', false],
    [' true', false],
    ['true ', false],
    ['true', true],
  ])('PROJECTS_ENABLED=%j -> %s', (value, expected) => {
    expect(isProjectsEnabled(value === undefined ? {} : { PROJECTS_ENABLED: value })).toBe(expected);
  });
});

const PATHS: Array<['get' | 'post' | 'patch' | 'put' | 'delete', string]> = [
  ['get', '/api/projects'],
  ['get', '/api/projects/'],
  ['post', '/api/projects'],
  ['get', `/api/projects/${ID}`],
  ['patch', `/api/projects/${ID}`],
  ['put', `/api/projects/${ID}`],
  ['delete', `/api/projects/${ID}`],
  ['post', `/api/projects/${ID}/archive`],
  ['post', `/api/projects/${ID}/unarchive`],
  ['get', `/api/projects/${ID}/members`],
  ['get', '/api/projects/not-an-id/anything/else'],
  ['post', `/api/projects/${ID}/invitations`],
  ['get', `/api/projects/${ID}/invitations`],
  ['delete', `/api/projects/${ID}/invitations/${ID}`],
  ['post', `/api/projects/${ID}/leave`],
  ['delete', `/api/projects/${ID}/members/${ID}`],
  ['post', `/api/projects/${ID}/transfer-ownership`],
  ['post', '/api/invitations/accept'],
  ['get', '/api/invitations'],
  ['get', '/api/me/work'], // P7a: My Work
  ['get', '/api/me/work?x=1'],
  ['post', '/api/internal/activity/sweep'], // P6c: the sweep trigger exists only with the flag
];

describe.each([undefined, '', 'false', 'TRUE', '1', 'yes', ' true', 'true '])('PROJECTS_ENABLED=%j', (value) => {
  it('every project and invitation path is the standard unknown-route 404, signed in or not, and no project code is loaded', async () => {
    const app = await appWithFlag(value);
    const token = jwt.sign({ userId: ID, email: 'a@x.test', name: 'A', tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });

    for (const [method, path] of PATHS) {
      for (const signedIn of [false, true]) {
        let test = request(app)[method](path);
        if (signedIn) test = test.set('Authorization', `Bearer ${token}`);
        const res = await test.send({ name: 'x' });
        expect(res.status).toBe(404);
        expect(res.body).toEqual({ message: `Route ${path} not found` });
      }
    }

    expect(userReads).toBe(0);
    expect(loaded).toEqual([]);
    expect(mongoose.modelNames().filter((name) => name.startsWith('Project'))).toEqual([]);
  });
});

describe('PROJECTS_ENABLED="true"', () => {
  it('mounts the routes behind authentication, and only then loads the project modules', async () => {
    const app = await appWithFlag('true');
    const res = await request(app).get('/api/projects');
    expect(res.status).toBe(401);
    expect((await request(app).post('/api/invitations/accept').send({ token: 'x' })).status).toBe(401);
    // a set: the project router and the /api/me router load concurrently, and the recorder runs once per concurrent import of the service
    expect([...new Set(loaded)].sort()).toEqual(['Project', 'ProjectActivity', 'ProjectInvite', 'ProjectMember', 'ProjectTask', 'TaskAssignment', 'service']);
  });

  it('/api/me/work is mounted behind authentication too (P7a), and the canonical route-missing answer when off carries the query string', async () => {
    const app = await appWithFlag('true');
    expect((await request(app).get('/api/me/work')).status).toBe(401);
    const off = await appWithFlag(undefined);
    const contract = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'meWork.json'), 'utf8'));
    const token = jwt.sign({ userId: ID, email: 'a@x.test', name: 'A', tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const res = await request(off).get(contract.urls.work).set('Authorization', `Bearer ${token}`);
    expect([res.status, res.body]).toEqual([404, { message: `Route ${contract.urls.work} not found` }]);
  });

  it('an unknown path under /api/projects still ends in the standard 404 for a signed-in user', async () => {
    const app = await appWithFlag('true');
    const token = jwt.sign({ userId: ID, email: 'a@x.test', name: 'A', tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const res = await request(app).delete(`/api/projects/${ID}`).set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ message: `Route /api/projects/${ID} not found` });
  });
});

describe('the create contract, flag off', () => {
  it('POST /api/projects is exactly the canonical route-missing answer (the only 404 the client reads as "projects are off")', async () => {
    const canonical = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectCreate.json'), 'utf8'));
    const contract = canonical.responses;
    const app = await appWithFlag(undefined);
    const token = jwt.sign({ userId: ID, email: 'a@x.test', name: 'A', tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const body = Object.fromEntries(canonical.request.bodyKeys.map((key: string) => [key, 'x'])); // the canonical request, every documented key
    const res = await (request(app) as any)[canonical.request.method.toLowerCase()](canonical.request.path).set('Authorization', `Bearer ${token}`).send(body);
    expect([res.status, res.body]).toEqual([contract.routeMissing.status, contract.routeMissing.body]);
  });
});

describe('the settings and read contract, flag off', () => {
  it('every settings and read request is exactly the standard route-missing answer for the URL that was sent (the only 404 read as "projects are off")', async () => {
    const admin = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectAdmin.json'), 'utf8'));
    const app = await appWithFlag(undefined);
    const token = jwt.sign({ userId: ID, email: 'a@x.test', name: 'A', tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const pid = 'f'.repeat(24);
    const cases: Array<[string, string, object | undefined]> = [
      ['get', admin.urls.list, undefined],
      ['get', admin.urls.detail.replace('{projectId}', pid), undefined],
      [admin.operations.update.method.toLowerCase(), admin.urls.update.replace('{projectId}', pid), { name: 'x' }],
      [admin.operations.archive.method.toLowerCase(), admin.urls.archive.replace('{projectId}', pid), undefined],
      [admin.operations.unarchive.method.toLowerCase(), admin.urls.unarchive.replace('{projectId}', pid), undefined],
    ];
    for (const [method, url, body] of cases) {
      const t = (request(app) as any)[method](url).set('Authorization', `Bearer ${token}`);
      const res = await (body ? t.send(body) : t);
      expect([res.status, res.body]).toEqual([admin.responses.routeMissing.status, { message: admin.responses.routeMissing.messageTemplate.replace('{url}', url) }]);
    }
  });
});

describe('the membership contract, flag off', () => {
  it('leave, remove, transfer and the member list are exactly the standard route-missing answer for the URL that was sent', async () => {
    const membership = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectMembership.json'), 'utf8'));
    const app = await appWithFlag(undefined);
    const token = jwt.sign({ userId: ID, email: 'a@x.test', name: 'A', tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const pid = 'f'.repeat(24);
    const uid = 'e'.repeat(24);
    const fill = (url: string) => url.replace('{projectId}', pid).replace('{userId}', uid);
    const cases: Array<[string, string, object | undefined]> = [
      ['get', membership.urls.members, undefined],
      [membership.operations.leave.method.toLowerCase(), membership.urls.leave, undefined],
      [membership.operations.removeMember.method.toLowerCase(), membership.urls.removeMember, undefined],
      [membership.operations.transfer.method.toLowerCase(), membership.urls.transfer, { userId: uid }],
    ];
    for (const [method, template, body] of cases) {
      const url = fill(template);
      const t = (request(app) as any)[method](url).set('Authorization', `Bearer ${token}`);
      const res = await (body ? t.send(body) : t);
      expect([res.status, res.body]).toEqual([membership.responses.routeMissing.status, { message: membership.responses.routeMissing.messageTemplate.replace('{url}', url) }]);
    }
  });
});

describe('the invitation contract, flag off', () => {
  it('invite, list and revoke are exactly the standard route-missing answer for the URL that was sent', async () => {
    const invitations = JSON.parse(readFileSync(path.join(__dirname, 'contracts', 'projectInvitations.json'), 'utf8'));
    const app = await appWithFlag(undefined);
    const token = jwt.sign({ userId: ID, email: 'a@x.test', name: 'A', tv: 0 }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
    const pid = 'f'.repeat(24);
    const iid = 'd'.repeat(24);
    const fill = (url: string) => url.replace('{projectId}', pid).replace('{inviteId}', iid);
    const cases: Array<[string, string, object | undefined]> = [
      [invitations.operations.invite.method.toLowerCase(), invitations.urls.invite, { email: 'b@x.test' }],
      [invitations.operations.list.method.toLowerCase(), invitations.urls.list, undefined],
      [invitations.operations.revoke.method.toLowerCase(), invitations.urls.revoke, undefined],
    ];
    for (const [method, template, body] of cases) {
      const url = fill(template);
      const t = (request(app) as any)[method](url).set('Authorization', `Bearer ${token}`);
      const res = await (body ? t.send(body) : t);
      expect([res.status, res.body]).toEqual([invitations.responses.routeMissing.status, { message: invitations.responses.routeMissing.messageTemplate.replace('{url}', url) }]);
    }
  });
});
