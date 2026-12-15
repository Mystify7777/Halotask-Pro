import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { offlineDb } from '../offline/db';

// The My Work hook on its own (the page tests cover the screen). The point: identity (what a render returns, what a late answer may
// change), the shape that is believed, the poll, and that nothing is ever saved. Only the HTTP service is replaced.
const svc = vi.hoisted(() => ({ myWork: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import { MY_WORK_POLL_MS, useMyWork } from './useMyWork';
import { ME_WORK_URL } from './projectUrls';
import { httpError, networkError, resetAuth, routeMissingError, setOnline, settle, signIn, signOut } from './testSupport';
import { day, makeWork, workAnswer, workId } from './testWork';

const deferred = () => {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};
const ids = (result: { current: ReturnType<typeof useMyWork> }) => (result.current.state.kind === 'ready' ? result.current.state.work.map((i) => i.taskId) : []);
const visibility = (state: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
const tick = (ms = MY_WORK_POLL_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(async () => {
  svc.myWork.mockReset();
  setOnline(true);
  visibility('visible');
  resetAuth();
  signIn('a');
  await settle();
});
afterEach(() => {
  vi.useRealTimers();
  setOnline(true);
  visibility('visible');
});

describe('reading', () => {
  it('asks once and shows exactly what the server answered', async () => {
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { dueDate: day('2026-12-24') }), makeWork(2)], true));
    const { result } = renderHook(() => useMyWork());
    expect(result.current.state.kind).toBe('loading');
    await settle();
    expect(svc.myWork).toHaveBeenCalledTimes(1);
    expect(svc.myWork).toHaveBeenCalledWith();
    expect(result.current.state).toMatchObject({ kind: 'ready', truncated: true });
    expect(ids(result)).toEqual([1, 2].map(workId));
  });

  it.each([
    ['an extra key', { work: [], truncated: false, total: 1 }],
    ['an item with an unknown status', { work: [{ ...makeWork(1), myStatus: 'done' }], truncated: false }],
    ['a non-canonical due date', { work: [{ ...makeWork(1), dueDate: '2026-12-24T10:00:00.000Z' }], truncated: false }],
    ['a time with no day', { work: [{ ...makeWork(1), dueTime: '09:00' }], truncated: false }],
    ['a list out of order', { work: [makeWork(1), makeWork(2, { dueDate: day('2026-12-24') })], truncated: false }],
    ['a task twice', { work: [makeWork(1), makeWork(1)], truncated: false }],
    ['a non-object', 'nope'],
  ])('an answer with %s is not believed: an error, nothing shown', async (_name, data) => {
    svc.myWork.mockResolvedValue({ status: 200, data });
    const { result } = renderHook(() => useMyWork());
    await settle();
    expect(result.current.state.kind).toBe('error');
    expect(ids(result)).toEqual([]);
  });

  it('a 204 or any other success status is not believed either', async () => {
    svc.myWork.mockResolvedValue({ status: 204, data: { work: [], truncated: false } });
    const { result } = renderHook(() => useMyWork());
    await settle();
    expect(result.current.state.kind).toBe('error');
  });

  it.each([
    ['the exact route-missing 404 (projects off)', () => routeMissingError(ME_WORK_URL), 'unavailable'],
    ['a route-missing 404 for another url', () => routeMissingError('/api/me/other'), 'error'],
    ['an unrelated 404', () => httpError(404, 'Something else'), 'error'],
    ['a 400', () => httpError(400, 'This route takes no query parameters'), 'error'],
    ['a 500', () => httpError(500), 'error'],
    ['no answer', () => networkError(), 'error'],
  ])('%s', async (_name, make, kind) => {
    svc.myWork.mockRejectedValue(make());
    const { result } = renderHook(() => useMyWork());
    await settle();
    expect(result.current.state.kind).toBe(kind);
  });

  it('trying again asks again', async () => {
    svc.myWork.mockRejectedValueOnce(networkError());
    const { result } = renderHook(() => useMyWork());
    await settle();
    expect(result.current.state.kind).toBe('error');
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1)]));
    act(() => result.current.retry());
    await settle();
    expect(ids(result)).toEqual([workId(1)]);
  });

  it('does nothing while disabled or offline, and reads when back online', async () => {
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1)]));
    const off = renderHook(() => useMyWork(false));
    await settle();
    expect(svc.myWork).not.toHaveBeenCalled();
    expect(off.result.current.state.kind).toBe('idle');
    off.unmount();
    setOnline(false);
    const { result } = renderHook(() => useMyWork());
    await settle();
    expect(svc.myWork).not.toHaveBeenCalled();
    expect(result.current.state.kind).toBe('idle');
    expect(result.current.online).toBe(false);
    setOnline(true);
    await act(async () => { window.dispatchEvent(new Event('online')); });
    await settle();
    expect(ids(result)).toEqual([workId(1)]);
  });
});

describe('identity', () => {
  it('a new session never shows the last one\'s work, not even for a render', async () => {
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { title: 'Secret of A' })]));
    const { result } = renderHook(() => useMyWork());
    await settle();
    expect(ids(result)).toEqual([workId(1)]);
    const later = deferred();
    svc.myWork.mockReturnValue(later.promise);
    signOut();
    signIn('b');
    expect(result.current.state.kind).not.toBe('ready');
    await settle();
    expect(result.current.state.kind).toBe('loading');
    await act(async () => { later.resolve(workAnswer([makeWork(2)])); await Promise.resolve(); });
    await settle();
    expect(ids(result)).toEqual([workId(2)]);
  });

  it('an answer that arrives after the session changed changes nothing', async () => {
    const slow = deferred();
    svc.myWork.mockReturnValueOnce(slow.promise);
    const { result } = renderHook(() => useMyWork());
    svc.myWork.mockResolvedValue(workAnswer([makeWork(2)]));
    signOut();
    signIn('b');
    await settle();
    expect(ids(result)).toEqual([workId(2)]);
    await act(async () => { slow.resolve(workAnswer([makeWork(1)])); await Promise.resolve(); });
    await settle();
    expect(ids(result)).toEqual([workId(2)]);
  });

  it('a late failure of an earlier read changes nothing', async () => {
    const slow = deferred();
    svc.myWork.mockReturnValueOnce(slow.promise);
    const { result } = renderHook(() => useMyWork());
    svc.myWork.mockResolvedValue(workAnswer([makeWork(2)]));
    act(() => result.current.retry());
    await settle();
    await act(async () => { slow.resolve(Promise.reject(routeMissingError(ME_WORK_URL))); await Promise.resolve(); });
    await settle();
    expect(ids(result)).toEqual([workId(2)]);
  });
});

describe('the poll', () => {
  const start = async () => {
    vi.useFakeTimers();
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1)]));
    const hook = renderHook(() => useMyWork());
    await tick(0);
    expect(ids(hook.result)).toEqual([workId(1)]);
    svc.myWork.mockClear();
    return hook;
  };

  it('asks again every 45 s while visible and replaces what is shown', async () => {
    const { result } = await start();
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1), makeWork(3)]));
    await tick();
    expect(svc.myWork).toHaveBeenCalledTimes(1);
    expect(ids(result)).toEqual([1, 3].map(workId));
    // work that is gone is gone: a task finished elsewhere leaves
    svc.myWork.mockResolvedValue(workAnswer([makeWork(3)]));
    await tick();
    expect(ids(result)).toEqual([workId(3)]);
    expect(MY_WORK_POLL_MS).toBe(45_000);
  });

  it('does not ask while the page is hidden, and asks as soon as it is visible again', async () => {
    await start();
    visibility('hidden');
    await tick(MY_WORK_POLL_MS * 3);
    expect(svc.myWork).not.toHaveBeenCalled();
    visibility('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
    expect(svc.myWork).toHaveBeenCalledTimes(1);
  });

  it('never has two reads out at once', async () => {
    await start();
    const slow = deferred();
    svc.myWork.mockReturnValue(slow.promise);
    await tick(MY_WORK_POLL_MS * 3);
    expect(svc.myWork).toHaveBeenCalledTimes(1);
    await act(async () => { slow.resolve(workAnswer([])); await Promise.resolve(); });
  });

  it.each([
    ['a failure', () => Promise.reject(networkError())],
    ['a 500', () => Promise.reject(httpError(500))],
    ['an answer that is not believed', () => Promise.resolve({ status: 200, data: { work: 'x', truncated: false } })],
  ])('%s changes nothing', async (_name, make) => {
    const { result } = await start();
    svc.myWork.mockImplementation(make);
    await tick();
    expect(svc.myWork).toHaveBeenCalledTimes(1);
    expect(ids(result)).toEqual([workId(1)]);
    expect(result.current.state.kind).toBe('ready');
  });

  it('a poll that finds projects off restarts the read, which says so', async () => {
    const { result } = await start();
    svc.myWork.mockRejectedValue(routeMissingError(ME_WORK_URL));
    await tick();
    await tick(0);
    expect(result.current.state.kind).toBe('unavailable');
  });

  it('stops with the view: no read after unmount or sign-out', async () => {
    const { unmount } = await start();
    unmount();
    await tick(MY_WORK_POLL_MS * 3);
    expect(svc.myWork).not.toHaveBeenCalled();
  });

  it('a poll answer for an earlier session changes nothing', async () => {
    const { result } = await start();
    const slow = deferred();
    svc.myWork.mockReturnValueOnce(slow.promise);
    await tick();
    svc.myWork.mockResolvedValue(workAnswer([makeWork(2)]));
    signOut();
    signIn('b');
    await tick(0);
    await act(async () => { slow.resolve(workAnswer([makeWork(9)])); await Promise.resolve(); });
    expect(ids(result)).not.toContain(workId(9));
  });
});

describe('nothing is saved', () => {
  it('an answer, a poll and a failure write nothing: not to the offline store, not to local or session storage', async () => {
    const writes = [vi.spyOn(offlineDb, 'set'), vi.spyOn(offlineDb, 'transaction'), vi.spyOn(Storage.prototype, 'setItem')];
    vi.useFakeTimers();
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { title: 'Remember me' })]));
    renderHook(() => useMyWork());
    await tick(0);
    await tick();
    svc.myWork.mockRejectedValue(networkError());
    await tick();
    for (const spy of writes) expect(spy).not.toHaveBeenCalled();
    writes.forEach((spy) => spy.mockRestore());
  });
});
