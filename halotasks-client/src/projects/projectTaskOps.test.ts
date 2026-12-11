import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import { createOp, deleteOp, showsFields, statusOp, updateOp } from './projectTaskOps';
import { PID, resetAuth, signIn } from './testSupport';
import { makeClosed, makeTask, openAnswer, UID_A } from './testTasks';

// The re-reads that settle an ambiguous task write, through the real apiClient (only the network hop is replayed). Each is judged on the
// WHOLE response: anything that is not exactly the pinned shape throws (no evidence), an exact "Task not found" is the task being gone.
const TID = 'c'.repeat(24);
const noop = { onDone: () => undefined, onRefused: () => undefined };
let routes: Record<string, () => { status: number; data: unknown } | 'network'> = {};
let original: unknown;
const adapter: AxiosAdapter = async (config) => {
  const key = `${(config.method ?? 'get').toUpperCase()} ${config.url}`;
  const route = routes[key];
  if (!route) throw new Error(`unexpected ${key}`);
  const answer = route();
  if (answer === 'network') throw new AxiosError('Network Error', 'ERR_NETWORK');
  const response = { data: answer.data, status: answer.status, statusText: '', headers: {}, config };
  if (answer.status >= 200 && answer.status < 300) return response;
  throw new AxiosError('failed', 'ERR_BAD_REQUEST', config, {}, response);
};
const get = `GET /api/projects/${PID}/tasks/${TID}`;
const list = `GET /api/projects/${PID}/tasks?status=open`;
beforeEach(() => { routes = {}; original = apiClient.defaults.adapter; apiClient.defaults.adapter = adapter; resetAuth(); signIn('a'); });
afterEach(() => { apiClient.defaults.adapter = original as AxiosAdapter; vi.restoreAllMocks(); });
const session = () => captureSession()!;
const ok = (task: unknown) => ({ status: 200, data: { task } });
const missing = { status: 404, data: { message: 'Task not found' } };
const projectMissing = { status: 404, data: { message: 'Project not found' } };
const t = (over = {}) => makeTask({ id: TID, ...over });

describe('what the sent values must show', () => {
  it('compares only the fields the request names, a day by its first ten characters', () => {
    const task = t({ title: 'A', dueDate: '2026-12-24T00:00:00.000Z', dueTime: '09:00', tags: ['x'] });
    expect(showsFields(task, { title: 'A' })).toBe(true);
    expect(showsFields(task, { title: 'B' })).toBe(false);
    expect(showsFields(task, { dueDate: '2026-12-24', dueTime: '09:00' })).toBe(true);
    expect(showsFields(task, { dueDate: '2026-12-25' })).toBe(false);
    expect(showsFields(task, { dueDate: null })).toBe(false);
    expect(showsFields(t(), { dueDate: null, dueTime: null })).toBe(true);
    expect(showsFields(task, { tags: ['x'] })).toBe(true);
    expect(showsFields(task, { tags: ['x', 'y'] })).toBe(false);
    expect(showsFields(task, {})).toBe(true);
  });
});

describe('an edit, after an unknown outcome', () => {
  const op = () => updateOp(PID, TID, { mutationId: 'n'.repeat(32), title: 'New' }, noop);
  it('is applied when the task shows the new values', async () => {
    routes[get] = () => ok(t({ title: 'New' }));
    expect(await op().verify(session())).toMatchObject({ kind: 'applied', value: { title: 'New' } });
  });
  it('is not applied when it shows the old values, is gone or is deleted, so a retry with the same id is offered', async () => {
    routes[get] = () => ok(t({ title: 'Old' }));
    expect(await op().verify(session())).toEqual({ kind: 'not-applied' });
    routes[get] = () => missing;
    expect(await op().verify(session())).toEqual({ kind: 'not-applied' });
    routes[get] = () => ok(t({ title: 'New', deletedAt: '2026-11-05T00:00:00.000Z', deletedBy: UID_A }));
    expect(await op().verify(session())).toEqual({ kind: 'not-applied' });
  });
  it('is gone when the project is gone', async () => {
    routes[get] = () => projectMissing;
    expect(await op().verify(session())).toEqual({ kind: 'gone' });
  });
  it.each([
    ['a 500', { status: 500, data: { message: 'x' } }],
    ['a 403', { status: 403, data: { message: 'no' } }],
    ['another 404', { status: 404, data: { message: 'nope' } }],
    ['a 200 without exactly {task}', { status: 200, data: { task: t(), extra: 1 } }],
    ['a 200 with an invalid task', { status: 200, data: { task: { id: TID } } }],
    ['a 200 with another task', { status: 200, data: { task: t({ id: 'd'.repeat(24), title: 'New' }) } }],
    ['a 200 with a task of another project', { status: 200, data: { task: t({ projectId: 'f'.repeat(24), title: 'New' }) } }],
  ])('throws, so nothing is believed, for %s', async (_n, answer) => {
    routes[get] = () => answer;
    await expect(op().verify(session())).rejects.toBeDefined();
  });
  it('throws when the re-read cannot be made', async () => {
    routes[get] = () => 'network';
    await expect(op().verify(session())).rejects.toBeDefined();
  });
});

describe('a close or reopen, after an unknown outcome', () => {
  it('is applied only when the task is in the wanted state', async () => {
    const close = statusOp(PID, TID, 'closed', 'x'.repeat(32), noop);
    routes[get] = () => ok(makeClosed({ id: TID }));
    expect(await close.verify(session())).toMatchObject({ kind: 'applied' });
    routes[get] = () => ok(t());
    expect(await close.verify(session())).toEqual({ kind: 'not-applied' });
    const reopen = statusOp(PID, TID, 'open', 'x'.repeat(32), noop);
    expect(await reopen.verify(session())).toMatchObject({ kind: 'applied' });
    routes[get] = () => ok(makeClosed({ id: TID }));
    expect(await reopen.verify(session())).toEqual({ kind: 'not-applied' });
    routes[get] = () => missing;
    expect(await reopen.verify(session())).toEqual({ kind: 'not-applied' });
  });
});

describe('a delete, after an unknown outcome', () => {
  const op = () => deleteOp(PID, TID, 'x'.repeat(32), noop);
  it('is applied when the task is gone from view, or shown as deleted', async () => {
    routes[get] = () => missing;
    expect(await op().verify(session())).toEqual({ kind: 'applied', value: { taskId: TID } });
    routes[get] = () => ok(t({ deletedAt: '2026-11-05T00:00:00.000Z', deletedBy: UID_A }));
    expect(await op().verify(session())).toEqual({ kind: 'applied', value: { taskId: TID } });
  });
  it('is not applied while the task is live', async () => {
    routes[get] = () => ok(t());
    expect(await op().verify(session())).toEqual({ kind: 'not-applied' });
  });
  it('is gone when the project is, and throws on anything unreadable', async () => {
    routes[get] = () => projectMissing;
    expect(await op().verify(session())).toEqual({ kind: 'gone' });
    routes[get] = () => ({ status: 500, data: {} });
    await expect(op().verify(session())).rejects.toBeDefined();
  });
});

describe('a create, after an unknown outcome', () => {
  const body = { mutationId: 'm'.repeat(32), title: 'Same title' };
  it('never claims the task is there, even when an identical task is: only the retry with the same id can settle it', async () => {
    routes[list] = () => openAnswer([t({ title: 'Same title', createdBy: UID_A })]);
    expect(await createOp(PID, body, noop).verify(session())).toEqual({ kind: 'not-applied' });
    routes[list] = () => openAnswer([]);
    expect(await createOp(PID, body, noop).verify(session())).toEqual({ kind: 'not-applied' });
  });
  it('is gone when the project is, and throws when the list cannot be read or is not the pinned list', async () => {
    routes[list] = () => projectMissing;
    expect(await createOp(PID, body, noop).verify(session())).toEqual({ kind: 'gone' });
    routes[list] = () => ({ status: 200, data: { tasks: [{ nope: 1 }], version: 'v' } });
    await expect(createOp(PID, body, noop).verify(session())).rejects.toBeDefined();
    routes[list] = () => ({ status: 500, data: {} });
    await expect(createOp(PID, body, noop).verify(session())).rejects.toBeDefined();
  });
});

describe('every write is idempotent by its mutation id', () => {
  it('so a retry is offered', () => {
    expect(createOp(PID, { mutationId: 'm'.repeat(32), title: 'T' }, noop).idempotent).toBe(true);
    expect(updateOp(PID, TID, { mutationId: 'm'.repeat(32), title: 'T' }, noop).idempotent).toBe(true);
    expect(statusOp(PID, TID, 'closed', 'm'.repeat(32), noop).idempotent).toBe(true);
    expect(deleteOp(PID, TID, 'm'.repeat(32), noop).idempotent).toBe(true);
  });
});
