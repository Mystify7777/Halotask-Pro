import { offlineDb } from '../offline/db';
import { withStoreLock } from '../offline/storeLock';
import { useAuthStore } from '../store/authStore';

/**
 * The offline copy of project READS (Team/Projects P4a, spec D6/D14). Never the personal `tasks` key.
 *
 * Every key names its account: `project:<userId>:list`, `project:<userId>:<projectId>:detail`, `project:<userId>:<projectId>:members`,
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

/** The server said this project is not this account's (or is gone): its copies go too. Same rule as every other access. */
export function removeProjectCopies(accountId: string | null, projectId: string): Promise<void> {
  return withStoreLock(async () => {
    if (!accountId || signedIn() !== accountId) return;
    await offlineDb.removeWhere((key) => key === projectKeys.detail(accountId, projectId) || key === projectKeys.members(accountId, projectId));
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
