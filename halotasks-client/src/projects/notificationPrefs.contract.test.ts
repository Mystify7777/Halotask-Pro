import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession, type BoundSession } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/notificationPrefs.json';
import { asNotificationPrefs, NOTIFICATION_PREFS_KEYS, notificationPrefsService } from './notificationPrefs';
import { isRouteMissing } from './projectResponses';
import { ME_NOTIFICATIONS_URL } from './projectUrls';
import { resetAuth, signIn } from './testSupport';

// The client against the REAL notification preference contract (halotasks-server/tests/contracts/notificationPrefs.json). The server
// tests, which run the real Express app, prove the server answers exactly that; this file proves the client's production constants ARE
// that file and that the real client sends and reads exactly that. Only the network hop is replayed. Not proven here: a round trip
// against a real server and MongoDB (the owner's CI gate).
const contract = canonical as unknown as {
  urls: { prefs: string };
  operations: { read: { method: string; queryKeys: string[]; bodyKeys: string[] }; write: { method: string; queryKeys: string[]; bodyKeys: string[] } };
  response: { keys: string[]; defaults: { push: boolean } };
  messages: { query: string; body: string; bodyMustBeObject: string };
  routeMissing: string;
};

let seen: InternalAxiosRequestConfig[] = [];
const replay = (status: number, data: unknown): AxiosAdapter => async (config) => {
  seen.push(config);
  const response = { data, status, statusText: '', headers: {}, config };
  if (status >= 200 && status < 300) return response;
  throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
};
let original: unknown;
let session: BoundSession;
beforeEach(() => {
  seen = [];
  original = apiClient.defaults.adapter;
  resetAuth();
  signIn('a');
  session = captureSession()!;
});
afterEach(() => {
  apiClient.defaults.adapter = original as AxiosAdapter;
});

describe('the production constants are the canonical contract', () => {
  it('url, operations, response keys', () => {
    expect(ME_NOTIFICATIONS_URL).toBe(contract.urls.prefs);
    expect([...NOTIFICATION_PREFS_KEYS]).toEqual(contract.response.keys);
    expect(contract.operations.read).toEqual({ method: 'GET', queryKeys: [], bodyKeys: [] });
    expect(contract.operations.write).toEqual({ method: 'PUT', queryKeys: [], bodyKeys: ['push'] });
    expect(contract.response.defaults).toEqual({ push: false });
  });
});

describe('the requests the real client sends', () => {
  it('a read is a GET of the canonical path: no query, no body, the bearer of the session that asked', async () => {
    apiClient.defaults.adapter = replay(200, { push: false });
    await notificationPrefsService.read(session);
    expect(seen.map((c) => [c.method, c.url])).toEqual([['get', contract.urls.prefs]]);
    expect(seen[0].url).not.toContain('?');
    expect(seen[0].data).toBeUndefined();
    expect(seen[0].params).toBeUndefined();
    expect(String(seen[0].headers.get('Authorization'))).toBe('Bearer t-a');
  });

  it.each([true, false])('a write of %s is a PUT with exactly the contract body keys and nothing else', async (push) => {
    apiClient.defaults.adapter = replay(200, { push });
    await notificationPrefsService.write(session, push);
    expect(seen.map((c) => [c.method, c.url])).toEqual([['put', contract.urls.prefs]]);
    const body = JSON.parse(String(seen[0].data));
    expect(Object.keys(body)).toEqual(contract.operations.write.bodyKeys);
    expect(body).toEqual({ push });
    expect(seen[0].params).toBeUndefined();
  });

  it('nothing is sent when the account changed before the request was built', async () => {
    apiClient.defaults.adapter = replay(200, { push: true });
    signIn('b');
    await expect(notificationPrefsService.write(session, true)).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    await expect(notificationPrefsService.read(session)).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
    expect(seen).toEqual([]);
  });
});

describe('what the client believes', () => {
  it('exactly { push: boolean }, for both directions', async () => {
    apiClient.defaults.adapter = replay(200, { push: true });
    expect(await notificationPrefsService.read(session)).toEqual({ push: true });
    apiClient.defaults.adapter = replay(200, { push: false });
    expect(await notificationPrefsService.write(session, false)).toEqual({ push: false });
  });

  it.each([
    ['an extra key', { push: true, email: true }],
    ['a missing key', {}],
    ['a string', { push: 'true' }],
    ['a number', { push: 1 }],
    ['null', { push: null }],
    ['a nested object', { projectNotifications: { push: true } }],
    ['an array', [true]],
    ['null body', null],
    ['text', 'push'],
  ])('%s is not believed', async (_name, data) => {
    expect(asNotificationPrefs(data)).toBeNull();
    apiClient.defaults.adapter = replay(200, data);
    expect(await notificationPrefsService.read(session)).toBeNull();
    expect(await notificationPrefsService.write(session, true)).toBeNull();
  });

  it('the exact route-missing 404 is read as such; the refusals and any other answer are not', async () => {
    for (const [status, data, expected] of [
      [404, { message: contract.routeMissing }, true],
      [404, { message: 'Route /api/me/other not found' }, false],
      [400, { message: contract.messages.body }, false],
      [400, { message: contract.messages.query }, false],
      [401, { message: 'x' }, false],
    ] as const) {
      apiClient.defaults.adapter = replay(status, data);
      const error = await notificationPrefsService.read(session).catch((e) => e);
      expect(isRouteMissing(error, ME_NOTIFICATIONS_URL)).toBe(expected);
    }
  });
});
