import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import { assignmentStatusOp, assignOp, showsAssignment, unassignOp } from './projectAssignmentOps';
import { PID, resetAuth, signIn } from './testSupport';
import { makeAssignee, makeTask, UID_A, UID_B } from './testTasks';

// The re-reads that settle an ambiguous assignment write, through the real apiClient (only the network hop is replayed). Judged on the
// WHOLE response: anything that is not exactly the pinned shape throws (no evidence); an exact "Task not found" means the task is gone.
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
beforeEach(() => { routes = {}; original = apiClient.defaults.adapter; apiClient.defaults.adapter = adapter; resetAuth(); signIn('a'); });
afterEach(() => { apiClient.defaults.adapter = original as AxiosAdapter; vi.restoreAllMocks(); });
const session = () => captureSession()!;
const ok = (task: unknown) => ({ status: 200, data: { task } });
const t = (over = {}) => makeTask({ id: TID, ...over });
const b = (status: 'todo' | 'doing' | 'done' = 'todo') => makeAssignee({ userId: UID_B, status, doneAt: status === 'done' ? '2026-11-05T10:00:00.000Z' : null });

describe('showsAssignment', () => {
  it('judges one person, not the task', () => {
    const task = t({ assignees: [b('doing'), makeAssignee({ userId: UID_A, status: 'done', doneAt: '2026-11-05T10:00:00.000Z' })] });
    expect(showsAssignment(task, UID_B, { kind: 'assigned' })).toBe(true);
    expect(showsAssignment(task, UID_B, { kind: 'unassigned' })).toBe(false);
    expect(showsAssignment(task, UID_B, { kind: 'status', status: 'doing' })).toBe(true);
    expect(showsAssignment(task, UID_B, { kind: 'status', status: 'done' })).toBe(false);
    expect(showsAssignment(t(), UID_B, { kind: 'unassigned' })).toBe(true);
    expect(showsAssignment(t(), UID_B, { kind: 'status', status: 'todo' })).toBe(false);
  });
});

describe('the re-read after an unknown assignment write', () => {
  const verify = (kind: 'assign' | 'unassign' | 'status') => {
    const op = kind === 'assign' ? assignOp(PID, TID, UID_B, noop) : kind === 'unassign' ? unassignOp(PID, TID, UID_B, noop) : assignmentStatusOp(PID, TID, UID_B, 'done', noop);
    return op.verify!(session());
  };

  it('applied when the task shows the wanted state, with that task as the value', async () => {
    routes[get] = () => ok(t({ assignees: [b()] }));
    expect(await verify('assign')).toMatchObject({ kind: 'applied' });
    routes[get] = () => ok(t());
    expect(await verify('unassign')).toMatchObject({ kind: 'applied' });
    routes[get] = () => ok(t({ assignees: [b('done')] }));
    expect(await verify('status')).toMatchObject({ kind: 'applied' });
  });
  it('not applied when it shows something else (so a manual retry is offered)', async () => {
    routes[get] = () => ok(t());
    expect(await verify('assign')).toEqual({ kind: 'not-applied' });
    routes[get] = () => ok(t({ assignees: [b()] }));
    expect(await verify('unassign')).toEqual({ kind: 'not-applied' });
    routes[get] = () => ok(t({ assignees: [b('doing')] }));
    expect(await verify('status')).toEqual({ kind: 'not-applied' });
  });
  it('a task that is gone (exact 404) or deleted is not applied; the project being gone is gone', async () => {
    routes[get] = () => ({ status: 404, data: { message: 'Task not found' } });
    expect(await verify('assign')).toEqual({ kind: 'not-applied' });
    routes[get] = () => ok(t({ assignees: [b()], deletedAt: '2026-11-05T00:00:00.000Z', deletedBy: UID_A }));
    expect(await verify('assign')).toEqual({ kind: 'not-applied' });
    routes[get] = () => ({ status: 404, data: { message: 'Project not found' } });
    expect(await verify('assign')).toEqual({ kind: 'gone' });
  });
  it('no evidence at all (network error, odd body, another task) throws, so it stays unresolved', async () => {
    routes[get] = () => 'network';
    await expect(verify('assign')).rejects.toBeTruthy();
    routes[get] = () => ({ status: 200, data: { task: t({ assignees: [b()] }), extra: 1 } });
    await expect(verify('assign')).rejects.toBeTruthy();
    routes[get] = () => ok(t({ id: 'd'.repeat(24), assignees: [b()] }));
    await expect(verify('assign')).rejects.toBeTruthy();
  });
  it('the operation is idempotent (target state, nothing to deduplicate)', () => {
    for (const op of [assignOp(PID, TID, UID_B, noop), unassignOp(PID, TID, UID_B, noop), assignmentStatusOp(PID, TID, UID_B, 'doing', noop)]) expect(op.idempotent).toBe(true);
  });
});
