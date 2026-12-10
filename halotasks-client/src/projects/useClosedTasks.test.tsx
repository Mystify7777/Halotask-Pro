import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The closed list hook on its own (the page tests cover the screen). The point here is identity: what a render returns, and what a
// late answer may change, for another project, another session or a view that has been closed. Only the HTTP service is replaced.
const svc = vi.hoisted(() => ({ tasksClosed: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import { useClosedTasks } from './useClosedTasks';
import { networkError, resetAuth, settle, signIn, signOut } from './testSupport';
import { closedAnswer, makeClosed, taskId } from './testTasks';

const A = 'a'.repeat(24);
const B = 'b'.repeat(24);
const inProject = (projectId: string, titles: string[], page = 1, total = titles.length, hasMore = false) =>
  closedAnswer(titles.map((title, i) => makeClosed({ id: taskId(page * 100 + i), projectId, title })), page, total, hasMore);
const deferred = () => {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

type Seen = { projectId: string; enabled: boolean; kind: string; titles: string[] };
const mount = (initial: { projectId: string; enabled: boolean }) => {
  const seen: Seen[] = [];
  const view = renderHook(
    (props: { projectId: string; enabled: boolean }) => {
      const result = useClosedTasks(props.projectId, props.enabled);
      seen.push({ projectId: props.projectId, enabled: props.enabled, kind: result.state.kind, titles: result.state.kind === 'ready' ? result.state.tasks.map((t) => t.title) : [] });
      return result;
    },
    { initialProps: initial },
  );
  return { ...view, seen };
};
const titles = (result: { current: ReturnType<typeof useClosedTasks> }) => (result.current.state.kind === 'ready' ? result.current.state.tasks.map((t) => t.title) : []);

beforeEach(async () => {
  svc.tasksClosed.mockReset();
  resetAuth();
  signIn('a');
  await settle();
});

describe('another project', () => {
  it('while loaded, switching project never renders the previous project\'s tasks for the new one, not even for one render', async () => {
    svc.tasksClosed.mockImplementation(async (projectId: string) => inProject(projectId, [projectId === A ? 'A closed' : 'B closed']));
    const { result, rerender, seen } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['A closed']);
    const before = seen.length;
    rerender({ projectId: B, enabled: true });
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['B closed']);
    // Every render that was done for B, in order, never carried A's task.
    expect(seen.slice(before).filter((s) => s.projectId === B).every((s) => !s.titles.includes('A closed'))).toBe(true);
    expect(seen.slice(before)[0]).toEqual({ projectId: B, enabled: true, kind: 'idle', titles: [] });
  });

  it('a page 2 of project A that is still out when B is open changes nothing in B, on success', async () => {
    const late = deferred();
    svc.tasksClosed.mockImplementation((projectId: string, page: number) =>
      projectId === A && page === 2 ? late.promise : Promise.resolve(inProject(projectId, [`${projectId === A ? 'A' : 'B'} p1`], 1, 5, true)),
    );
    const { result, rerender } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    act(() => result.current.more());
    expect(svc.tasksClosed).toHaveBeenCalledWith(A, 2);
    rerender({ projectId: B, enabled: true });
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['B p1']);
    await act(async () => { late.resolve(inProject(A, ['A p2'], 2, 5, false)); await Promise.resolve(); });
    expect(titles(result)).toEqual(['B p1']);
    expect(result.current.state).toMatchObject({ kind: 'ready', page: 1, total: 5, hasMore: true, loadingMore: false });
  });

  it('and on failure: B does not show "couldn\'t load more", and its own "Show more" still works', async () => {
    const late = deferred();
    svc.tasksClosed.mockImplementation((projectId: string, page: number) =>
      projectId === A && page === 2 ? late.promise : Promise.resolve(inProject(projectId, [`${projectId === A ? 'A' : 'B'} p${page}`], page, 5, true)),
    );
    const { result, rerender } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    act(() => result.current.more());
    rerender({ projectId: B, enabled: true });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { late.reject(networkError()); await Promise.resolve(); });
    expect(result.current.state).toMatchObject({ kind: 'ready', moreFailed: false, loadingMore: false });
    act(() => result.current.more());
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['B p1', 'B p2']);
  });

  it('a page 2 request is not even sent for a project that is no longer the one on screen', async () => {
    svc.tasksClosed.mockResolvedValue(inProject(A, ['A p1'], 1, 5, true));
    const { result, rerender } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    const staleMore = result.current.more;
    svc.tasksClosed.mockResolvedValue(inProject(B, ['B p1'], 1, 5, true));
    rerender({ projectId: B, enabled: true });
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['B p1']);
    svc.tasksClosed.mockClear();
    act(() => staleMore());
    expect(svc.tasksClosed).not.toHaveBeenCalled();
  });

  it('an answer for page 1 of the project that was left is dropped too', async () => {
    const first = deferred();
    svc.tasksClosed.mockImplementation((projectId: string) => (projectId === A ? first.promise : Promise.resolve(inProject(B, ['B closed']))));
    const { result, rerender } = mount({ projectId: A, enabled: true });
    rerender({ projectId: B, enabled: true });
    await act(async () => { await Promise.resolve(); });
    await act(async () => { first.resolve(inProject(A, ['A late'])); await Promise.resolve(); });
    expect(titles(result)).toEqual(['B closed']);
  });
});

describe('the view that is open', () => {
  it('a page 2 that arrives after the closed list was closed and opened again changes nothing', async () => {
    const late = deferred();
    let calls = 0;
    svc.tasksClosed.mockImplementation((_p: string, page: number) => {
      if (page === 2) return late.promise;
      calls += 1;
      return Promise.resolve(inProject(A, [`run ${calls}`], 1, 5, true));
    });
    const { result, rerender } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    act(() => result.current.more());
    rerender({ projectId: A, enabled: false });
    expect(result.current.state.kind).toBe('idle');
    rerender({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['run 2']);
    await act(async () => { late.resolve(inProject(A, ['stale p2'], 2, 5, false)); await Promise.resolve(); });
    expect(titles(result)).toEqual(['run 2']);
    expect(result.current.state).toMatchObject({ page: 1, hasMore: true, loadingMore: false });
  });

  it('closing the list hides it in the same render, and opening it again shows nothing old', async () => {
    svc.tasksClosed.mockResolvedValue(inProject(A, ['A closed']));
    const { result, rerender, seen } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['A closed']);
    const before = seen.length;
    rerender({ projectId: A, enabled: false });
    rerender({ projectId: A, enabled: true });
    const after = seen.slice(before);
    // Every render made while the list was closed returned nothing, and so did the first render after it was opened again.
    expect(after.filter((s) => !s.enabled).every((s) => s.kind === 'idle' && s.titles.length === 0)).toBe(true);
    expect(after.find((s) => s.enabled)).toMatchObject({ kind: 'idle', titles: [] });
  });
});

describe('another session', () => {
  it('while data is shown, replacing the session hides it in the same render, and the old account\'s page 2 changes nothing', async () => {
    const late = deferred();
    svc.tasksClosed.mockImplementation((projectId: string, page: number) =>
      page === 2 ? late.promise : Promise.resolve(inProject(projectId, ['first account'], 1, 5, true)),
    );
    const { result, seen } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    expect(titles(result)).toEqual(['first account']);
    act(() => result.current.more());
    const before = seen.length;
    svc.tasksClosed.mockImplementation((projectId: string) => Promise.resolve(inProject(projectId, ['second account'], 1, 1, false)));
    signOut();
    signIn('b');
    await act(async () => { await Promise.resolve(); });
    expect(seen.slice(before)[0].titles).toEqual([]); // the first render under the new session shows nothing of the old one
    expect(seen.slice(before).some((s) => s.titles.includes('first account'))).toBe(false);
    await act(async () => { late.resolve(inProject(A, ['old p2'], 2, 5, false)); await Promise.resolve(); });
    expect(titles(result)).toEqual(['second account']);
  });

  it('a page 2 failure of the old session changes nothing under the new one', async () => {
    const late = deferred();
    svc.tasksClosed.mockImplementation((projectId: string, page: number) =>
      page === 2 ? late.promise : Promise.resolve(inProject(projectId, ['one'], 1, 5, true)),
    );
    const { result } = mount({ projectId: A, enabled: true });
    await act(async () => { await Promise.resolve(); });
    act(() => result.current.more());
    signOut();
    signIn('b');
    await act(async () => { await Promise.resolve(); });
    await act(async () => { late.reject(networkError()); await Promise.resolve(); });
    expect(result.current.state).toMatchObject({ kind: 'ready', moreFailed: false, loadingMore: false });
  });
});
