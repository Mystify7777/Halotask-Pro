import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/projectTasks.json';
import { ASSIGNEE_LIMIT_REACHED, ASSIGNEE_NOT_A_MEMBER, ASSIGNEE_NOT_FOUND, ASSIGNMENT_PINS } from './assignmentResponses';
import { assignmentStatusOp, assignOp, unassignOp } from './projectAssignmentOps';
import { projectService } from './projectService';
import { assigneeUrl } from './projectUrls';
import { TASK_LIMITS } from './projectTaskReads';
import { PID, resetAuth, signIn } from './testSupport';
import { makeAssignee, makeClosed, makeTask, UID_A, UID_B } from './testTasks';

// The assignment writes against the real contract (halotasks-server/tests/contracts/projectTasks.json): the production constants ARE
// that file, the real client sends exactly what it pins (no body for PUT and DELETE, only {status} for PATCH), and reads each pinned
// answer the way the page needs. Only the network hop is replayed; the real server and MongoDB are the owner's CI gate.
const contract = canonical as unknown as {
  urls: Record<string, string>;
  operations: Record<string, { method: string; bodyKeys: string[]; required?: string[] }>;
  task: { assigneeStatuses: string[]; assigneeKeys: string[] };
  limits: Record<string, number>;
  responses: Record<string, any>;
};
const r = contract.responses;
const TID = 'c'.repeat(24);
const fill = (template: string) => template.replace('{projectId}', encodeURIComponent(PID)).replace('{taskId}', TID).replace('{userId}', UID_B);

let seen: InternalAxiosRequestConfig[] = [];
const replay = (status: number, data: unknown): AxiosAdapter => async (config) => {
  seen.push(config);
  const response = { data, status, statusText: '', headers: {}, config };
  if (status >= 200 && status < 300) return response;
  throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
};
let original: unknown;
beforeEach(() => { seen = []; original = apiClient.defaults.adapter; resetAuth(); signIn('a'); });
afterEach(() => { apiClient.defaults.adapter = original as AxiosAdapter; });
const session = () => captureSession()!;

describe('the production constants are the canonical contract', () => {
  it('refusal bodies, the assignee limit, statuses and keys', () => {
    expect(ASSIGNEE_NOT_A_MEMBER).toEqual(r.assigneeNotAMember.body);
    expect(ASSIGNEE_LIMIT_REACHED).toEqual(r.assigneeLimitReached.body);
    expect(ASSIGNEE_NOT_FOUND).toEqual(r.assigneeNotFound.body);
    expect(ASSIGNMENT_PINS.find((pin) => pin.reason === 'assignee-not-member')?.status).toBe(r.assigneeNotAMember.status);
    expect(ASSIGNMENT_PINS.find((pin) => pin.reason === 'assignee-limit')?.status).toBe(r.assigneeLimitReached.status);
    expect(ASSIGNMENT_PINS.find((pin) => pin.reason === 'assignee-not-found')?.status).toBe(r.assigneeNotFound.status);
    expect(TASK_LIMITS.maxActiveAssignees).toBe(contract.limits.maxActiveAssignees);
    expect(r.assignmentChanged.status).toBe(200);
    expect(r.assignmentChanged.bodyKeys).toEqual(['task']);
  });
});

describe('the requests the real client sends', () => {
  it.each([
    ['assign', () => projectService.assignmentPut(PID, TID, UID_B, session()), 'PUT'],
    ['unassign', () => projectService.assignmentDelete(PID, TID, UID_B, session()), 'DELETE'],
  ])('%s: the canonical method and path, and NO body', async (op, send, method) => {
    apiClient.defaults.adapter = replay(200, { task: makeTask() });
    await send();
    const [config] = seen;
    expect(contract.operations[op].method).toBe(method);
    expect(contract.operations[op].bodyKeys).toEqual([]);
    expect(config.method?.toUpperCase()).toBe(method);
    expect(config.url).toBe(assigneeUrl(PID, TID, UID_B));
    expect(config.url).toBe(fill(contract.urls[op]));
    expect(config.data).toBeUndefined();
    expect(String(config.headers.get('Authorization'))).toBe('Bearer t-a');
    expect(seen).toHaveLength(1);
  });

  it.each(['todo', 'doing', 'done'] as const)('assignmentStatus %s: PATCH with exactly {status}', async (status) => {
    apiClient.defaults.adapter = replay(200, { task: makeTask() });
    await projectService.assignmentStatus(PID, TID, UID_B, status, session());
    const [config] = seen;
    expect(config.method?.toUpperCase()).toBe(contract.operations.assignmentStatus.method);
    expect(config.url).toBe(fill(contract.urls.assignmentStatus));
    expect(JSON.parse(String(config.data))).toEqual({ status });
    expect(Object.keys(JSON.parse(String(config.data)))).toEqual(contract.operations.assignmentStatus.bodyKeys);
    expect(contract.task.assigneeStatuses).toContain(status);
  });

  it('a user id is sent encoded in the path', async () => {
    apiClient.defaults.adapter = replay(200, { task: makeTask() });
    await projectService.assignmentPut(PID, TID, 'a/b', session());
    expect(seen[0].url).toBe(`/api/projects/${PID}/tasks/${TID}/assignees/a%2Fb`);
  });
});

describe('what the real operations make of each pinned answer', () => {
  const noop = { onDone: () => undefined, onRefused: () => undefined };
  type Kind = 'assign' | 'unassign' | 'status';
  const run = async (status: number, data: unknown, kind: Kind) => {
    apiClient.defaults.adapter = replay(status, data);
    const operation = kind === 'assign' ? assignOp(PID, TID, UID_B, noop) : kind === 'unassign' ? unassignOp(PID, TID, UID_B, noop) : assignmentStatusOp(PID, TID, UID_B, 'done', noop);
    try {
      return operation.interpret(await operation.send(session()));
    } catch (error) {
      return operation.interpret({ error });
    }
  };
  const t = (over = {}) => makeTask({ id: TID, ...over });
  const done = makeAssignee({ userId: UID_B, status: 'done', doneAt: '2026-11-05T10:00:00.000Z' });

  it('a 200 with exactly the task is done only when it shows the wanted state for that person', async () => {
    expect(await run(200, { task: t({ assignees: [makeAssignee({ userId: UID_B })] }) }, 'assign')).toMatchObject({ kind: 'done' });
    expect(await run(200, { task: t() }, 'assign')).toMatchObject({ kind: 'unresolved' });
    expect(await run(200, { task: t() }, 'unassign')).toMatchObject({ kind: 'done' });
    expect(await run(200, { task: t({ assignees: [makeAssignee({ userId: UID_B })] }) }, 'unassign')).toMatchObject({ kind: 'unresolved' });
    expect(await run(200, { task: t({ assignees: [done] }) }, 'status')).toMatchObject({ kind: 'done' });
    expect(await run(200, { task: t({ assignees: [makeAssignee({ userId: UID_B, status: 'doing' })] }) }, 'status')).toMatchObject({ kind: 'unresolved' });
  });
  it('a closed task is a valid answer (the server allows assignment status on a closed task)', async () => {
    expect(await run(200, { task: makeClosed({ id: TID, assignees: [done] }) }, 'status')).toMatchObject({ kind: 'done' });
  });
  it('another task, an extra key or a deleted task is unresolved', async () => {
    expect(await run(200, { task: t({ id: 'd'.repeat(24), assignees: [done] }) }, 'status')).toMatchObject({ kind: 'unresolved' });
    expect(await run(200, { task: t({ assignees: [done] }), extra: 1 }, 'status')).toMatchObject({ kind: 'unresolved' });
    expect(await run(200, { task: t({ assignees: [done], deletedAt: '2026-11-05T00:00:00.000Z', deletedBy: UID_A }) }, 'status')).toMatchObject({ kind: 'unresolved' });
  });
  it.each([
    ['assigneeNotAMember', r.assigneeNotAMember, 'assignee-not-member'],
    ['assigneeLimitReached', r.assigneeLimitReached, 'assignee-limit'],
    ['assigneeNotFound', r.assigneeNotFound, 'assignee-not-found'],
    ['notFound', r.notFound, 'task-not-found'],
    ['forbidden', r.forbidden, 'forbidden'],
    ['archived', r.archived, 'archived'],
    ['busy', r.busy, 'busy'],
  ])('%s is a refusal', async (_n, spec, reason) => {
    expect(await run(spec.status, spec.body, 'assign')).toMatchObject({ kind: 'refused', reason });
  });
  it('the project being gone is gone; the limiter is a refusal', async () => {
    expect(await run(r.projectNotFound.status, r.projectNotFound.body, 'assign')).toMatchObject({ kind: 'gone' });
    expect(await run(r.limited.status, { message: 'Too many requests. Please try again later.' }, 'assign')).toMatchObject({ kind: 'refused', reason: 'rate-limited' });
  });
  it.each([
    ['a different message', 400, { code: 'ASSIGNEE_NOT_A_MEMBER', message: 'x' }],
    ['a missing code', 400, { message: ASSIGNEE_NOT_A_MEMBER.message }],
    ['an extra key', 409, { ...ASSIGNEE_LIMIT_REACHED, extra: 1 }],
    ['the right body on the wrong status', 409, ASSIGNEE_NOT_A_MEMBER],
    ['a bare 500', 500, { message: 'boom' }],
    ['a bare 400', 400, { message: 'Only status can be sent' }],
  ])('%s is NOT proof of a refusal: unresolved', async (_n, status, data) => {
    expect(await run(status, data, 'assign')).toMatchObject({ kind: 'unresolved' });
  });
});
