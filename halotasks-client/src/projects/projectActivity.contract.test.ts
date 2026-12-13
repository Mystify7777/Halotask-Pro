import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/projectActivity.json';
import { problemFrom } from '../invitations/InvitationAcceptPage';
import { outcomeOfCreate } from './createProjectOutcome';
import { ACTIVITY_PAGING, ACTIVITY_TYPES, asActivityPage, DATA_KEYS, ENTRY_KEYS, ENTRY_OPTIONAL_KEYS, PERSON_KEYS } from './projectActivityReads';
import { ACTIVITY_BACKLOG, classifyWriteError, LEAVE_PINS, readRefusal, REMOVE_PINS, TRANSFER_PINS } from './projectResponses';
import { projectService } from './projectService';
import { ACTIVITY_PAGE_SIZE, ACTIVITY_RECENT_SIZE, activityUrl } from './projectUrls';
import { ASSIGNMENT_PINS } from './assignmentResponses';
import { TASK_WRITE_PINS } from './taskWriteResponses';
import { INVITE_PINS, REVOKE_PINS } from './projectResponses';
import { PID, resetAuth, signIn } from './testSupport';
import { feedAnswer, makeEntry, run } from './testActivity';
import { REFUSAL_TEXT } from './writeText';

// The client against the REAL activity contract (halotasks-server/tests/contracts/projectActivity.json). The server tests, which run the
// real Express app, prove the server answers exactly that (the feed and the 503 ACTIVITY_BACKLOG write refusal); this file proves the
// client's production constants ARE that file, the fixtures carry exactly its keys, and the real client sends and reads exactly that.
// Only the network hop is replayed. Not proven here: a round trip against a real server and MongoDB (the owner's CI gate).
const contract = canonical as unknown as {
  urls: { feed: string };
  operations: { feed: { method: string; queryKeys: string[] } };
  paging: { defaultLimit: number; maxLimit: number };
  response: { keys: string[] };
  entry: { keys: string[]; optionalKeys: string[]; personKeys: string[] };
  types: string[];
  dataByType: Record<string, { keys: string[] }>;
  writeRefusals: { activityBacklog: { status: number; body: { code: string; message: string } } };
};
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

describe('the production constants are the canonical contract', () => {
  it('types, keys, data keys, paging', () => {
    expect([...ACTIVITY_TYPES]).toEqual(contract.types);
    expect([...ENTRY_KEYS]).toEqual(contract.entry.keys);
    expect([...ENTRY_OPTIONAL_KEYS]).toEqual(contract.entry.optionalKeys);
    expect([...PERSON_KEYS]).toEqual(contract.entry.personKeys);
    expect(ACTIVITY_PAGING).toEqual({ defaultLimit: contract.paging.defaultLimit, maxLimit: contract.paging.maxLimit });
    expect(contract.response.keys).toEqual(['activity', 'nextCursor']);
    for (const type of contract.types) expect([...DATA_KEYS[type as keyof typeof DATA_KEYS]].sort()).toEqual([...contract.dataByType[type].keys].sort());
    expect(Object.keys(contract.dataByType).sort()).toEqual([...contract.types].sort());
  });

  it('the page sizes the client asks for are allowed by the contract', () => {
    for (const size of [ACTIVITY_PAGE_SIZE, ACTIVITY_RECENT_SIZE]) {
      expect(size).toBeGreaterThanOrEqual(1);
      expect(size).toBeLessThanOrEqual(contract.paging.maxLimit);
    }
  });

  it('the 503 ACTIVITY_BACKLOG answer is the canonical one, and its text exists for every write screen', () => {
    expect(contract.writeRefusals.activityBacklog.status).toBe(503);
    expect(ACTIVITY_BACKLOG).toEqual(contract.writeRefusals.activityBacklog.body);
    expect(REFUSAL_TEXT['activity-backlog']).toMatch(/Nothing was changed/);
  });

  it('every fixture carries exactly the pinned keys, and data keys per type', () => {
    for (const type of contract.types) {
      const entry = makeEntry(1, type as never);
      const keys = Object.keys(entry);
      for (const key of contract.entry.keys) expect(keys).toContain(key);
      for (const key of keys) expect([...contract.entry.keys, ...contract.entry.optionalKeys]).toContain(key);
      expect(Object.keys(entry.data).sort()).toEqual([...contract.dataByType[type].keys].sort());
      expect(Object.keys(entry.actor).sort()).toEqual([...contract.entry.personKeys].sort());
    }
  });

  it('the feed url is the canonical template and takes only the pinned query keys', () => {
    const base = fill(contract.urls.feed);
    expect(activityUrl(PID, 30)).toBe(`${base}?limit=30`);
    expect(activityUrl(PID, 5, 'abc')).toBe(`${base}?limit=5&before=abc`);
    const keys = [...new URL(activityUrl(PID, 30, 'abc'), 'http://x').searchParams.keys()];
    for (const key of keys) expect(contract.operations.feed.queryKeys).toContain(key);
    expect(contract.operations.feed.method).toBe('GET');
  });
});

describe('the requests the real client sends', () => {
  it('a GET of the canonical path with the pinned query, no body, the bearer of the signed-in session', async () => {
    apiClient.defaults.adapter = replay(200, feedAnswer(run(2, 1)).data);
    await projectService.activity(PID, 30);
    await projectService.activity(PID, 30, 'cur-_1');
    expect(seen.map((c) => c.url)).toEqual([activityUrl(PID, 30), activityUrl(PID, 30, 'cur-_1')]);
    for (const config of seen) {
      expect(config.method).toBe('get');
      expect(config.data).toBeUndefined();
      expect(config.params).toBeUndefined();
      expect(String(config.headers.get('Authorization'))).toBe('Bearer t-a');
    }
  });

  it('reads what the contract describes', async () => {
    apiClient.defaults.adapter = replay(200, feedAnswer(run(3, 1), 'next').data);
    const page = asActivityPage(await projectService.activity(PID, 30), 30);
    expect(page?.entries.map((e) => e.id)).toEqual(run(3, 1).map((e) => e.id));
    expect(page?.nextCursor).toBe('next');
  });

  it('the route-missing and project-not-found 404s are read as such; a 400 or other answer is unknown', async () => {
    for (const [status, data, expected] of [
      [404, { message: `Route ${activityUrl(PID, 30)} not found` }, 'route-missing'],
      [404, { message: 'Project not found' }, 'project-not-found'],
      [400, { message: 'limit must be a whole number from 1 to 50' }, 'unknown'],
      [404, { message: 'Something else' }, 'unknown'],
    ] as const) {
      apiClient.defaults.adapter = replay(status, data);
      const error = await projectService.activity(PID, 30).catch((e) => e);
      expect(readRefusal(error, activityUrl(PID, 30))).toBe(expected);
    }
  });
});

describe('the ACTIVITY_BACKLOG refusal, in every write flow', () => {
  const pinned = { status: 503, data: { ...contract.writeRefusals.activityBacklog.body } };
  const error = (status: number, data: unknown) => new AxiosError('x', 'ERR_BAD_RESPONSE', undefined, undefined, { status, data, statusText: '', headers: {}, config: {} as never });
  const refused = { kind: 'refused', reason: 'activity-backlog', message: contract.writeRefusals.activityBacklog.body.message };

  it.each([
    ['settings (no pins)', []],
    ['task writes', TASK_WRITE_PINS],
    ['assignment writes', ASSIGNMENT_PINS],
    ['leave', LEAVE_PINS],
    ['remove', REMOVE_PINS],
    ['transfer', TRANSFER_PINS],
    ['invite', INVITE_PINS],
    ['revoke', REVOKE_PINS],
  ])('%s: exactly the pinned 503 is a refusal that proves nothing changed', (_name, pins) => {
    expect(classifyWriteError(error(pinned.status, pinned.data), '/api/projects/x', [], pins)).toEqual(refused);
  });

  it.each([
    ['another code', { code: 'TASK_BUSY', message: contract.writeRefusals.activityBacklog.body.message }],
    ['another message', { code: 'ACTIVITY_BACKLOG', message: 'later' }],
    ['an extra key', { ...contract.writeRefusals.activityBacklog.body, extra: 1 }],
    ['only a message', { message: contract.writeRefusals.activityBacklog.body.message }],
  ])('a 503 with %s is unresolved (never taken for "nothing changed")', (_name, data) => {
    expect(classifyWriteError(error(503, data), '/api/projects/x').kind).toBe('unresolved');
  });

  it('the same body with another status is unresolved', () => {
    expect(classifyWriteError(error(500, pinned.data), '/api/projects/x').kind).toBe('unresolved');
  });

  it('creating a project', () => {
    expect(outcomeOfCreate({ error: error(503, pinned.data) })).toEqual({ kind: 'refused', reason: 'activity-backlog', message: pinned.data.message });
    expect(outcomeOfCreate({ error: error(503, { message: 'x' }) })).toEqual({ kind: 'unresolved' });
  });

  it('joining through an invitation', () => {
    expect(problemFrom(error(503, pinned.data))).toBe('backlog');
    expect(problemFrom(error(503, {}))).toBe('unreachable');
  });
});
