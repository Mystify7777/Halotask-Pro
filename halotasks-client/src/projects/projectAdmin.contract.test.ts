import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/projectAdmin.json';
import {
  asProjectView, classifyWriteError, isProjectNotFound, isRouteMissing, PROJECT_ARCHIVED, PROJECT_FORBIDDEN, PROJECT_KEYS, PROJECT_NOT_FOUND,
  readRefusal, routeMissingMessage, UPDATE_VALIDATION_MESSAGES,
} from './projectResponses';
import { renameOp, statusOp } from './projectSettingsOps';
import { projectService } from './projectService';
import { LIST_URL, projectUrl } from './projectUrls';
import { makeProject, PID, resetAuth, signIn } from './testSupport';

// The client against the REAL settings/read contract (halotasks-server/tests/contracts/projectAdmin.json). The server tests, which run the
// real Express app, prove the server answers exactly that; this file proves (1) the client's production constants ARE that file, so a test
// is never stricter than production, and (2) the real client (apiClient, projectService, the readers) sends and reads exactly that.
// Only the network hop is replayed. Not proven here: a real server round trip against MongoDB (the owner's CI gate).
const contract = canonical as unknown as {
  urls: Record<string, string>;
  operations: Record<string, { method: string; bodyKeys: string[] }>;
  project: { keys: string[] };
  responses: Record<string, any>;
};
const r = contract.responses;
const fill = (template: string) => template.replace('{projectId}', encodeURIComponent(PID));

let seen: InternalAxiosRequestConfig[] = [];
const replay = (status: number, data: unknown): AxiosAdapter => async (config) => {
  seen.push(config);
  const response = { data, status, statusText: '', headers: {}, config };
  if (status >= 200 && status < 300) return response;
  throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
};
let original: unknown;
beforeEach(() => {
  seen = [];
  original = apiClient.defaults.adapter;
  resetAuth();
  signIn('a');
});
afterEach(() => {
  apiClient.defaults.adapter = original as AxiosAdapter;
});

const errorFrom = async (status: number, data: unknown, call: () => Promise<unknown>) => {
  apiClient.defaults.adapter = replay(status, data);
  try {
    await call();
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
};
const view = (over: Record<string, unknown> = {}) => ({ project: { ...makeProject({ role: 'owner' }), ...over } });

describe('the production constants are the canonical contract', () => {
  it('project keys, response bodies, validation messages and the route-missing template', () => {
    expect([...PROJECT_KEYS]).toEqual(contract.project.keys);
    expect(PROJECT_NOT_FOUND).toEqual(r.notFound.body);
    expect(PROJECT_FORBIDDEN).toEqual(r.forbidden.body);
    expect(PROJECT_ARCHIVED).toEqual(r.archived.body);
    expect([...UPDATE_VALIDATION_MESSAGES].sort()).toEqual(r.validation.bodies.map((b: { message: string }) => b.message).sort());
    expect(routeMissingMessage('{url}')).toBe(r.routeMissing.messageTemplate);
    expect(LIST_URL).toBe(contract.urls.list);
    expect(projectUrl('{projectId}')).toBe(contract.urls.detail.replace('{projectId}', encodeURIComponent('{projectId}')));
  });
});

describe('the requests the real client sends', () => {
  it.each([
    ['update', () => projectService.update(PID, { name: 'N', description: 'D' }, captureSession()!)],
    ['archive', () => projectService.archive(PID, captureSession()!)],
    ['unarchive', () => projectService.unarchive(PID, captureSession()!)],
  ])('%s: the canonical method and path, only canonical body keys, the bearer of the bound session', async (operation, send) => {
    apiClient.defaults.adapter = replay(200, view());
    await send();
    const [config] = seen;
    const spec = contract.operations[operation];
    expect(config.method).toBe(spec.method.toLowerCase());
    expect(config.url).toBe(fill(contract.urls[operation]));
    const sent = config.data === undefined ? [] : Object.keys(JSON.parse(config.data));
    for (const key of sent) expect(spec.bodyKeys).toContain(key);
    expect(sent.sort()).toEqual([...spec.bodyKeys].sort());
    expect(config.headers.Authorization).toBe('Bearer t-a');
  });

  it('getAnswer returns the whole response, envelope included, from the canonical URL, bound to the session', async () => {
    const body = { ...view(), unexpected: true };
    apiClient.defaults.adapter = replay(200, body);
    const answer = await projectService.getAnswer(PID, { userId: 'a', token: 't-a' } as never);
    expect(answer).toEqual({ status: 200, data: body });
    expect(seen[seen.length - 1]?.url).toBe(fill(contract.urls.detail));
    expect(seen[seen.length - 1]?.headers.Authorization).toBe('Bearer t-a');
  });

  it('the list and a project are read from the canonical URLs', async () => {
    apiClient.defaults.adapter = replay(200, { projects: [] });
    await projectService.list();
    apiClient.defaults.adapter = replay(200, view());
    await projectService.get(PID);
    const urls = seen.map((config) => `${config.url}${config.params ? `?${new URLSearchParams(config.params).toString()}` : ''}`);
    expect(urls).toEqual([contract.urls.list, fill(contract.urls.detail)]);
  });

  it('a rename sends only the keys it changes (a lone name, a lone description, or both), never an empty body', async () => {
    apiClient.defaults.adapter = replay(200, view());
    await projectService.update(PID, { name: 'N' }, captureSession()!);
    await projectService.update(PID, { description: null }, captureSession()!);
    expect(seen.map((config) => JSON.parse(config.data))).toEqual([{ name: 'N' }, { description: null }]);
  });

  it('a write without a session is refused before any request is built, for every write', async () => {
    apiClient.defaults.adapter = replay(200, view());
    for (const call of [
      () => projectService.update(PID, { name: 'N' }, null as never),
      () => projectService.archive(PID, undefined as never),
      () => projectService.unarchive(PID, null as never),
    ]) await expect(call()).rejects.toThrow(/session/);
    expect(seen).toHaveLength(0);
  });
});

describe('what a read failure is known to mean (the only 404s that remove anything)', () => {
  it('exact route-missing for the URL that was asked, and exact "Project not found"', async () => {
    const missing = await errorFrom(r.routeMissing.status, { message: r.routeMissing.messageTemplate.replace('{url}', contract.urls.list) }, () => projectService.list());
    expect(readRefusal(missing, LIST_URL)).toBe('route-missing');
    const notFound = await errorFrom(r.notFound.status, r.notFound.body, () => projectService.get(PID));
    expect(readRefusal(notFound, projectUrl(PID))).toBe('project-not-found');
    expect(isProjectNotFound(notFound)).toBe(true);
    expect(isRouteMissing(notFound, projectUrl(PID))).toBe(false);
  });

  it.each([
    ['a 404 for another URL', 404, { message: 'Route /api/projects/other not found' }],
    ['a 404 with a trailing word', 404, { message: `Route ${contract.urls.list} not found.` }],
    ['a 404 that only contains "Project not found"', 404, { message: 'Project not found, sorry' }],
    ['a 404 with extra keys', 404, { message: 'Project not found', code: 'X' }],
    ['a 404 with no body', 404, undefined],
    ['a 404 with a string body', 404, 'Project not found'],
    ['a 403', 403, r.forbidden.body],
    ['a 400', 400, { message: 'Project not found' }],
    ['a 500 with the not-found body', 500, r.notFound.body],
  ])('%s is unknown', async (_label, status, body) => {
    const error = await errorFrom(status, body, () => projectService.get(PID));
    expect(readRefusal(error, projectUrl(PID))).toBe('unknown');
    expect(readRefusal(error, LIST_URL)).toBe('unknown');
  });

  it('an error with no answer at all is unknown', () => {
    expect(readRefusal(new AxiosError('Network Error', 'ERR_NETWORK'), LIST_URL)).toBe('unknown');
    expect(readRefusal(new Error('boom'), LIST_URL)).toBe('unknown');
  });
});

describe('a settings 200 is believed only as the exact pinned shape', () => {
  const ok = () => view();
  it('the canonical 200 for the project asked about', () => {
    expect(asProjectView(ok(), { id: PID })).toMatchObject({ id: PID, role: 'owner' });
    expect(asProjectView(view({ status: 'archived', archivedAt: '2026-11-03T00:00:00.000Z' }), { id: PID, status: 'archived' })).not.toBeNull();
    expect(asProjectView(view({ description: null }), { id: PID })).not.toBeNull();
  });

  it.each([
    ['an extra outer key', (b: any) => ({ ...b, extra: 1 })],
    ['a project key missing', (b: any) => { const { createdBy, ...rest } = b.project; return { project: rest }; }],
    ['an extra project key', (b: any) => ({ project: { ...b.project, extra: 1 } })],
    ['another project', (b: any) => ({ project: { ...b.project, id: 'c'.repeat(24) } })],
    ['a name that is not text', (b: any) => ({ project: { ...b.project, name: 5 } })],
    ['a description of another type', (b: any) => ({ project: { ...b.project, description: 5 } })],
    ['an unknown status', (b: any) => ({ project: { ...b.project, status: 'deleted' } })],
    ['an active project with an archivedAt', (b: any) => ({ project: { ...b.project, archivedAt: 'x' } })],
    ['an archived project without an archivedAt', (b: any) => ({ project: { ...b.project, status: 'archived', archivedAt: null } })],
    ['a member role', (b: any) => ({ project: { ...b.project, role: 'member' } })],
    ['createdAt that is not text', (b: any) => ({ project: { ...b.project, createdAt: 1 } })],
    ['updatedAt missing', (b: any) => ({ project: { ...b.project, updatedAt: undefined } })],
    ['createdBy that is not text', (b: any) => ({ project: { ...b.project, createdBy: null } })],
    ['no project', () => ({})],
    ['an array', () => [ok()]],
    ['a string', () => 'ok'],
  ])('not believed: %s', (_label, mutate) => {
    expect(asProjectView(mutate(ok()), { id: PID })).toBeNull();
  });

  it('a state other than the one asked for is not believed (an archive answered "active", an unarchive answered "archived")', () => {
    expect(asProjectView(ok(), { id: PID, status: 'archived' })).toBeNull();
    expect(asProjectView(view({ status: 'archived', archivedAt: 'x' }), { id: PID, status: 'active' })).toBeNull();
  });
});

describe('what a failed write is known to mean', () => {
  const classify = (status: number, body: unknown, url = projectUrl(PID)) => errorFrom(status, body, () => projectService.update(PID, { name: 'N' }, captureSession()!)).then((e) => classifyWriteError(e, url, UPDATE_VALIDATION_MESSAGES));

  it('every pinned refusal, exactly', async () => {
    expect(await classify(r.forbidden.status, r.forbidden.body)).toEqual({ kind: 'refused', reason: 'forbidden', message: r.forbidden.body.message });
    expect(await classify(r.archived.status, r.archived.body)).toEqual({ kind: 'refused', reason: 'archived', message: r.archived.body.message });
    for (const body of r.validation.bodies) expect(await classify(r.validation.status, body)).toEqual({ kind: 'refused', reason: 'invalid', message: body.message });
    expect(await classify(r.notFound.status, r.notFound.body)).toEqual({ kind: 'gone' });
    expect(await classify(r.routeMissing.status, { message: r.routeMissing.messageTemplate.replace('{url}', projectUrl(PID)) })).toEqual({ kind: 'feature-off' });
  });

  it.each([
    ['a 403 with another body', 403, { message: 'Forbidden' }],
    ['a 403 with an extra key', 403, { ...r.forbidden.body, x: 1 }],
    ['a 409 with another code', 409, { code: 'OTHER', message: r.archived.body.message }],
    ['a 409 with another message', 409, { code: 'PROJECT_ARCHIVED', message: 'archived' }],
    ['a 400 with another message', 400, { message: 'bad' }],
    ['a 400 with a pinned message and an extra key', 400, { message: r.validation.bodies[0].message, x: 1 }],
    ['a 404 of another message', 404, { message: 'Nope' }],
    ['a route-missing for another URL', 404, { message: 'Route /api/projects/other not found' }],
    ['a 429', 429, { message: 'Too many requests. Please try again later.' }],
    ['a 500', 500, { message: 'Internal server error' }],
    ['a 502 with no body', 502, undefined],
  ])('%s is unresolved: never a refusal, never gone', async (_label, status, body) => {
    expect(await classify(status, body)).toEqual({ kind: 'unresolved' });
  });

  it('no answer at all is unresolved', () => {
    expect(classifyWriteError(new AxiosError('Network Error', 'ERR_NETWORK'), projectUrl(PID))).toEqual({ kind: 'unresolved' });
    expect(classifyWriteError(new Error('boom'), projectUrl(PID))).toEqual({ kind: 'unresolved' });
  });

  it('a validation body is believed only where that operation allows it (archive has no body to reject)', async () => {
    const error = await errorFrom(400, r.validation.bodies[1], () => projectService.archive(PID, captureSession()!));
    expect(classifyWriteError(error, projectUrl(PID, '/archive'))).toEqual({ kind: 'unresolved' });
  });
});

describe('the operations read answers through the same exactness', () => {
  const handlers = { onDone: () => undefined, onRefused: () => undefined };
  const ans = (status: number, data: unknown) => ({ status, data });

  it('rename: the 200 must be the project asked about, active, with the requested values', () => {
    const op = renameOp(PID, { name: 'New', description: null }, handlers);
    expect(op.interpret(ans(200, view({ name: 'New', description: null })))).toMatchObject({ kind: 'done' });
    expect(op.interpret(ans(200, view({ name: 'Other', description: null })))).toEqual({ kind: 'unresolved' });
    expect(op.interpret(ans(200, view({ name: 'New', description: 'still here' })))).toEqual({ kind: 'unresolved' });
    expect(op.interpret(ans(200, view({ id: 'c'.repeat(24), name: 'New', description: null })))).toEqual({ kind: 'unresolved' });
    expect(op.interpret(ans(201, view({ name: 'New', description: null })))).toEqual({ kind: 'unresolved' });
    expect(op.interpret(ans(200, { project: { ...view().project, name: 'New', description: null, extra: 1 } }))).toEqual({ kind: 'unresolved' });
  });

  it('archive and unarchive: the 200 must show the state asked for', () => {
    const archive = statusOp(PID, 'archived', handlers);
    expect(archive.interpret(ans(200, view({ status: 'archived', archivedAt: 'x' })))).toMatchObject({ kind: 'done' });
    expect(archive.interpret(ans(200, view()))).toEqual({ kind: 'unresolved' });
    const unarchive = statusOp(PID, 'active', handlers);
    expect(unarchive.interpret(ans(200, view()))).toMatchObject({ kind: 'done' });
    expect(unarchive.interpret(ans(200, view({ status: 'archived', archivedAt: 'x' })))).toEqual({ kind: 'unresolved' });
  });
});
