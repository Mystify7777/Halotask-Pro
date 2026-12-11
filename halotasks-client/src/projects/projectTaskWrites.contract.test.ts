import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/projectTasks.json';
import { PROJECT_FORBIDDEN, PROJECT_ARCHIVED, PROJECT_NOT_FOUND, answerOf } from './projectResponses';
import { createOp, deleteOp, statusOp, updateOp } from './projectTaskOps';
import { projectService } from './projectService';
import { taskUrl, tasksCreateUrl } from './projectUrls';
import {
  asConflict, classifyTaskWriteError, MUTATION_ID_PATTERN, MUTATION_ID_REUSED, TASK_BUSY, TASK_DUE_DATE_REMOVED, TASK_FIELD_CONFLICT, TASK_LIMIT_REACHED,
  CONFLICT_FIELDS, CONFLICT_KEYS, TASK_VALIDATION_MESSAGES,
} from './taskWriteResponses';
import { PID, resetAuth, signIn } from './testSupport';
import { makeAssignee, makeClosed, makeTask, UID_A } from './testTasks';
import { captureSession } from '../services/api';

// The task WRITES against the real contract (halotasks-server/tests/contracts/projectTasks.json): the production constants ARE that
// file, the real client sends exactly what it pins, and reads each pinned answer the way the page needs. Only the network hop is
// replayed; a round trip against the real server and MongoDB is the owner's CI gate.
const contract = canonical as unknown as {
  urls: Record<string, string>;
  operations: Record<string, { method: string; bodyKeys: string[]; required?: string[]; baseKeys?: string[] }>;
  mutationId: Record<string, unknown>;
  responses: Record<string, any>;
};
const r = contract.responses;
const TID = 'c'.repeat(24);
const fill = (template: string) => template.replace('{projectId}', encodeURIComponent(PID)).replace('{taskId}', TID);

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
  it('mutation id pattern, error pins, conflict keys and codes', () => {
    expect(MUTATION_ID_PATTERN.source).toBe(String(contract.mutationId.pattern));
    expect(TASK_LIMIT_REACHED).toEqual(r.limitReached.body);
    expect(MUTATION_ID_REUSED).toEqual(r.mutationIdReused.body);
    expect(TASK_BUSY).toEqual(r.busy.body);
    expect(TASK_DUE_DATE_REMOVED.code).toBe(r.dueDateRemoved.code);
    expect(TASK_FIELD_CONFLICT).toEqual({ code: r.fieldConflict.code, message: r.fieldConflict.message });
    expect([...CONFLICT_KEYS]).toEqual([...r.fieldConflict.bodyKeys]);
    expect([...CONFLICT_FIELDS]).toEqual([...r.fieldConflict.conflictKeys]);
    expect(PROJECT_FORBIDDEN).toEqual(r.forbidden.body);
    expect(PROJECT_ARCHIVED).toEqual(r.archived.body);
    expect(PROJECT_NOT_FOUND).toEqual(r.projectNotFound.body);
    expect(r.invalid.bodyKeys).toEqual(['message']);
    expect(r.limited.status).toBe(429);
  });
  it('every validation message the client recognises is plain text of the server, none is empty', () => {
    expect(TASK_VALIDATION_MESSAGES.every((m) => m.length > 0)).toBe(true);
    expect(new Set(TASK_VALIDATION_MESSAGES).size).toBe(TASK_VALIDATION_MESSAGES.length);
  });
});

describe('the requests the real client sends', () => {
  const create = { mutationId: 'm'.repeat(32), title: 'T', description: 'd', priority: 'high' as const, tags: ['a'], dueDate: '2026-12-24', dueTime: '17:30' };
  const update = { mutationId: 'n'.repeat(32), title: 'T2', base: { title: 'T' } };

  it.each([
    ['create', () => projectService.taskCreate(PID, create, session()), tasksCreateUrl(PID), 'create', create],
    ['update', () => projectService.taskUpdate(PID, TID, update, session()), taskUrl(PID, TID), 'update', update],
    ['close', () => projectService.taskClose(PID, TID, 'x'.repeat(32), session()), taskUrl(PID, TID, '/close'), 'close', { mutationId: 'x'.repeat(32) }],
    ['reopen', () => projectService.taskReopen(PID, TID, 'x'.repeat(32), session()), taskUrl(PID, TID, '/reopen'), 'reopen', { mutationId: 'x'.repeat(32) }],
    ['delete', () => projectService.taskDelete(PID, TID, 'x'.repeat(32), session()), taskUrl(PID, TID, '/delete'), 'delete', { mutationId: 'x'.repeat(32) }],
  ])('%s: the canonical method and path, only pinned body keys, the pinned required keys, the bearer', async (_n, send, url, op, body) => {
    apiClient.defaults.adapter = replay(200, { task: makeTask() });
    await send();
    const [config] = seen;
    expect(config.method?.toUpperCase()).toBe(contract.operations[op].method);
    expect(config.url).toBe(url);
    expect(config.url).toBe(fill(contract.urls[op]));
    const sent = JSON.parse(String(config.data));
    expect(sent).toEqual(body);
    for (const key of Object.keys(sent)) expect(contract.operations[op].bodyKeys).toContain(key);
    for (const key of contract.operations[op].required ?? []) expect(sent).toHaveProperty(key);
    expect(MUTATION_ID_PATTERN.test(sent.mutationId)).toBe(true);
    for (const key of Object.keys(sent.base ?? {})) expect(contract.operations[op].baseKeys).toContain(key);
    expect(String(config.headers.get('Authorization'))).toBe('Bearer t-a');
    expect(seen).toHaveLength(1);
  });

  it('a read of one task is a GET with no body', async () => {
    apiClient.defaults.adapter = replay(200, { task: makeTask() });
    await projectService.taskAnswer(PID, TID, session());
    expect(seen[0].method).toBe('get');
    expect(seen[0].url).toBe(fill(contract.urls.get));
    expect(seen[0].data).toBeUndefined();
  });
});

describe('what the real operations make of each pinned answer', () => {
  const noop = { onDone: () => undefined, onRefused: () => undefined };
  const body = { mutationId: 'm'.repeat(32), title: 'T' };
  const run = async (status: number, data: unknown, op: 'create' | 'update' | 'close' | 'delete') => {
    apiClient.defaults.adapter = replay(status, data);
    const operation =
      op === 'create' ? createOp(PID, body, noop)
      : op === 'update' ? updateOp(PID, TID, { mutationId: 'n'.repeat(32), title: 'T' }, noop)
      : op === 'close' ? statusOp(PID, TID, 'closed', 'x'.repeat(32), noop)
      : deleteOp(PID, TID, 'x'.repeat(32), noop);
    try {
      return operation.interpret(await operation.send(session()));
    } catch (error) {
      return operation.interpret({ error });
    }
  };
  const t = (over = {}) => makeTask({ id: TID, title: 'T', ...over });

  it('created 201 and replayed 200 are done, for the created task', async () => {
    expect(await run(r.created.status, { task: t() }, 'create')).toMatchObject({ kind: 'done' });
    expect(await run(r.replayed.status, { task: t() }, 'create')).toMatchObject({ kind: 'done' });
  });
  it('a 200 with the task is done for an edit that shows the sent values, a close that is closed, a delete that is deleted', async () => {
    expect(await run(r.task.status, { task: t() }, 'update')).toMatchObject({ kind: 'done' });
    expect(await run(r.task.status, { task: makeClosed({ id: TID }) }, 'close')).toMatchObject({ kind: 'done' });
    expect(await run(r.task.status, { task: t({ deletedAt: '2026-11-05T00:00:00.000Z', deletedBy: UID_A }) }, 'delete')).toMatchObject({ kind: 'done' });
  });
  it.each([
    ['notFound', r.notFound, 'refused', 'task-not-found'],
    ['forbidden', r.forbidden, 'refused', 'forbidden'],
    ['archived', r.archived, 'refused', 'archived'],
    ['limitReached', r.limitReached, 'refused', 'task-limit'],
    ['mutationIdReused', r.mutationIdReused, 'refused', 'mutation-id-reused'],
    ['busy', r.busy, 'refused', 'busy'],
    ['projectNotFound', r.projectNotFound, 'gone', undefined],
  ])('%s is %s', async (_n, spec, kind, reason) => {
    const result = await run(spec.status, spec.body, 'update');
    expect(result).toMatchObject(reason ? { kind, reason } : { kind });
  });
  it('the due-date-removed 409 is a refusal', async () => {
    expect(await run(409, TASK_DUE_DATE_REMOVED, 'update')).toMatchObject({ kind: 'refused', reason: 'due-date-removed' });
  });
  it('the limiter 429 is a refusal', async () => {
    expect(await run(r.limited.status, { message: 'Too many requests. Please try again later.' }, 'create')).toMatchObject({ kind: 'refused', reason: 'rate-limited' });
  });
  it('the field conflict is a refusal that carries the task as it is now', async () => {
    const current = t({ title: 'Theirs' });
    const answer = { code: r.fieldConflict.code, message: r.fieldConflict.message, conflicts: [{ field: 'title', base: 'Old', current: 'Theirs', requested: 'T' }], task: current };
    expect(asConflict({ status: 409, data: answer }, PID)).toMatchObject({ conflicts: [{ field: 'title' }], task: { title: 'Theirs' } });
    expect(await run(409, answer, 'update')).toMatchObject({ kind: 'refused', reason: 'conflict' });
  });
  it('a 400 of the pinned shape and a known message is a refusal; an unknown message is unresolved', async () => {
    expect(classifyTaskWriteError(Object.assign(new AxiosError('x', 'ERR_BAD_REQUEST', undefined, {}, { status: 400, data: { message: 'title is required' }, statusText: '', headers: {}, config: {} as never }), {}), 'u')).toMatchObject({ kind: 'refused', reason: 'invalid' });
    const unknown = new AxiosError('x', 'ERR_BAD_REQUEST', undefined, {}, { status: 400, data: { message: 'something else' }, statusText: '', headers: {}, config: {} as never });
    expect(classifyTaskWriteError(unknown, 'u')).toEqual({ kind: 'unresolved' });
    expect(answerOf(unknown)?.status).toBe(400);
  });
  it.each([
    ['a 5xx', 500, { message: 'x' }],
    ['another 404 body', 404, { message: 'Route nope not found' }],
    ['another 409 body', 409, { code: 'SOMETHING', message: 'x' }],
    ['a 503 with another body', 503, { message: 'down' }],
    ['a 403 with another body', 403, { message: 'no' }],
  ])('%s is unresolved: nothing is proven', async (_n, status, data) => {
    expect(await run(status, data, 'close')).toEqual({ kind: 'unresolved' });
  });
  it('a 2xx that is not exactly the pinned task is unresolved', async () => {
    expect(await run(200, { task: t(), extra: 1 }, 'update')).toEqual({ kind: 'unresolved' });
    expect(await run(200, { task: { ...t(), extra: 1 } }, 'update')).toEqual({ kind: 'unresolved' });
    expect(await run(200, { task: t({ projectId: 'f'.repeat(24) }) }, 'update')).toEqual({ kind: 'unresolved' });
    expect(await run(200, { task: t({ id: 'e'.repeat(24) }) }, 'update')).toEqual({ kind: 'unresolved' });
    expect(await run(200, {}, 'update')).toEqual({ kind: 'unresolved' });
    expect(await run(204, undefined, 'update')).toEqual({ kind: 'unresolved' });
  });
  it('an edit answer that does not show the sent values is unresolved', async () => {
    expect(await run(200, { task: t({ title: 'Other' }) }, 'update')).toEqual({ kind: 'unresolved' });
  });
  it('a close answered with an open task, a delete answered with a live task, a create answered closed or assigned: unresolved', async () => {
    expect(await run(200, { task: t() }, 'close')).toEqual({ kind: 'unresolved' });
    expect(await run(200, { task: t() }, 'delete')).toEqual({ kind: 'unresolved' });
    expect(await run(201, { task: makeClosed({ title: 'T' }) }, 'create')).toEqual({ kind: 'unresolved' });
    expect(await run(201, { task: t({ assignees: [makeAssignee()] }) }, 'create')).toEqual({ kind: 'unresolved' });
  });
  it('no answer at all (a network failure) is unresolved', async () => {
    apiClient.defaults.adapter = (async () => { throw new AxiosError('Network Error', 'ERR_NETWORK'); }) as AxiosAdapter;
    const op = createOp(PID, body, noop);
    expect(op.interpret({ error: await op.send(session()).catch((e) => e) })).toEqual({ kind: 'unresolved' });
  });
});
