import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { makeProject } from '../projects/testSupport';
import { invitationService } from './invitationService';
import { problemFrom } from './InvitationAcceptPage';
import canonical from '../../../halotasks-server/tests/contracts/invitationAccept.json';

// The client against the REAL P3 accept contract. halotasks-server/tests/contracts/invitationAccept.json is the one canonical
// description; the P3 server test (projectInvitations.routes.test.ts, real Express app) proves the server answers exactly that,
// and this file proves the real client (apiClient + its interceptors, invitationService, problemFrom) reads exactly that.
// Only the network hop is replayed: the status and body come from the canonical file, not from anything written for this test.
const contract = canonical as unknown as { request: { method: string; path: string; body: Record<string, string> }; responses: Record<string, any> };
const answers = contract.responses;
const TOKEN = 'a'.repeat(43);

let seen: InternalAxiosRequestConfig[] = [];
const replay = (status: number, data: unknown): AxiosAdapter => async (config) => {
  seen.push(config);
  const response = { data, status, statusText: '', headers: {}, config };
  if (status >= 200 && status < 300) return response;
  throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
};

const signedIn = () => {
  useAuthStore.getState().setAuth({ token: 'token-1', user: { id: 'u1', email: 'a@x.test', name: 'Ada' } });
  return captureSession();
};

let original: unknown;
beforeEach(() => {
  seen = [];
  original = apiClient.defaults.adapter;
});
afterEach(() => {
  apiClient.defaults.adapter = original as AxiosAdapter;
  useAuthStore.getState().clearAuth();
});

const problemFor = async (status: number, body: unknown) => {
  apiClient.defaults.adapter = replay(status, body);
  return invitationService.accept(TOKEN, signedIn()).then(
    () => 'no-error',
    (error) => problemFrom(error),
  );
};

describe('the P3 accept contract, read by the real client', () => {
  it('sends the documented request: POST, token in the body only, bearer of the bound session', async () => {
    apiClient.defaults.adapter = replay(200, { project: makeProject(), alreadyMember: false });
    await invitationService.accept(TOKEN, signedIn());
    const [config] = seen;
    expect(config.method).toBe(contract.request.method.toLowerCase());
    expect(config.url).toBe(contract.request.path);
    // The canonical body is `{ token: <43 base64url chars> }`: the same keys, and a value of the documented shape.
    const sent = JSON.parse(config.data);
    expect(Object.keys(sent)).toEqual(Object.keys(contract.request.body));
    expect(sent.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sent.token).toBe(TOKEN);
    expect(`${config.baseURL}${config.url}`).not.toContain(TOKEN);
    expect(config.headers.Authorization).toBe('Bearer token-1');
  });

  it('success: a 200 with the canonical shape is returned as {project, alreadyMember}', async () => {
    const project = makeProject();
    // The canonical project keys are exactly what the client's Project type carries.
    expect(Object.keys(project).sort()).toEqual(answers.joined.projectKeys);
    const body = { project: { ...project, role: answers.joined.role }, alreadyMember: answers.joined.alreadyMember };
    apiClient.defaults.adapter = replay(answers.joined.status, body);
    await expect(invitationService.accept(TOKEN, signedIn())).resolves.toEqual(body);

    apiClient.defaults.adapter = replay(answers.alreadyMember.status, { project, alreadyMember: answers.alreadyMember.alreadyMember });
    expect((await invitationService.accept(TOKEN, signedIn())).alreadyMember).toBe(true);
  });

  it('wrong account, invalid token and expired token are the same answer and the same "invalid" screen', async () => {
    expect(answers.wrongAccount).toEqual(answers.invalidToken);
    expect(answers.expired).toEqual(answers.invalidToken);
    for (const name of ['wrongAccount', 'invalidToken', 'expired']) {
      expect(await problemFor(answers[name].status, answers[name].body)).toBe('invalid');
    }
  });

  it('archived and full are distinct from each other and from invalid', async () => {
    const archived = await problemFor(answers.archived.status, answers.archived.body);
    const full = await problemFor(answers.full.status, answers.full.body);
    expect([archived, full]).toEqual(['archived', 'full']);
  });

  it('503 and 429 keep their own screens', async () => {
    expect(await problemFor(answers.unavailable.status, answers.unavailable.body)).toBe('unavailable');
    expect(await problemFor(answers.rateLimited.status, { message: 'Too many requests' })).toBe('rate-limited');
  });
});
