import 'fake-indexeddb/auto';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { useProjectRead } from './useProjectRead';
import { useProjectWrite, type WriteOp } from './useProjectWrite';
import { clearProjectCache, projectKeys } from './projectCache';
import type { Project } from './types';
import { makeProject, PID, resetAuth, setOnline, settle, signIn } from './testSupport';

// The write infrastructure on its own, with operations the test controls: the rules every project write gets (session binding, one
// request at a time, never retried, re-read when unresolved). Page-level behaviour is in ProjectSettings.test.tsx.
type Fn = Mock<(...args: any[]) => any>;
type Controls = { send: Fn; verify: Fn; onDone: Fn; onRefused: Fn };
const makeOp = (interpret: WriteOp<string>['interpret'], idempotent = true): { op: WriteOp<string>; c: Controls } => {
  const c: Controls = { send: vi.fn() as Fn, verify: vi.fn() as Fn, onDone: vi.fn() as Fn, onRefused: vi.fn() as Fn };
  return { c, op: { idempotent, send: (session) => c.send(session), interpret, verify: (session) => c.verify(session), onDone: c.onDone, onRefused: c.onRefused } };
};
const done: WriteOp<string>['interpret'] = () => ({ kind: 'done', value: 'v' });
const unresolved: WriteOp<string>['interpret'] = () => ({ kind: 'unresolved' });
const refused: WriteOp<string>['interpret'] = () => ({ kind: 'refused', reason: 'forbidden', message: 'no' });
const never = () => new Promise<never>(() => undefined);

beforeEach(async () => {
  setOnline(true);
  resetAuth();
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('useProjectWrite', () => {
  it('a pinned success: done, reported once, the lock is released', async () => {
    const { op, c } = makeOp(done);
    c.send.mockResolvedValue({ status: 200, data: {} });
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { await result.current.run(op); });
    expect(result.current.phase).toEqual({ kind: 'done' });
    expect(c.onDone).toHaveBeenCalledWith('v');
    await act(async () => { await result.current.run(op); });
    expect(c.send).toHaveBeenCalledTimes(2);
  });

  it('a second run while one is in flight sends nothing', async () => {
    const { op, c } = makeOp(done);
    c.send.mockReturnValue(never());
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { void result.current.run(op); void result.current.run(op); });
    expect(c.send).toHaveBeenCalledTimes(1);
    expect(result.current.phase).toEqual({ kind: 'sending' });
  });

  it('the request is bound to the signed-in session', async () => {
    const { op, c } = makeOp(done);
    c.send.mockResolvedValue({ status: 200, data: {} });
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { await result.current.run(op); });
    expect(c.send).toHaveBeenCalledWith({ userId: 'a', token: 't-a' });
  });

  it('a pinned refusal releases the lock: the person\'s next try is sent', async () => {
    const { op, c } = makeOp(refused);
    c.send.mockResolvedValue({ status: 403, data: {} });
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { await result.current.run(op); });
    expect(result.current.phase).toEqual({ kind: 'refused', reason: 'forbidden', message: 'no' });
    expect(c.onRefused).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.run(op); });
    expect(c.send).toHaveBeenCalledTimes(2);
  });

  it('offline: nothing is sent and nothing changes', async () => {
    setOnline(false);
    const { op, c } = makeOp(done);
    const { result } = renderHook(() => useProjectWrite());
    expect(result.current.online).toBe(false);
    await act(async () => { await result.current.run(op); });
    expect(c.send).not.toHaveBeenCalled();
    expect(result.current.phase).toEqual({ kind: 'idle' });
  });

  it('an unresolved answer is re-read as the same session, never retried: applied -> done; the write was sent once', async () => {
    const { op, c } = makeOp(unresolved);
    c.send.mockRejectedValue(new Error('lost'));
    c.verify.mockResolvedValue({ kind: 'applied', value: 'seen' });
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { await result.current.run(op); });
    expect(c.verify).toHaveBeenCalledWith({ userId: 'a', token: 't-a' });
    expect(c.onDone).toHaveBeenCalledWith('seen');
    expect(result.current.phase).toEqual({ kind: 'done' });
    expect(c.send).toHaveBeenCalledTimes(1);
  });

  it('not visible: an idempotent op may be tried again; a non-idempotent one stays closed (a lost request may still land)', async () => {
    for (const idempotent of [true, false]) {
      const { op, c } = makeOp(unresolved, idempotent);
      c.send.mockRejectedValue(new Error('lost'));
      c.verify.mockResolvedValue({ kind: 'not-applied' });
      const { result } = renderHook(() => useProjectWrite());
      await act(async () => { await result.current.run(op); });
      expect(result.current.phase).toEqual(idempotent ? { kind: 'not-applied' } : { kind: 'unresolved', checking: false, seen: 'differs' });
      await act(async () => { await result.current.run(op); });
      expect(c.send).toHaveBeenCalledTimes(idempotent ? 2 : 1);
    }
  });

  it('the re-read cannot run: unresolved and closed; Check again re-reads and never sends', async () => {
    const { op, c } = makeOp(unresolved);
    c.send.mockRejectedValue(new Error('lost'));
    c.verify.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ kind: 'gone' });
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { await result.current.run(op); });
    expect(result.current.phase).toEqual({ kind: 'unresolved', checking: false, seen: 'unread' });
    await act(async () => { await result.current.run(op); });
    expect(c.send).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.checkAgain(); });
    expect(result.current.phase).toEqual({ kind: 'gone' });
    expect(c.onRefused).toHaveBeenCalledWith({ kind: 'gone' });
    expect(c.send).toHaveBeenCalledTimes(1);
  });
});

describe('useProjectWrite and a changing session', () => {
  it('the state of A is not rendered for B, in the very render after the switch', async () => {
    const { op, c } = makeOp(unresolved);
    c.send.mockRejectedValue(new Error('lost'));
    c.verify.mockRejectedValue(new Error('down'));
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { await result.current.run(op); });
    expect(result.current.phase.kind).toBe('unresolved');
    await act(async () => { signIn('b'); });
    expect(result.current.phase).toEqual({ kind: 'idle' });
    expect(result.current.busy).toBe(false);
  });

  it('A\'s request is still out when B signs in: B is not blocked by A\'s lock, and A\'s late answer changes nothing', async () => {
    const { op, c } = makeOp(done);
    let release!: (value: unknown) => void;
    c.send.mockImplementationOnce(() => new Promise((resolve) => (release = resolve))).mockResolvedValue({ status: 200, data: {} });
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { void result.current.run(op); });
    await act(async () => { signIn('b'); });
    await act(async () => { await result.current.run(op); });
    expect(c.send).toHaveBeenCalledTimes(2);
    expect(c.send).toHaveBeenLastCalledWith({ userId: 'b', token: 't-b' });
    expect(c.onDone).toHaveBeenCalledTimes(1); // B's own
    await act(async () => release({ status: 200, data: {} }));
    expect(c.onDone).toHaveBeenCalledTimes(1);
  });

  it('A\'s re-read is pending when B signs in: its late answer is ignored (nothing reported, no state change)', async () => {
    const { op, c } = makeOp(unresolved);
    c.send.mockRejectedValue(new Error('lost'));
    let finish!: (verdict: unknown) => void;
    c.verify.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useProjectWrite());
    await act(async () => { void result.current.run(op); });
    await act(async () => { signIn('b'); });
    await act(async () => finish({ kind: 'applied', value: 'late' }));
    expect(c.onDone).not.toHaveBeenCalled();
    expect(result.current.phase).toEqual({ kind: 'idle' });
  });
});

describe('what useProjectRead.adopt may change', () => {
  it('an answer adopted for one project is ignored once the read points at another', async () => {
    const mine = makeProject({ name: 'Mine' });
    const fetchA = vi.fn().mockResolvedValue(makeProject());
    const OTHER = 'b'.repeat(24);
    const { result, rerender } = renderHook(({ id }) => useProjectRead({ scope: 'project', projectId: id, routeUrl: `/api/projects/${id}`, cacheKey: (account) => projectKeys.detail(account, id), fetch: id === PID ? fetchA : () => new Promise<Project>(() => undefined) }), { initialProps: { id: PID } });
    await settle();
    const staleAdopt = result.current.adopt;
    expect(result.current.state.kind).toBe('fresh');
    rerender({ id: OTHER });
    await settle();
    expect(result.current.state.kind).toBe('loading');
    act(() => staleAdopt(mine));
    expect(result.current.state.kind).toBe('loading');
    expect(result.current.fresh).toBeNull();
  });

  it('an answer adopted for the current read replaces its state, and is the fresh one', async () => {
    const { result } = renderHook(() => useProjectRead({ scope: 'project', projectId: PID, routeUrl: `/api/projects/${PID}`, cacheKey: (account) => projectKeys.detail(account, PID), fetch: () => Promise.resolve(makeProject()) }));
    await settle();
    act(() => result.current.adopt(makeProject({ name: 'Adopted' })));
    expect(result.current.state).toEqual({ kind: 'fresh', data: makeProject({ name: 'Adopted' }) });
    expect(result.current.fresh?.data.name).toBe('Adopted');
  });
});
