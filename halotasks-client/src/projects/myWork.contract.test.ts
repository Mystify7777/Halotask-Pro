import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/meWork.json';
import { asMyWork, WORK_ITEM_KEYS, WORK_PRIORITIES, WORK_RESPONSE_KEYS, WORK_RESULT_CAP, WORK_STATUSES } from './myWorkReads';
import { readRefusal } from './projectResponses';
import { projectService } from './projectService';
import { ME_WORK_URL } from './projectUrls';
import { resetAuth, signIn } from './testSupport';
import { day, makeWork, workAnswer } from './testWork';

// The client against the REAL My Work contract (halotasks-server/tests/contracts/meWork.json). The server tests, which run the real
// Express app, prove the server answers exactly that; this file proves the client's production constants ARE that file, the fixtures
// carry exactly its keys, and the real client sends and reads exactly that. Only the network hop is replayed. Not proven here: a round
// trip against a real server and MongoDB (the owner's CI gate).
const contract = canonical as unknown as {
  urls: { work: string };
  operations: { work: { method: string; queryKeys: string[]; bodyKeys: string[] } };
  response: { keys: string[] };
  item: { keys: string[]; statuses: string[]; priorities: string[] };
  bounds: { assignmentReadCap: number; resultCap: number };
  statuses: Record<string, string>;
  queryMessage: string;
};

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
  it('url, method, keys, statuses, priorities, bounds', () => {
    expect(ME_WORK_URL).toBe(contract.urls.work);
    expect(contract.operations.work).toEqual({ method: 'GET', queryKeys: [], bodyKeys: [] });
    expect([...WORK_RESPONSE_KEYS]).toEqual(contract.response.keys);
    expect([...WORK_ITEM_KEYS]).toEqual(contract.item.keys);
    expect([...WORK_STATUSES]).toEqual(contract.item.statuses);
    expect([...WORK_PRIORITIES]).toEqual(contract.item.priorities);
    expect(WORK_RESULT_CAP).toBe(contract.bounds.resultCap);
    expect(contract.bounds.assignmentReadCap).toBe(1000);
  });

  it('every fixture carries exactly the pinned item keys', () => {
    expect(Object.keys(makeWork(1)).sort()).toEqual([...contract.item.keys].sort());
    expect(Object.keys(makeWork(1, { dueDate: day('2026-12-24'), dueTime: '09:00' })).sort()).toEqual([...contract.item.keys].sort());
    expect(Object.keys(workAnswer([]).data).sort()).toEqual([...contract.response.keys].sort());
  });
});

describe('the request the real client sends', () => {
  it('a GET of the canonical path with no query, no body, the bearer of the signed-in session', async () => {
    apiClient.defaults.adapter = replay(200, workAnswer([]).data);
    await projectService.myWork();
    expect(seen.map((c) => c.url)).toEqual([contract.urls.work]);
    expect(seen[0].url).not.toContain('?');
    expect(seen[0].method).toBe('get');
    expect(seen[0].data).toBeUndefined();
    expect(seen[0].params).toBeUndefined();
    expect(String(seen[0].headers.get('Authorization'))).toBe('Bearer t-a');
  });

  it('reads what the contract describes', async () => {
    apiClient.defaults.adapter = replay(200, workAnswer([makeWork(1, { dueDate: day('2026-12-24'), dueTime: '17:30' }), makeWork(2)], true).data);
    const answer = asMyWork(await projectService.myWork());
    expect(answer?.work.map((i) => i.dueDate)).toEqual([day('2026-12-24'), null]);
    expect(answer?.truncated).toBe(true);
  });

  it('the exact route-missing 404 is read as such; the 400 and any other answer are unknown', async () => {
    for (const [status, data, expected] of [
      [404, { message: `Route ${contract.urls.work} not found` }, 'route-missing'],
      [404, { message: 'Route /api/me/other not found' }, 'unknown'],
      [404, { message: 'Project not found' }, 'project-not-found'],
      [400, { message: contract.queryMessage }, 'unknown'],
      [401, { message: 'x' }, 'unknown'],
      [500, { message: 'x' }, 'unknown'],
    ] as const) {
      apiClient.defaults.adapter = replay(status, data);
      const error = await projectService.myWork().catch((e) => e);
      expect(readRefusal(error, ME_WORK_URL)).toBe(expected);
    }
  });
});
