import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession, isSessionChangedError } from '../services/api';
import { useAuthStore } from '../store/authStore';
import canonical from '../../../halotasks-server/tests/contracts/projectCreate.json';
import { asCreatedProject, CREATE_CONTRACT, outcomeOfCreate, outcomeOfReread, ROUTE_MISSING_MESSAGE } from './createProjectOutcome';
import { projectService } from './projectService';
import { makeProject, resetAuth, signIn } from './testSupport';

// The client against the REAL create contract. halotasks-server/tests/contracts/projectCreate.json is the one canonical
// description; the server tests (projects.routes.test.ts and projects.flag.test.ts, the real Express app) prove the server
// answers exactly that, and this file proves the real client (apiClient + interceptors, projectService.create, the outcome
// reader) reads exactly that. Only the network hop is replayed: statuses and bodies come from the canonical file.
const contract = canonical as unknown as {
  request: { method: string; path: string; bodyKeys: string[]; required: string[] };
  responses: Record<string, any>;
};
const answers = contract.responses;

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

const outcomeFor = async (status: number, data: unknown) => {
  apiClient.defaults.adapter = replay(status, data);
  try {
    const answer = await projectService.create({ name: 'Apollo' }, captureSession()!);
    return outcomeOfCreate(answer);
  } catch (error) {
    return outcomeOfCreate({ error });
  }
};

describe('the create contract, read by the real client', () => {
  it('sends the documented request: the canonical method and path, only canonical body keys, name present, bearer of the bound session', async () => {
    apiClient.defaults.adapter = replay(201, { project: makeProject() });
    await projectService.create({ name: 'Apollo', description: 'Moon' }, captureSession()!);
    const [config] = seen;
    expect(config.method).toBe(contract.request.method.toLowerCase());
    expect(config.url).toBe(contract.request.path);
    const sent = JSON.parse(config.data);
    for (const key of Object.keys(sent)) expect(contract.request.bodyKeys).toContain(key);
    for (const key of contract.request.required) expect(Object.keys(sent)).toContain(key);
    expect(config.headers.Authorization).toBe('Bearer t-a');
    expect(Object.keys(sent).sort()).toEqual([...contract.request.bodyKeys].sort()); // a full request carries exactly the documented keys
  });

  it('a request with only the required fields carries exactly those', async () => {
    apiClient.defaults.adapter = replay(201, { project: makeProject() });
    await projectService.create({ name: 'Apollo' }, captureSession()!);
    expect(Object.keys(JSON.parse(seen[0].data)).sort()).toEqual([...contract.request.required].sort());
  });

  it('a write without a session is refused before any request is built', async () => {
    apiClient.defaults.adapter = replay(201, { project: makeProject() });
    await expect(projectService.create({ name: 'Apollo' }, null as never)).rejects.toThrow(/session/);
    await expect(projectService.create({ name: 'Apollo' }, undefined as never)).rejects.toThrow(/session/);
    expect(seen).toHaveLength(0);
  });

  it('the production contract IS the canonical file: the client may not believe more or less than the server is pinned to', () => {
    expect(CREATE_CONTRACT.createdStatus).toBe(answers.created.status);
    expect([...CREATE_CONTRACT.createdKeys]).toEqual(answers.created.bodyKeys);
    expect([...CREATE_CONTRACT.projectKeys]).toEqual(answers.created.projectKeys);
    expect(CREATE_CONTRACT.validation).toEqual([answers.nameRequired.body, answers.nameLength.body, answers.descriptionLength.body]);
    expect(CREATE_CONTRACT.limit).toEqual(answers.limitReached.body);
    expect(CREATE_CONTRACT.rateLimited).toEqual(answers.rateLimited.body);
    expect(CREATE_CONTRACT.routeMissing).toEqual(answers.routeMissing.body);
    expect(ROUTE_MISSING_MESSAGE).toBe(answers.routeMissing.body.message);
  });

  const canonicalCreated = () => ({ project: { ...makeProject(), role: answers.created.role, status: answers.created.projectStatus } });

  it('created: the canonical 201 shape is believed, with a null or a text description', async () => {
    expect(Object.keys(makeProject()).sort()).toEqual(answers.created.projectKeys);
    expect((await outcomeFor(answers.created.status, canonicalCreated())).kind).toBe('created');
    const body = canonicalCreated();
    body.project.description = null;
    expect((await outcomeFor(answers.created.status, body)).kind).toBe('created');
  });

  it.each([
    ['an extra outer key', (b: any) => ({ ...b, extra: 1 })],
    ['a project key missing', (b: any) => { const { createdBy, ...rest } = b.project; return { project: rest }; }],
    ['an extra project key', (b: any) => ({ project: { ...b.project, extra: 1 } })],
    ['an id that is not text', (b: any) => ({ project: { ...b.project, id: 5 } })],
    ['an empty id', (b: any) => ({ project: { ...b.project, id: '' } })],
    ['a name that is not text', (b: any) => ({ project: { ...b.project, name: null } })],
    ['a description of another type', (b: any) => ({ project: { ...b.project, description: 3 } })],
    ['createdBy that is not text', (b: any) => ({ project: { ...b.project, createdBy: null } })],
    ['createdAt that is not text', (b: any) => ({ project: { ...b.project, createdAt: 1 } })],
    ['updatedAt that is not text', (b: any) => ({ project: { ...b.project, updatedAt: undefined } })],
    ['an archivedAt that is set', (b: any) => ({ project: { ...b.project, archivedAt: '2026-01-01T00:00:00.000Z' } })],
    ['an archived project', (b: any) => ({ project: { ...b.project, status: 'archived' } })],
    ['a member role', (b: any) => ({ project: { ...b.project, role: 'member' } })],
    ['a project that is not an object', () => ({ project: 'x' })],
    ['an array', () => [canonicalCreated()]],
  ])('a 201 with %s is not believed: unresolved, never created', async (_label, mutate) => {
    expect(outcomeOfCreate({ status: 201, data: mutate(canonicalCreated()) }).kind).toBe('unresolved');
    expect(asCreatedProject(mutate(canonicalCreated()))).toBeNull();
  });

  it.each(['nameRequired', 'nameLength', 'descriptionLength'])('%s: the exact 400 body is a confirmed refusal, shown as sent', async (name) => {
    expect(await outcomeFor(answers[name].status, answers[name].body)).toEqual({ kind: 'refused', reason: 'invalid', message: answers[name].body.message });
  });

  it('limit, rate limit and route-missing are the confirmed refusals they pinned', async () => {
    expect(await outcomeFor(answers.limitReached.status, answers.limitReached.body)).toEqual({ kind: 'refused', reason: 'limit', message: answers.limitReached.body.message });
    expect(await outcomeFor(answers.rateLimited.status, answers.rateLimited.body)).toMatchObject({ kind: 'refused', reason: 'rate-limited' });
    expect(await outcomeFor(answers.routeMissing.status, answers.routeMissing.body)).toMatchObject({ kind: 'refused', reason: 'unavailable' });
  });

  it('a server failure is not a refusal: it may have created something, so it is unresolved', async () => {
    expect((await outcomeFor(answers.serverError.status, { message: 'x' })).kind).toBe('unresolved');
  });

  it.each([
    ['a 404 that is another route', 404, { message: 'Route /api/projects/x not found' }],
    ['a 404 for "Project not found"', 404, { message: 'Project not found' }],
    ['a 404 with extra keys', 404, { message: ROUTE_MISSING_MESSAGE, code: 'X' }],
    ['a 400 with an unpinned message', 400, { message: 'something else' }],
    ['the 400 for keys outside the request (the client never sends any)', 400, answers.unknownKey.body],
    ['a 400 with a pinned message and an extra key', 400, { message: answers.nameRequired.body.message, code: 'X' }],
    ['a 409 with another code', 409, { code: 'OTHER', message: answers.limitReached.body.message }],
    ['a 409 with the right code and another message', 409, { code: answers.limitReached.body.code, message: 'You can own at most 11 active projects.' }],
    ['a 409 with the right code and no message', 409, { code: answers.limitReached.body.code }],
    ['a 429 with another message', 429, { message: 'slow down' }],
    ['a 429 with another body', 429, { error: 'x' }],
    ['a 429 with an extra key', 429, { ...answers.rateLimited.body, retryAfter: 5 }],
    ['a 403', 403, { message: 'Forbidden' }],
    ['a 201 of the wrong shape', 201, { id: 'x' }],
    ['a 200', 200, canonicalCreated()],
  ])('%s is unknown to the client: unresolved, never a refusal and never acted on', async (_label, status, body) => {
    expect((await outcomeFor(status, body)).kind).toBe('unresolved');
  });

  it('a re-read that shows a new project with the requested name is evidence of creation; one that does not show it is unresolved, never "not created"', () => {
    const old = makeProject({ id: 'e'.repeat(24), name: 'Apollo' });
    const fresh = makeProject({ id: 'f'.repeat(24), name: 'Apollo' });
    const wanted = { name: 'Apollo', known: new Set([old.id]) };
    expect(outcomeOfReread([old, fresh], wanted)).toEqual({ kind: 'created', project: fresh });
    expect(outcomeOfReread([old], wanted)).toEqual({ kind: 'unresolved' });
    expect(outcomeOfReread([], wanted)).toEqual({ kind: 'unresolved' });
    expect(outcomeOfReread([makeProject({ id: 'a'.repeat(24), name: 'Other' })], wanted)).toEqual({ kind: 'unresolved' });
    expect(outcomeOfReread({ projects: [] }, wanted)).toEqual({ kind: 'unresolved' });
    expect(outcomeOfReread(null, wanted)).toEqual({ kind: 'unresolved' });
  });

  it('no answer at all is unresolved', () => {
    expect(outcomeOfCreate({ error: new AxiosError('Network Error', 'ERR_NETWORK') }).kind).toBe('unresolved');
    expect(outcomeOfCreate({ error: new Error('boom') }).kind).toBe('unresolved');
  });

  it('is not sent at all when the account changed after the session was captured', async () => {
    apiClient.defaults.adapter = replay(201, { project: makeProject() });
    const session = captureSession();
    signIn('b');
    await expect(projectService.create({ name: 'Apollo' }, session!)).rejects.toSatisfy(isSessionChangedError);
    expect(seen).toHaveLength(0);
    expect(useAuthStore.getState().user?.id).toBe('b');
  });
});
