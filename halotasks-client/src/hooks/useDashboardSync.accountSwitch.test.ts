import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Account A -> sign out -> account B, through the real dashboard hooks and the real offline layer (fake-indexeddb); only the
// task service is replaced. Nothing of A's task list may be shown to B or stored for B, including an answer that arrives late.
const getTasks = vi.hoisted(() => vi.fn());
vi.mock('../services/taskService', () => ({ taskService: { getTasks, createTask: vi.fn(), updateTask: vi.fn(), deleteTask: vi.fn(), syncBatch: vi.fn() } }));
vi.mock('../offline/history', () => ({ updateTodaySnapshot: vi.fn(async () => undefined) }));

import { useDashboardSync } from './useDashboardSync';
import { useDashboardTasks } from './useDashboardTasks';
import { getCachedTasks, setCachedTasks } from '../offline/cache';
import { resetSyncQueueState } from '../offline/syncQueue';
import { useAuthStore } from '../store/authStore';
import { makeTask } from '../test/taskFactory';
import type { Task } from '../types/task';

const session = (id: string) => ({ token: `t-${id}`, user: { id, name: id, email: `${id}@x.test` } });
const signIn = (id: string) => act(() => useAuthStore.getState().setAuth(session(id)));
const signOut = () => act(() => useAuthStore.getState().clearAuth());
const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
const names = async () => (await getCachedTasks()).map((t) => t.title);

const mountSync = (isOnline: boolean) => {
  const setTasks = vi.fn();
  const view = renderHook(() =>
    useDashboardSync({ isOnline, setLoadingTasks: vi.fn(), setStatusError: vi.fn(), setStatusInfo: vi.fn(), setTasks }),
  );
  const shown = () => setTasks.mock.calls.flatMap((call) => (call[0] as Task[]).map((t) => t.title));
  return { ...view, shown, setTasks };
};

beforeEach(async () => {
  resetSyncQueueState();
  getTasks.mockReset();
  getTasks.mockResolvedValue({ tasks: [], page: 1, limit: 0, hasMore: false });
  useAuthStore.setState({ token: null, user: null, sessionGeneration: 0 });
  signIn('a');
  await setCachedTasks([]);
  signOut();
});

describe('the personal task list across accounts', () => {
  it('B, offline, is shown nothing of what A left on the device', async () => {
    signIn('a');
    await setCachedTasks([makeTask({ _id: 'a1', title: 'secret of A' })]);
    signOut();
    signIn('b');
    const view = mountSync(false);
    await tick();
    expect(view.shown()).toEqual([]);
    view.unmount();
  });

  it('A still gets its own list back, offline, after signing in again', async () => {
    signIn('a');
    await setCachedTasks([makeTask({ _id: 'a1', title: 'secret of A' })]);
    signOut();
    signIn('a');
    const view = mountSync(false);
    await tick();
    expect(view.shown()).toEqual(['secret of A']);
    view.unmount();
  });

  it('a list that was requested for A and arrives after B signed in is neither stored nor shown', async () => {
    signIn('a');
    let release!: (value: unknown) => void;
    getTasks.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const a = mountSync(true);
    await tick();
    a.unmount();
    signOut();
    signIn('b');
    await setCachedTasks([makeTask({ _id: 'b1', title: 'B task' })]);
    release({ tasks: [makeTask({ _id: 'a2', title: 'late for A' })], page: 1, limit: 1, hasMore: false });
    await tick();
    expect(await names()).toEqual(['B task']);
    expect(a.shown()).not.toContain('late for A');
  });

  it('the same holds when the page stays mounted across the switch', async () => {
    signIn('a');
    let release!: (value: unknown) => void;
    getTasks.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const a = mountSync(true);
    await tick();
    signOut();
    signIn('b');
    await setCachedTasks([makeTask({ _id: 'b1', title: 'B task' })]);
    release({ tasks: [makeTask({ _id: 'a2', title: 'late for A' })], page: 1, limit: 1, hasMore: false });
    await tick();
    expect(await names()).toEqual(['B task']);
    expect(a.shown()).not.toContain('late for A');
    a.unmount();
  });

  it('a list answered for A whose store finishes after B signed in is not shown, even though the store itself was refused', async () => {
    signIn('a');
    await setCachedTasks([makeTask({ _id: 's1', title: 'A task' })]);
    const { withStoreLock } = await import('../offline/storeLock');
    let freeLock!: () => void;
    const held = withStoreLock(() => new Promise<void>((resolve) => (freeLock = resolve)));
    getTasks.mockResolvedValueOnce({ tasks: [makeTask({ _id: 'a2', title: 'late for A' })], page: 1, limit: 1, hasMore: false });
    const a = mountSync(true);
    await tick();
    signOut();
    signIn('b');
    freeLock();
    await held;
    await tick();
    expect(a.shown()).not.toContain('late for A');
    expect(await names()).toEqual([]);
    a.unmount();
  });
});

describe('work begun on the dashboard that outlives its account', () => {
  const mountTasks = (setTasks: (value: unknown) => void = vi.fn()) => {
    const bridge = { refreshPendingQueueCount: vi.fn(async () => 0), requestSync: vi.fn() };
    return renderHook(() => useDashboardTasks({
      tasks: [], setTasks: setTasks as never, isOnline: true, syncBridgeRef: { current: bridge }, previewGrowthForCompletion: vi.fn(), setStatusError: vi.fn(), setStatusInfo: vi.fn(),
    }));
  };

  it('a store by persistTasks (a sync adoption, AI creation) after the account changed is dropped', async () => {
    signIn('a');
    const a = mountTasks();
    signOut();
    signIn('b');
    await setCachedTasks([makeTask({ _id: 'b1', title: 'B task' })]);
    await act(async () => { a.result.current.persistTasks((current) => [...current, makeTask({ _id: 'a9', title: 'late for A' })]); });
    await tick();
    expect(await names()).toEqual(['B task']);
    a.unmount();
  });

  it('a store begun for A that finishes after B signed in is not put into the mounted page', async () => {
    signIn('a');
    await setCachedTasks([makeTask({ _id: 's1', title: 'A task' })]);
    const setTasks = vi.fn();
    const a = mountTasks(setTasks);
    act(() => { a.result.current.persistTasks((current) => [...current, makeTask({ _id: 'a9', title: 'late for A' })]); });
    signOut();
    signIn('b');
    await tick();
    expect(setTasks).not.toHaveBeenCalled();
    a.unmount();
  });

  it('the same account signing out and in again makes the old page\'s unfinished store stale too', async () => {
    signIn('a');
    await setCachedTasks([makeTask({ _id: 's1', title: 'A task' })]);
    const setTasks = vi.fn();
    const a = mountTasks(setTasks);
    act(() => { a.result.current.persistTasks((current) => [...current, makeTask({ _id: 'a9', title: 'old session' })]); });
    signOut();
    signIn('a');
    await tick();
    expect(setTasks).not.toHaveBeenCalled();
    a.unmount();
  });

  it('a change made on a page opened for A is refused once B is signed in: nothing is queued or stored for B', async () => {
    signIn('a');
    await setCachedTasks([makeTask({ _id: 's1', title: 'A task' })]);
    const a = mountTasks();
    signOut();
    signIn('b');
    await setCachedTasks([makeTask({ _id: 'b1', title: 'B task' }), makeTask({ _id: 's1', title: 'B has the same id' })]);
    await act(async () => { await a.result.current.handleDeleteTask('s1'); });
    expect(await names()).toEqual(['B task', 'B has the same id']);
    const { getSyncQueue } = await import('../offline/syncQueue');
    expect(await getSyncQueue('b')).toEqual([]);
    expect(await getSyncQueue('a')).toEqual([]);
    a.unmount();
  });
});
