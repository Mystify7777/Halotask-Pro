import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/projectTasks.json';
import { PROJECT_NOT_FOUND, readRefusal, routeMissingMessage } from './projectResponses';
import { projectService } from './projectService';
import { ASSIGNEE_KEYS, ASSIGNEE_STATUSES, asClosedPage, asOpenTaskList, isUnchanged, PRIORITIES, TASK_KEYS, TASK_LIMITS, TASK_NOT_FOUND, VERSION_PATTERN } from './projectTaskReads';
import { CLOSED_PAGE_SIZE, tasksClosedUrl, tasksKnownUrl, tasksOpenUrl } from './projectUrls';
import { PID, resetAuth, signIn } from './testSupport';
import { closedAnswer, makeAssignee, makeClosed, makeTask, openAnswer, taskId } from './testTasks';

// The client against the REAL task contract (halotasks-server/tests/contracts/projectTasks.json). The server tests, which run the real
// Express app, prove the server answers exactly that; this file proves (1) the client's production constants ARE that file, so a test
// is never stricter than production, (2) the fixtures every client test uses have exactly the pinned keys, and (3) the real client
// (apiClient, projectService, the readers) sends and reads exactly that. Only the network hop is replayed. Not proven here: a round trip
// against a real server and MongoDB (the owner's CI gate).
const contract = canonical as unknown as {
  urls: Record<string, string>;
  operations: Record<string, { method: string; queryKeys?: string[]; bodyKeys: string[] }>;
  task: { keys: string[]; statuses: string[]; assigneeKeys: string[]; assigneeStatuses: string[]; priorities: string[] };
  limits: Record<string, number>;
  versionPattern: string;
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

describe('the production constants are the canonical contract', () => {
  it('keys, statuses, priorities, limits, version pattern and bodies', () => {
    expect([...TASK_KEYS]).toEqual(contract.task.keys);
    expect([...ASSIGNEE_KEYS]).toEqual(contract.task.assigneeKeys);
    expect([...ASSIGNEE_STATUSES]).toEqual(contract.task.assigneeStatuses);
    expect([...PRIORITIES]).toEqual(contract.task.priorities);
    expect(TASK_LIMITS.maxOpenTasks).toBe(contract.limits.maxOpenTasks);
    expect(TASK_LIMITS.maxActiveAssignees).toBe(contract.limits.maxActiveAssignees);
    expect(TASK_LIMITS.titleMaxLength).toBe(contract.limits.titleMaxLength);
    expect(TASK_LIMITS.descriptionMaxLength).toBe(contract.limits.descriptionMaxLength);
    expect(TASK_LIMITS.tagsMaxCount).toBe(contract.limits.tagsMaxCount);
    expect(TASK_LIMITS.tagMaxLength).toBe(contract.limits.tagMaxLength);
    expect(TASK_LIMITS.defaultPageSize).toBe(contract.limits.defaultPageSize);
    expect(TASK_LIMITS.maxPageSize).toBe(contract.limits.maxPageSize);
    expect(CLOSED_PAGE_SIZE).toBe(contract.limits.maxPageSize);
    expect(VERSION_PATTERN.source).toBe(contract.versionPattern);
    expect(TASK_NOT_FOUND).toEqual(r.notFound.body);
    expect(PROJECT_NOT_FOUND).toEqual(r.projectNotFound.body);
    expect(r.openList.bodyKeys).toEqual(['tasks', 'version']);
    expect(r.unchanged.bodyKeys).toEqual(['unchanged', 'version']);
    expect(r.pagedList.bodyKeys).toEqual(['hasMore', 'limit', 'page', 'tasks', 'total']);
  });

  it('the fixtures every test uses carry exactly the pinned keys', () => {
    expect(Object.keys(makeTask()).sort()).toEqual([...contract.task.keys].sort());
    expect(Object.keys(makeClosed()).sort()).toEqual([...contract.task.keys].sort());
    expect(Object.keys(makeAssignee()).sort()).toEqual([...contract.task.assigneeKeys].sort());
  });

  it('the list urls are the canonical template, and the list takes only the pinned query keys', () => {
    const base = fill(contract.urls.list);
    expect(tasksOpenUrl(PID)).toBe(`${base}?status=open`);
    expect(tasksKnownUrl(PID, 'v1')).toBe(`${base}?status=open&known=v1`);
    expect(tasksClosedUrl(PID, 2)).toBe(`${base}?status=closed&page=2&limit=${CLOSED_PAGE_SIZE}`);
    const keys = [tasksOpenUrl(PID), tasksKnownUrl(PID, 'v1'), tasksClosedUrl(PID, 1)].flatMap((url) => [...new URL(url, 'http://x').searchParams.keys()]);
    for (const key of keys) expect(contract.operations.list.queryKeys).toContain(key);
    expect(contract.operations.list.method).toBe('GET');
  });

  it('the route-missing 404 is the only 404 that is not the pinned task or project answer', () => {
    expect(routeMissingMessage(tasksOpenUrl(PID))).toBe(`Route ${fill(contract.urls.list)}?status=open not found`);
  });
});

describe('the requests the real client sends', () => {
  it.each([
    ['tasksOpen', () => projectService.tasksOpen(PID), openAnswer([makeTask()]), tasksOpenUrl(PID)],
    ['tasksKnown', () => projectService.tasksKnown(PID, 'v1'), { status: 200, data: { unchanged: true, version: 'v1' } }, tasksKnownUrl(PID, 'v1')],
    ['tasksClosed', () => projectService.tasksClosed(PID, 2), closedAnswer([makeClosed()], 2), tasksClosedUrl(PID, 2)],
  ])('%s: a GET of the canonical path, no body, the bearer of the signed-in session', async (_name, send, answer, url) => {
    apiClient.defaults.adapter = replay(answer.status, answer.data);
    await send();
    const [config] = seen;
    expect(config.method).toBe('get');
    expect(config.url).toBe(url);
    expect(config.data).toBeUndefined();
    expect(config.params).toBeUndefined();
    expect(String(config.headers.get('Authorization'))).toBe('Bearer t-a');
    expect(seen).toHaveLength(1);
  });

  it('only GET is ever sent by the read side', async () => {
    apiClient.defaults.adapter = replay(200, openAnswer([]).data);
    await projectService.tasksOpen(PID);
    await projectService.tasksKnown(PID, 'v');
    await projectService.tasksClosed(PID, 1);
    expect(seen.map((c) => c.method)).toEqual(['get', 'get', 'get']);
  });
});

describe('what the real client reads from the answers the contract pins', () => {
  it('the open list, with every assignment status, a due day and a floating time', async () => {
    const tasks = [
      makeTask({ id: taskId(2), dueDate: '2026-12-24T00:00:00.000Z', dueTime: '17:30', assignees: contract.task.assigneeStatuses.map((status, i) => makeAssignee({ userId: taskId(100 + i), status: status as 'todo', doneAt: status === 'done' ? '2026-11-05T00:00:00.000Z' : null })) }),
      makeTask({ id: taskId(1) }),
    ];
    apiClient.defaults.adapter = replay(200, { tasks, version: '2.1.2.0.3.0' });
    expect(asOpenTaskList(await projectService.tasksOpen(PID), PID)).toEqual({ tasks, version: '2.1.2.0.3.0' });
  });

  it('"unchanged" carries the version that was sent', async () => {
    apiClient.defaults.adapter = replay(200, { unchanged: true, version: '2.1.2.0.3.0' });
    expect(isUnchanged(await projectService.tasksKnown(PID, '2.1.2.0.3.0'), '2.1.2.0.3.0')).toBe(true);
  });

  it('a closed page', async () => {
    apiClient.defaults.adapter = replay(200, { tasks: [makeClosed()], page: 1, limit: 200, total: 1, hasMore: false });
    expect(asClosedPage(await projectService.tasksClosed(PID, 1), PID, 1)?.tasks).toEqual([makeClosed()]);
  });

  it.each([
    ['projectNotFound', r.projectNotFound, 'project-not-found'],
    ['forbidden', r.forbidden, 'unknown'],
    ['notFound ("Task not found" is not "Project not found")', r.notFound, 'unknown'],
    ['limited', { status: r.limited.status, body: { message: 'Too many requests. Please try again later.' } }, 'unknown'],
  ])('a failed read, %s, means %s', async (_name, spec, meaning) => {
    apiClient.defaults.adapter = replay(spec.status, spec.body);
    const error = await projectService.tasksOpen(PID).catch((e) => e);
    expect(readRefusal(error, tasksOpenUrl(PID))).toBe(meaning);
  });

  it('the route-missing 404 for the exact url sent is "projects are off"; for another url it is unknown', async () => {
    apiClient.defaults.adapter = replay(404, { message: routeMissingMessage(tasksOpenUrl(PID)) });
    const error = await projectService.tasksOpen(PID).catch((e) => e);
    expect(readRefusal(error, tasksOpenUrl(PID))).toBe('route-missing');
    expect(readRefusal(error, tasksKnownUrl(PID, 'v1'))).toBe('unknown');
  });
});
