import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, PID } from './testSupport';

// The offline copy of project reads is account-scoped (projectCache.ts): real idb layer on fake-indexeddb, real auth store.
// Not proven: a real browser's IndexedDB.

const load = async () => {
  vi.resetModules();
  const auth = (await import('../store/authStore')).useAuthStore;
  return {
    auth,
    cache: await import('./projectCache'),
    db: await import('../offline/db'),
    signIn: (id: string) => auth.getState().setAuth({ token: `t-${id}`, user: { id, name: id, email: `${id}@x.test` } }),
    signOut: () => auth.getState().clearAuth(),
  };
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 30));
const allKeys = async (m: Awaited<ReturnType<typeof load>>) => {
  const seen: string[] = [];
  await m.db.offlineDb.removeWhere((key) => { seen.push(key); return false; });
  return seen.filter((key) => key.startsWith('project:')).sort();
};

beforeEach(() => {
  (globalThis as { indexedDB: IDBFactory }).indexedDB = new IDBFactory();
});

describe('who may read and write a saved project copy', () => {
  it('the signed-in account saves and reads its own copy, under keys naming it', async () => {
    const m = await load();
    m.signIn('a');
    const key = m.cache.projectKeys.detail('a', PID);
    expect(key).toBe(`project:a:${PID}:detail`);
    expect(await m.cache.writeProjectCache('a', key, makeProject())).toBe(true);
    expect((await m.cache.readProjectCache('a', key))?.data).toEqual(makeProject());
    expect(await allKeys(m)).toEqual([key]);
  });

  it('naming another account is not a key to its copy', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), [makeProject()]);
    m.signOut();
    m.signIn('b');
    expect(await m.cache.readProjectCache('a', m.cache.projectKeys.list('a'))).toBeNull();
    expect(await m.cache.readProjectCache('b', m.cache.projectKeys.list('a'))).toBeNull();
  });

  it('refuses a write for an account that is not signed in, and a key that is not the account\'s', async () => {
    const m = await load();
    m.signIn('b');
    expect(await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), [makeProject()])).toBe(false);
    expect(await m.cache.writeProjectCache('b', m.cache.projectKeys.list('a'), [makeProject()])).toBe(false);
    expect(await m.cache.writeProjectCache(null, 'project:b:list', [])).toBe(false);
    expect(await allKeys(m)).toEqual([]);
  });

  it('a read in flight when the session changes returns nothing', async () => {
    const m = await load();
    m.signIn('a');
    const key = m.cache.projectKeys.list('a');
    await m.cache.writeProjectCache('a', key, [makeProject()]);
    const realGet = m.db.offlineDb.get.bind(m.db.offlineDb);
    const spy = vi.spyOn(m.db.offlineDb, 'get').mockImplementation(async (k: string) => {
      const value = await realGet(k);
      m.auth.setState({ user: { id: 'b', name: 'b', email: 'b@x.test' } });
      return value as never;
    });
    expect(await m.cache.readProjectCache('a', key)).toBeNull();
    spy.mockRestore();
  });

  it('a value stored under the right key but tagged for another account is not read', async () => {
    const m = await load();
    m.signIn('b');
    await m.db.offlineDb.set(m.cache.projectKeys.list('b'), { accountId: 'a', savedAt: 'x', data: [makeProject()] });
    expect(await m.cache.readProjectCache('b', m.cache.projectKeys.list('b'))).toBeNull();
  });

  it('never touches the personal task list key', async () => {
    const m = await load();
    m.signIn('a');
    await m.db.offlineDb.set('tasks', ['mine']);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), []);
    await m.cache.clearProjectCache();
    expect(await m.db.offlineDb.get('tasks')).toEqual(['mine']);
  });
});

describe('the copy follows the session', () => {
  it('sign-out removes every project copy', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), [makeProject()]);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.members('a', PID), []);
    m.signOut();
    await flush();
    expect(await allKeys(m)).toEqual([]);
  });

  it('signing in as B removes what is left of A (a crash before sign-out), and keeps B\'s own', async () => {
    const m = await load();
    await m.db.offlineDb.set('project:a:list', { accountId: 'a', savedAt: 'x', data: [] });
    m.signIn('b');
    await flush();
    expect(await allKeys(m)).toEqual([]);
    await m.cache.writeProjectCache('b', m.cache.projectKeys.list('b'), []);
    m.signIn('b');
    await flush();
    expect(await allKeys(m)).toEqual(['project:b:list']);
  });

  it('a write begun for A that lands after sign-out puts nothing back', async () => {
    const m = await load();
    m.signIn('a');
    const late = m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), [makeProject()]);
    m.signOut();
    m.signIn('b');
    await late;
    await flush();
    expect(await m.cache.readProjectCache('b', m.cache.projectKeys.list('a'))).toBeNull();
    expect((await allKeys(m)).filter((k) => k.startsWith('project:a:'))).toEqual([]);
  });

  it('removing one project\'s copies leaves the list and other projects', async () => {
    const m = await load();
    m.signIn('a');
    const other = 'b'.repeat(24);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), []);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.detail('a', PID), makeProject());
    await m.cache.writeProjectCache('a', m.cache.projectKeys.members('a', PID), []);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.detail('a', other), makeProject({ id: other }));
    await m.cache.removeProjectCopies('a', PID);
    expect(await allKeys(m)).toEqual([`project:a:${other}:detail`, 'project:a:list']);
  });
});
