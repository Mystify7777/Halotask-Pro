import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The activity hook on its own (the screen tests cover the page). The point: identity (what a render returns, what a late answer may
// change), paging by cursor, the poll and its merge. Only the HTTP service is replaced.
const svc = vi.hoisted(() => ({ activity: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import { ACTIVITY_POLL_MS, mergeNewer, useProjectActivity } from './useProjectActivity';
import { activityUrl } from './projectUrls';
import { httpError, networkError, projectNotFoundError, resetAuth, routeMissingError, setOnline, settle, signIn, signOut } from './testSupport';
import { feedAnswer, run } from './testActivity';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const deferred = () => {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};
const ids = (result: { current: ReturnType<typeof useProjectActivity> }) => (result.current.state.kind === 'ready' ? result.current.state.entries.map((e) => e.id) : []);
const idsOf = (from: number, to: number) => run(from, to).map((e) => e.id);

beforeEach(async () => {
  svc.activity.mockReset();
  setOnline(true);
  resetAuth();
  signIn('a');
  await settle();
});
afterEach(() => {
  vi.useRealTimers();
  setOnline(true);
});

describe('reading', () => {
  it('loads the first page and pages older entries by the cursor it was given, never twice at once', async () => {
    svc.activity.mockResolvedValueOnce(feedAnswer(run(6, 4), 'c1'));
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    expect(ids(result)).toEqual(idsOf(6, 4));
    expect(svc.activity).toHaveBeenLastCalledWith(A, 3);

    const later = deferred();
    svc.activity.mockReturnValueOnce(later.promise);
    act(() => { result.current.more(); result.current.more(); });
    expect(svc.activity).toHaveBeenCalledTimes(2);
    expect(svc.activity).toHaveBeenLastCalledWith(A, 3, 'c1');
    await act(async () => { later.resolve(feedAnswer(run(3, 1), null)); await Promise.resolve(); });
    await settle();
    expect(ids(result)).toEqual(idsOf(6, 1));
    expect(result.current.state).toMatchObject({ kind: 'ready', nextCursor: null });
    act(() => result.current.more());
    expect(svc.activity).toHaveBeenCalledTimes(2); // nothing older
  });

  it('a page that is not believed is an error, nothing shown', async () => {
    svc.activity.mockResolvedValue({ status: 200, data: { activity: [{ nope: 1 }], nextCursor: null } });
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    expect(result.current.state.kind).toBe('error');
  });

  it('a failed older page keeps what is shown and says so; trying again works', async () => {
    svc.activity.mockResolvedValueOnce(feedAnswer(run(6, 4), 'c1'));
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    svc.activity.mockRejectedValueOnce(networkError());
    act(() => result.current.more());
    await settle();
    expect(result.current.state).toMatchObject({ kind: 'ready', moreFailed: true, loadingMore: false });
    expect(ids(result)).toEqual(idsOf(6, 4));
    svc.activity.mockResolvedValueOnce(feedAnswer(run(3, 1)));
    act(() => result.current.more());
    await settle();
    expect(ids(result)).toEqual(idsOf(6, 1));
  });

  it.each([
    ['access ended or the project is gone (the exact project-not-found 404)', () => projectNotFoundError(), 'not-found'],
    ['projects are off (the exact route-missing 404, echoing the cursor url)', () => routeMissingError(activityUrl(A, 3, 'c1')), 'unavailable'],
  ])('an older page that proves %s restarts the read, which says so and drops what was shown', async (_name, make, kind) => {
    svc.activity.mockResolvedValueOnce(feedAnswer(run(6, 4), 'c1'));
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    // each request is refused for its own url, as the server does (the cursor url for the older page, the first page's url for the restart)
    svc.activity.mockImplementation(async (id: string, limit: number, before?: string) => {
      throw kind === 'unavailable' ? routeMissingError(activityUrl(id, limit, before)) : make();
    });
    act(() => result.current.more());
    await settle();
    expect(result.current.state.kind).toBe(kind);
    expect(ids(result)).toEqual([]);
  });

  it.each([
    ['a 500', () => httpError(500)],
    ['an unrelated 404', () => httpError(404, 'Something else')],
    ['no answer', () => networkError()],
  ])('an older page that fails with %s keeps what is shown and offers another try', async (_name, make) => {
    svc.activity.mockResolvedValueOnce(feedAnswer(run(6, 4), 'c1'));
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    svc.activity.mockRejectedValueOnce(make());
    act(() => result.current.more());
    await settle();
    expect(result.current.state).toMatchObject({ kind: 'ready', moreFailed: true });
    expect(ids(result)).toEqual(idsOf(6, 4));
  });

  it('a late 404 for an older page of a previous project restarts nothing', async () => {
    svc.activity.mockImplementation(async (id: string, _l: number, before?: string) => {
      if (id === A && before) throw projectNotFoundError();
      return feedAnswer(id === A ? run(6, 4) : run(13, 11), id === A ? 'c1' : null);
    });
    const slow = deferred();
    const base = svc.activity.getMockImplementation()!;
    const { result, rerender } = renderHook(({ id }) => useProjectActivity(id, 3), { initialProps: { id: A } });
    await settle();
    svc.activity.mockImplementation(async (id: string, l: number, before?: string) => (id === A && before ? slow.promise.then(() => { throw projectNotFoundError(); }) : base(id, l, before)));
    act(() => result.current.more());
    rerender({ id: B });
    await settle();
    const calls = svc.activity.mock.calls.length;
    await act(async () => { slow.resolve(undefined); await Promise.resolve(); });
    await settle();
    expect(svc.activity.mock.calls.length).toBe(calls);
    expect(ids(result)).toEqual(idsOf(13, 11));
  });

  it.each([
    ['the exact project-not-found 404', () => projectNotFoundError(), 'not-found'],
    ['the exact route-missing 404', () => routeMissingError(activityUrl(A, 3)), 'unavailable'],
    ['any other failure', () => httpError(500), 'error'],
    ['no answer', () => networkError(), 'error'],
  ])('%s', async (_name, make, kind) => {
    svc.activity.mockRejectedValue(make());
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    expect(result.current.state.kind).toBe(kind);
  });

  it('offline: nothing is asked for and nothing is shown', async () => {
    setOnline(false);
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    expect(svc.activity).not.toHaveBeenCalled();
    expect(result.current.state.kind).toBe('idle');
    expect(result.current.online).toBe(false);
  });
});

describe('going offline', () => {
  it('what was shown is hidden at once (nothing is kept for offline) and comes back from the server when online again', async () => {
    svc.activity.mockResolvedValue(feedAnswer(run(3, 1)));
    const { result } = renderHook(() => useProjectActivity(A, 3));
    await settle();
    expect(result.current.state.kind).toBe('ready');
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(result.current.state.kind).toBe('idle');
    setOnline(true);
    act(() => { window.dispatchEvent(new Event('online')); });
    await settle();
    expect(svc.activity).toHaveBeenCalledTimes(2);
    expect(result.current.state.kind).toBe('ready');
  });
});

describe('identity', () => {
  it('another project never shows the previous project\'s entries, not even for one render', async () => {
    svc.activity.mockImplementation(async (projectId: string) => feedAnswer(projectId === A ? run(3, 1) : run(13, 11)));
    const seen: Array<[string, string[]]> = [];
    const { result, rerender } = renderHook(({ id }) => {
      const r = useProjectActivity(id, 3);
      seen.push([id, r.state.kind === 'ready' ? r.state.entries.map((e) => e.id) : []]);
      return r;
    }, { initialProps: { id: A } });
    await settle();
    rerender({ id: B });
    await settle();
    expect(ids(result)).toEqual(idsOf(13, 11));
    for (const [id, entries] of seen) if (id === B) expect(entries.some((x) => idsOf(3, 1).includes(x))).toBe(false);
  });

  it('a late answer for a previous project changes nothing', async () => {
    const slow = deferred();
    svc.activity.mockReturnValueOnce(slow.promise);
    const { result, rerender } = renderHook(({ id }) => useProjectActivity(id, 3), { initialProps: { id: A } });
    svc.activity.mockResolvedValueOnce(feedAnswer(run(13, 11)));
    rerender({ id: B });
    await settle();
    await act(async () => { slow.resolve(feedAnswer(run(3, 1))); await Promise.resolve(); });
    await settle();
    expect(ids(result)).toEqual(idsOf(13, 11));
  });

  it('a replaced session drops what was shown and a late answer of the old one', async () => {
    const slow = deferred();
    svc.activity.mockReturnValueOnce(slow.promise);
    const { result } = renderHook(() => useProjectActivity(A, 3));
    signOut();
    signIn('b');
    svc.activity.mockResolvedValue(feedAnswer([]));
    await settle();
    await act(async () => { slow.resolve(feedAnswer(run(3, 1))); await Promise.resolve(); });
    await settle();
    expect(ids(result)).toEqual([]);
  });

  it('disabled: nothing is asked for', async () => {
    const { result } = renderHook(() => useProjectActivity(A, 3, false));
    await settle();
    expect(svc.activity).not.toHaveBeenCalled();
    expect(result.current.state.kind).toBe('idle');
  });
});

describe('mergeNewer', () => {
  const held = (from: number, to: number, nextCursor: string | null = 'old') => ({ entries: run(from, to), nextCursor });
  it('new entries join the top and the older pages and their cursor stay', () => {
    const merged = mergeNewer(held(6, 1), { entries: run(8, 6), nextCursor: 'x' });
    expect(merged.entries.map((e) => e.id)).toEqual(idsOf(8, 1));
    expect(merged.nextCursor).toBe('old');
  });
  it('no overlap (more than a page arrived): start again from the new first page', () => {
    const merged = mergeNewer(held(6, 1), { entries: run(20, 18), nextCursor: 'new' });
    expect(merged).toEqual({ entries: run(20, 18), nextCursor: 'new' });
  });
  it('a first page that reaches the oldest entry is the whole feed', () => {
    const merged = mergeNewer(held(6, 1), { entries: run(6, 4), nextCursor: null });
    expect(merged).toEqual({ entries: run(6, 4), nextCursor: null });
  });
  it('an empty held list takes the page', () => {
    expect(mergeNewer({ entries: [], nextCursor: null }, { entries: run(2, 1), nextCursor: 'c' })).toEqual({ entries: run(2, 1), nextCursor: 'c' });
  });
  it('never repeats an entry', () => {
    const merged = mergeNewer(held(6, 1), { entries: run(7, 5), nextCursor: 'x' });
    expect(new Set(merged.entries.map((e) => e.id)).size).toBe(merged.entries.length);
  });
});

describe('the poll', () => {
  const visible = (state: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  afterEach(() => visible('visible'));
  const mountReady = async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    svc.activity.mockResolvedValueOnce(feedAnswer(run(6, 4), 'c1'));
    const view = renderHook(() => useProjectActivity(A, 3));
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    return view;
  };
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(ACTIVITY_POLL_MS); });

  it('asks for the newest page again, adds what is new on top and leaves older pages alone', async () => {
    const { result } = await mountReady();
    svc.activity.mockResolvedValueOnce(feedAnswer(run(8, 6), 'x'));
    await tick();
    expect(svc.activity).toHaveBeenLastCalledWith(A, 3);
    expect(ids(result)).toEqual(idsOf(8, 4));
    expect(result.current.state).toMatchObject({ nextCursor: 'c1' });
  });

  it('does not poll while the page is hidden, and polls when it becomes visible', async () => {
    const { result } = await mountReady();
    visible('hidden');
    await tick();
    expect(svc.activity).toHaveBeenCalledTimes(1);
    svc.activity.mockResolvedValueOnce(feedAnswer(run(7, 5), 'x'));
    visible('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(10); });
    expect(ids(result)).toEqual(idsOf(7, 4));
  });

  it('a poll that fails or is not believed changes nothing', async () => {
    const { result } = await mountReady();
    svc.activity.mockRejectedValueOnce(httpError(500));
    await tick();
    svc.activity.mockResolvedValueOnce({ status: 200, data: { activity: [{ x: 1 }], nextCursor: null } });
    await tick();
    expect(ids(result)).toEqual(idsOf(6, 4));
    expect(result.current.state.kind).toBe('ready');
  });

  it('a poll that proves the project is gone restarts the read, which says so', async () => {
    const { result } = await mountReady();
    svc.activity.mockRejectedValue(projectNotFoundError());
    await tick();
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(result.current.state.kind).toBe('not-found');
  });

  it('never two at once', async () => {
    const { } = await mountReady();
    const slow = deferred();
    svc.activity.mockReturnValue(slow.promise);
    await tick();
    await tick();
    expect(svc.activity).toHaveBeenCalledTimes(2);
  });

  it('stops when the session is replaced', async () => {
    await mountReady();
    signOut();
    signIn('b');
    svc.activity.mockResolvedValue(feedAnswer([]));
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const calls = svc.activity.mock.calls.length;
    await tick();
    // only the new session's own poll may run, and it asks for the newest page
    expect(svc.activity.mock.calls.length - calls).toBeLessThanOrEqual(1);
  });
});
