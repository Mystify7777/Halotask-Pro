import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeTask } from '../test/taskFactory';

// The stored personal task list belongs to one account (offline/taskList.ts). Real `idb` layer on fake-indexeddb; the signed-in
// account is the real auth store. Not proven: a real browser's IndexedDB, or two tabs.

const load = async () => {
  vi.resetModules();
  const auth = (await import('../store/authStore')).useAuthStore;
  return {
    auth,
    cache: await import('./cache'),
    commit: await import('./localMutations'),
    queue: await import('./syncQueue'),
    list: await import('./taskList'),
    db: await import('./db'),
    signIn: (id: string) => auth.getState().setAuth({ token: `t-${id}`, user: { id, name: id, email: `${id}@x.test` } }),
    signOut: () => auth.getState().clearAuth(),
  };
};
type M = Awaited<ReturnType<typeof load>>;
const titles = async (m: M, account?: string | null) => (await (account === undefined ? m.cache.getCachedTasks() : m.cache.getCachedTasks(account))).map((t) => t.title);

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe('who may read the stored list', () => {
  it('the account that stored it reads it back, including after a reload', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: '1', title: 'A task' })]);
    expect(await titles(m)).toEqual(['A task']);
    const again = await load();
    again.signIn('a');
    expect(await titles(again)).toEqual(['A task']);
  });

  it('another account that signs in afterwards reads nothing, and so does nobody', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: '1', title: 'A task' })]);
    m.signOut();
    expect(await titles(m)).toEqual([]);
    m.signIn('b');
    expect(await titles(m)).toEqual([]);
    // Naming A is not a key to A's list: while B is signed in, nothing reads it, though it is still stored.
    expect(await titles(m, 'a')).toEqual([]);
    expect(await m.db.offlineDb.get('tasks_owner')).toBe('a');
    m.signOut();
    m.signIn('a');
    expect(await titles(m)).toEqual(['A task']);
  });

  it('B writes its own list, which replaces A\'s; A then reads nothing', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: '1', title: 'A task' })]);
    m.signOut();
    m.signIn('b');
    await m.cache.setCachedTasks([makeTask({ _id: '2', title: 'B task' })]);
    expect(await titles(m)).toEqual(['B task']);
    expect(await titles(m, 'a')).toEqual([]);
  });
});

describe('work that outlives its session cannot write into the next account\'s list', () => {
  it('a store for A that arrives while B is signed in is dropped', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: '1', title: 'A task' })]);
    m.signOut();
    m.signIn('b');
    await m.cache.setCachedTasks([makeTask({ _id: '2', title: 'B task' })]);
    await m.cache.setCachedTasks([makeTask({ _id: '9', title: 'Late for A' })], 'a');
    await m.cache.updateCachedTasks((stored) => [...stored, makeTask({ _id: '8', title: 'Late update for A' })], [], 'a');
    expect(await titles(m)).toEqual(['B task']);
  });

  it('stale A work is refused even before B has stored anything: the slot stays A\'s and B reads nothing', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: '1', title: 'A task' })]);
    m.signOut();
    m.signIn('b');
    await m.cache.setCachedTasks([makeTask({ _id: '9', title: 'Late for A' })], 'a');
    await m.cache.updateCachedTasks((stored) => [...stored, makeTask({ _id: '8', title: 'Late update for A' })], [], 'a');
    await m.commit.reconcileServerTasks([makeTask({ _id: '7', title: 'Late fetch for A' })], undefined, 'a');
    expect(await m.db.offlineDb.get('tasks_owner')).toBe('a');
    expect((await m.db.offlineDb.get<Array<{ title: string }>>('tasks'))!.map((t) => t.title)).toEqual(['A task']);
    expect(await titles(m)).toEqual([]);
  });

  it('a list fetched for A and stored after B signed in is dropped (reconcile)', async () => {
    const m = await load();
    m.signIn('a');
    await m.commit.reconcileServerTasks([makeTask({ _id: '1', title: 'A task' })], undefined, 'a');
    m.signOut();
    m.signIn('b');
    await m.cache.setCachedTasks([makeTask({ _id: '2', title: 'B task' })]);
    await m.commit.reconcileServerTasks([makeTask({ _id: '3', title: 'Late for A' })], undefined, 'a');
    expect(await titles(m)).toEqual(['B task']);
  });

  it('a settle or an adoption for A after B signed in changes nothing of B\'s', async () => {
    const m = await load();
    m.signIn('b');
    await m.cache.setCachedTasks([makeTask({ _id: '2', title: 'B task', pendingSync: true })]);
    await m.commit.settleRejectedLocalState('a');
    await m.commit.adoptServerAnswer({ ownerId: 'a', taskIds: [], snapshot: new Map(), apply: () => [makeTask({ _id: '3', title: 'Late for A' })] });
    expect(await titles(m)).toEqual(['B task']);
  });

  it('a local commit is queued and stored for the account that made it', async () => {
    const m = await load();
    m.signIn('a');
    await m.commit.commitLocalMutation({ derive: () => ({ tasks: [makeTask({ _id: 'local-1', title: 'Mine' })], actions: [{ type: 'create' as const, taskId: 'local-1', payload: { title: 'Mine' } }] }) });
    expect(await titles(m)).toEqual(['Mine']);
    expect(await m.queue.getSyncQueue('a')).toHaveLength(1);
    m.signOut();
    m.signIn('b');
    expect(await titles(m)).toEqual([]);
    expect(await m.queue.getSyncQueue('b')).toEqual([]);
  });
});

describe('another account\'s list is not a starting point for this one\'s own work', () => {
  const asAThenB = async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: 's1', title: 'A task', pendingSync: true })]);
    m.signOut();
    m.signIn('b');
    return m;
  };

  it('a local commit by B derives from an empty list, not from A\'s', async () => {
    const m = await asAThenB();
    const seen = vi.fn((stored: unknown[]) => ({ tasks: [makeTask({ _id: 'b1', title: 'B task' })], actions: [] as never[] }));
    await m.commit.commitLocalMutation({ derive: seen });
    expect(seen).toHaveBeenCalledWith([]);
    expect(await titles(m)).toEqual(['B task']);
  });

  it('a server list stored for B keeps nothing of A\'s, whatever is queued', async () => {
    const m = await asAThenB();
    const next = await m.commit.reconcileServerTasks([makeTask({ _id: 'b1', title: 'B task' })]);
    expect(next.map((t) => t.title)).toEqual(['B task']);
    expect(await titles(m)).toEqual(['B task']);
  });

  it('B\'s queued work on an id A also had does not pull A\'s copy back in', async () => {
    const m = await asAThenB();
    await m.db.offlineDb.set('sync_queue:b', [{ type: 'update', taskId: 's1', mutationId: 'm1', payload: {} }]);
    const next = await m.commit.reconcileServerTasks([makeTask({ _id: 's1', title: 'B copy' })]);
    expect(next.map((t) => t.title)).toEqual(['B copy']);
  });

  it('a transactional read named for A while B is signed in starts from nothing, not from A\'s list', async () => {
    const m = await asAThenB();
    const update = vi.fn((stored: unknown[]) => stored as never[]);
    await m.cache.updateCachedTasks(update, [], 'a');
    expect(update).toHaveBeenCalledWith([]);
  });

  it('a read that is in flight when the session changes returns nothing', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: '1', title: 'A task' })]);
    const realGet = m.db.offlineDb.get.bind(m.db.offlineDb);
    let switched = false;
    const spy = vi.spyOn(m.db.offlineDb, 'get').mockImplementation(async (key: string) => {
      const value = await realGet(key);
      if (key === 'tasks' && !switched) { switched = true; m.signOut(); m.signIn('b'); }
      return value as never;
    });
    expect(await m.cache.getCachedTasks('a')).toEqual([]);
    spy.mockRestore();
  });

  it('a settle for B does not carry A\'s tasks over', async () => {
    const m = await asAThenB();
    expect(await m.commit.settleRejectedLocalState()).toEqual([]);
  });
});

describe('a list stored before it named an owner', () => {
  const seedLegacy = async (m: M) => m.db.offlineDb.set('tasks', [makeTask({ _id: '1', title: 'Old list' })]);

  it('goes to the account whose session was restored', async () => {
    const m = await load();
    await seedLegacy(m);
    await m.list.claimLegacyTaskList('a');
    m.signIn('a');
    expect(await titles(m)).toEqual(['Old list']);
    m.signOut();
    m.signIn('b');
    expect(await titles(m)).toEqual([]);
  });

  it('is emptied when no session was restored, so whoever signs in next never sees it', async () => {
    const m = await load();
    await seedLegacy(m);
    await m.list.claimLegacyTaskList(null);
    m.signIn('a');
    expect(await titles(m)).toEqual([]);
    expect(await m.db.offlineDb.get('tasks')).toEqual([]);
  });

  it('does nothing once an owner is recorded, or when there is no list', async () => {
    const m = await load();
    await m.list.claimLegacyTaskList('a');
    m.signIn('a');
    await m.cache.setCachedTasks([makeTask({ _id: '1', title: 'Kept' })]);
    await m.list.claimLegacyTaskList(null);
    expect(await titles(m)).toEqual(['Kept']);
  });
});
