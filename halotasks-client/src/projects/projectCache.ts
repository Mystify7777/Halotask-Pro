import { offlineDb } from '../offline/db';
import { withStoreLock } from '../offline/storeLock';
import { useAuthStore } from '../store/authStore';

/**
 * The offline copy of project READS (Team/Projects P4a, spec D6/D14). Never the personal `tasks` key.
 *
 * Every key names its account: `project:<userId>:list`, `project:<userId>:<projectId>:detail`, `project:<userId>:<projectId>:members`, `project:<userId>:<projectId>:tasks`,
 * and every stored value repeats the account. Like the personal task list, an entry is only read, written or removed for the
 * SIGNED-IN account: the account a caller names is not a key to somebody else's entries. A copy is a convenience for reading
 * when the server cannot answer; it is never proof that the account may still see the project (the server's answer wins).
 *
 * Sign-out and a replaced session empty it (`clearProjectCache`, called by the auth store, so there is no second lifecycle).
 */

const PREFIX = 'project:';

export const projectKeys = {
  list: (accountId: string) => `${PREFIX}${accountId}:list`,
  detail: (accountId: string, projectId: string) => `${PREFIX}${accountId}:${projectId}:detail`,
  members: (accountId: string, projectId: string) => `${PREFIX}${accountId}:${projectId}:members`,
  /** The OPEN task list only (P5c, Q12). Closed and deleted lists are never saved. */
  tasks: (accountId: string, projectId: string) => `${PREFIX}${accountId}:${projectId}:tasks`,
};

type Entry<T> = { accountId: string; savedAt: string; data: T };
export type CachedCopy<T> = { data: T; savedAt: string };

const signedIn = (): string | null => useAuthStore.getState().user?.id || null;
const ownsKey = (accountId: string, key: string): boolean => key.startsWith(`${PREFIX}${accountId}:`);

export async function readProjectCache<T>(accountId: string | null, key: string): Promise<CachedCopy<T> | null> {
  if (!accountId || signedIn() !== accountId || !ownsKey(accountId, key)) return null;
  const entry = await offlineDb.get<Entry<T>>(key);
  // Re-checked after the read: the session may have changed while it was in flight.
  if (!entry || entry.accountId !== accountId || signedIn() !== accountId) return null;
  return { data: entry.data, savedAt: entry.savedAt };
}

/** False when nothing was written (not the signed-in account, or the key is not that account's). */
export function writeProjectCache<T>(accountId: string | null, key: string, data: T): Promise<boolean> {
  return withStoreLock(() =>
    offlineDb.transaction(async (tx) => {
      if (!accountId || signedIn() !== accountId || !ownsKey(accountId, key)) return false;
      await tx.put(key, { accountId, savedAt: new Date().toISOString(), data } satisfies Entry<T>);
      return true;
    }),
  );
}

/**
 * The server said (by its exact "Project not found") that this project is not this account's, or the account left it: its copies go
 * too, including its entry in the saved project LIST. Otherwise a removed member who is offline would still see the project's name.
 * Same rule as every other access: only for the signed-in account, serialized with every other cache operation.
 */
export function removeProjectCopies(accountId: string | null, projectId: string): Promise<void> {
  return withStoreLock(async () => {
    if (!accountId || signedIn() !== accountId) return;
    await offlineDb.removeWhere(
      (key) => key === projectKeys.detail(accountId, projectId) || key === projectKeys.members(accountId, projectId) || key === projectKeys.tasks(accountId, projectId),
    );
    await offlineDb.transaction(async (tx) => {
      if (signedIn() !== accountId) return;
      const listKey = projectKeys.list(accountId);
      const list = await tx.get<Entry<Array<{ id: string }>>>(listKey);
      if (!list || list.accountId !== accountId || !Array.isArray(list.data)) return;
      const kept = list.data.filter((project) => project?.id !== projectId);
      if (kept.length !== list.data.length) await tx.put(listKey, { ...list, data: kept } satisfies Entry<unknown>);
    });
  });
}

/**
 * The server just answered with this project (a settings change): its saved detail is replaced and its entry in the saved list is
 * updated in the same transaction, so the list shows it at once. Always from the SERVER's answer, never from the form's values.
 * The list keeps its own savedAt (the rest of it is no fresher than before); a missing list is not created. False when nothing was
 * written (not the signed-in account).
 */
export function saveProjectAnswer(accountId: string | null, project: { id: string }): Promise<boolean> {
  return withStoreLock(() =>
    offlineDb.transaction(async (tx) => {
      if (!accountId || signedIn() !== accountId) return false;
      await tx.put(projectKeys.detail(accountId, project.id), { accountId, savedAt: new Date().toISOString(), data: project } satisfies Entry<unknown>);
      const listKey = projectKeys.list(accountId);
      const list = await tx.get<Entry<Array<{ id: string }>>>(listKey);
      if (list && list.accountId === accountId && Array.isArray(list.data) && list.data.some((entry) => entry?.id === project.id)) {
        await tx.put(listKey, { ...list, data: list.data.map((entry) => (entry?.id === project.id ? project : entry)) } satisfies Entry<unknown>);
      }
      return true;
    }),
  );
}

/**
 * The caller handed the project's ownership over (a 204, or a re-read that proves it): what is saved about its role is out of date at
 * once. The saved detail and the saved list entry say `member` from now on, and the saved member list (which names the owner) goes.
 * Only for the signed-in account, in one transaction. Saved copies never enable controls anyway; this keeps them from saying owner.
 */
export function demoteSavedProject(accountId: string | null, projectId: string): Promise<void> {
  return withStoreLock(async () => {
    if (!accountId || signedIn() !== accountId) return;
    await offlineDb.transaction(async (tx) => {
      if (signedIn() !== accountId) return;
      const detailKey = projectKeys.detail(accountId, projectId);
      const detail = await tx.get<Entry<{ id: string; role: string }>>(detailKey);
      if (detail && detail.accountId === accountId && detail.data && detail.data.role === 'owner') {
        await tx.put(detailKey, { ...detail, data: { ...detail.data, role: 'member' } } satisfies Entry<unknown>);
      }
      const listKey = projectKeys.list(accountId);
      const list = await tx.get<Entry<Array<{ id: string; role: string }>>>(listKey);
      if (list && list.accountId === accountId && Array.isArray(list.data) && list.data.some((entry) => entry?.id === projectId && entry.role === 'owner')) {
        await tx.put(listKey, { ...list, data: list.data.map((entry) => (entry?.id === projectId ? { ...entry, role: 'member' } : entry)) } satisfies Entry<unknown>);
      }
    });
    await offlineDb.removeWhere((key) => signedIn() === accountId && key === projectKeys.members(accountId, projectId));
  });
}

/** The server said projects are not enabled: nothing of them stays. */
export function removeAllProjectCopiesFor(accountId: string | null): Promise<void> {
  return withStoreLock(async () => {
    if (!accountId || signedIn() !== accountId) return;
    await offlineDb.removeWhere((key) => ownsKey(accountId, key));
  });
}

/**
 * Called by the auth store: on sign-out (no `keep`) every project copy goes; on a new session only the new account's stay.
 * Serialized with every other cache operation, and writes are refused for anyone but the signed-in account, so a late
 * write cannot put something back.
 */
export function clearProjectCache(keepAccountId?: string): Promise<void> {
  return withStoreLock(() =>
    offlineDb.removeWhere((key) => key.startsWith(PREFIX) && !(keepAccountId && ownsKey(keepAccountId, key))),
  );
}
