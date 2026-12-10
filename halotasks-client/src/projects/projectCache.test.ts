import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeMember, makeProject, PID } from './testSupport';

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
    expect(((await m.cache.readProjectCache('a', m.cache.projectKeys.list('a'))) as { data: unknown[] }).data).toEqual([]); // the list had no entry for PID
  });
});

describe('saved list entries follow what the server said', () => {
  const other = 'b'.repeat(24);
  const listOf = async (m: Awaited<ReturnType<typeof load>>, account = 'a') => ((await m.cache.readProjectCache(account, m.cache.projectKeys.list(account))) as { data: Array<{ id: string; name: string }>; savedAt: string } | null);

  it('removing a project removes its entry from the saved list, and only that one; the list keeps its savedAt', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), [makeProject(), makeProject({ id: other, name: 'Other' })]);
    const before = (await listOf(m))!.savedAt;
    await flush();
    await m.cache.removeProjectCopies('a', PID);
    const after = (await listOf(m))!;
    expect(after.data.map((p) => p.id)).toEqual([other]);
    expect(after.savedAt).toBe(before);
  });

  it('removing a project when there is no saved list creates none', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.removeProjectCopies('a', PID);
    expect(await allKeys(m)).toEqual([]);
  });

  it('another account\'s saved list is never pruned: the account named is not a key', async () => {
    const m = await load();
    m.signIn('b');
    await flush(); // signing in clears what is left of other accounts; plant A's list after that
    await m.db.offlineDb.set('project:a:list', { accountId: 'a', savedAt: 'x', data: [makeProject()] });
    await m.cache.removeProjectCopies('a', PID);
    expect(((await m.db.offlineDb.get('project:a:list')) as { data: unknown[] }).data).toHaveLength(1);
  });

  it('saving the server\'s answer replaces the detail and the matching list entry, adds no entry and no list', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), [makeProject(), makeProject({ id: other, name: 'Other' })]);
    const before = (await listOf(m))!.savedAt;
    await flush();
    expect(await m.cache.saveProjectAnswer('a', makeProject({ name: 'Renamed' }))).toBe(true);
    const list = (await listOf(m))!;
    expect(list.data.map((p) => p.name)).toEqual(['Renamed', 'Other']);
    expect(list.savedAt).toBe(before);
    expect(((await m.cache.readProjectCache('a', m.cache.projectKeys.detail('a', PID))) as { data: { name: string } }).data.name).toBe('Renamed');

    const stranger = makeProject({ id: 'c'.repeat(24), name: 'Not in the list' });
    await m.cache.saveProjectAnswer('a', stranger);
    expect((await listOf(m))!.data).toHaveLength(2);
  });

  it('saving creates no list when there was none, and writes nothing for an account that is not signed in', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.saveProjectAnswer('a', makeProject());
    expect(await allKeys(m)).toEqual([m.cache.projectKeys.detail('a', PID)]);
    expect(await m.cache.saveProjectAnswer('b', makeProject())).toBe(false);
    expect(await m.cache.saveProjectAnswer(null, makeProject())).toBe(false);
    expect(await allKeys(m)).toEqual([m.cache.projectKeys.detail('a', PID)]);
  });
});

describe('after an ownership transfer the saved copies stop saying owner', () => {
  const other = 'c'.repeat(24);
  const listOf = async (m: Awaited<ReturnType<typeof load>>) => ((await m.cache.readProjectCache('a', m.cache.projectKeys.list('a'))) as { data: Array<{ id: string; name: string; role: string }>; savedAt: string } | null);
  const mine = (over: Record<string, unknown> = {}) => makeProject({ role: 'owner', ...over });

  it('detail and list entry say member, the saved member list goes, other projects and the list timestamp stay', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.list('a'), [mine(), mine({ id: other, name: 'Other' })]);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.detail('a', PID), mine());
    await m.cache.writeProjectCache('a', m.cache.projectKeys.members('a', PID), [makeMember()]);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.members('a', other), [makeMember()]);
    const before = (await listOf(m))!.savedAt;
    await m.cache.demoteSavedProject('a', PID);
    const list = (await listOf(m))!;
    expect(list.data.map((p) => [p.name, p.role])).toEqual([['Apollo', 'member'], ['Other', 'owner']]);
    expect(list.savedAt).toBe(before);
    expect(((await m.cache.readProjectCache('a', m.cache.projectKeys.detail('a', PID))) as { data: { role: string } }).data.role).toBe('member');
    expect(await m.cache.readProjectCache('a', m.cache.projectKeys.members('a', PID))).toBeNull();
    expect(await m.cache.readProjectCache('a', m.cache.projectKeys.members('a', other))).not.toBeNull();
  });

  it('creates nothing that was not saved, and writes nothing for an account that is not signed in', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.demoteSavedProject('a', PID);
    expect(await allKeys(m)).toEqual([]);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.detail('a', PID), mine());
    await m.cache.demoteSavedProject('b', PID);
    await m.cache.demoteSavedProject(null, PID);
    expect(((await m.cache.readProjectCache('a', m.cache.projectKeys.detail('a', PID))) as { data: { role: string } }).data.role).toBe('owner');
  });
});

describe('the open task list copy (P5c)', () => {
  const OTHER = 'b'.repeat(24);
  it('has its own key naming the account and the project, never the personal tasks key', async () => {
    const m = await load();
    expect(m.cache.projectKeys.tasks('a', PID)).toBe(`project:a:${PID}:tasks`);
    expect(m.cache.projectKeys.tasks('a', PID)).not.toBe('tasks');
  });

  it('leaving or losing a project removes its saved task list, and only that project\'s', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.tasks('a', PID), { tasks: [], version: '2.1.0.0.0.0' });
    await m.cache.writeProjectCache('a', m.cache.projectKeys.tasks('a', OTHER), { tasks: [], version: '2.1.0.0.0.0' });
    await m.cache.writeProjectCache('a', m.cache.projectKeys.detail('a', PID), makeProject());
    await m.cache.removeProjectCopies('a', PID);
    expect(await allKeys(m)).toEqual([`project:a:${OTHER}:tasks`]);
  });

  it('sign-out, a replaced session and "projects are off" remove it', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.tasks('a', PID), { tasks: [], version: 'v1' });
    await m.cache.removeAllProjectCopiesFor('a');
    expect(await allKeys(m)).toEqual([]);
    await m.cache.writeProjectCache('a', m.cache.projectKeys.tasks('a', PID), { tasks: [], version: 'v1' });
    m.signOut();
    await flush();
    expect(await allKeys(m)).toEqual([]);
    await m.db.offlineDb.set(`project:a:${PID}:tasks`, { accountId: 'a', savedAt: 'x', data: { tasks: [], version: 'v1' } });
    m.signIn('b');
    await flush();
    expect(await allKeys(m)).toEqual([]);
  });

  it('is never read or written for another account', async () => {
    const m = await load();
    m.signIn('a');
    await m.cache.writeProjectCache('a', m.cache.projectKeys.tasks('a', PID), { tasks: [], version: 'v1' });
    m.signOut();
    m.signIn('b');
    expect(await m.cache.readProjectCache('b', m.cache.projectKeys.tasks('a', PID))).toBeNull();
    expect(await m.cache.writeProjectCache('b', m.cache.projectKeys.tasks('a', PID), { tasks: [], version: 'v1' })).toBe(false);
  });
});
