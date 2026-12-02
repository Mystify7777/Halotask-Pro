import { AuthUser } from '../types/auth';
import { Task } from '../types/task';
import { offlineDb } from './db';
import { useAuthStore } from '../store/authStore';
import { TASKS_KEY, withStoreLock } from './storeLock';
import { readTaskList, TASKS_OWNER_KEY, writeTaskList } from './taskList';

const AUTH_USER_KEY = 'auth_user';
const LAST_SYNC_KEY = 'last_sync';

const signedIn = (): string | null => useAuthStore.getState().user?.id || null;

// Every access names an account (by default the signed-in one) and goes through the owner rules in taskList.ts. Reads and
// writes take the store lock, so neither can land in the middle of a local mutation's transaction (Issue #57).
// A plain read, as before (no lock, so it never waits behind a write). The list and its owner are written together, so a read
// that saw the same owner before and after the list cannot have mixed two accounts' data; otherwise it reads again.
export const getCachedTasks = async (accountId: string | null = signedIn()): Promise<Task[]> => {
  if (!accountId || signedIn() !== accountId) return [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = await offlineDb.get<string>(TASKS_OWNER_KEY);
    if (before !== accountId) return [];
    const list = await offlineDb.get<Task[]>(TASKS_KEY);
    if ((await offlineDb.get<string>(TASKS_OWNER_KEY)) === before) return signedIn() === accountId ? (list ?? []) : [];
  }
  return [];
};

// Prefer `updateCachedTasks`, which derives the new list from what is stored; this replaces the list outright.
export const setCachedTasks = (tasks: Task[], accountId: string | null = signedIn()): Promise<void> =>
  withStoreLock(() =>
    offlineDb.transaction(async (tx) => {
      await writeTaskList(tx, accountId, tasks);
    }),
  );

/**
 * Applies `update` to `accountId`'s stored task list inside one transaction and returns the result. The list is read in the
 * transaction that replaces it, so concurrent updates (this page's, or another tab's) are applied one after the other and
 * none overwrites another. `seed` is the list to start from only when the account has none stored. Pass the account the
 * caller's work belongs to whenever that work crossed an await: if another account has taken the list since, nothing is stored.
 */
export const updateCachedTasks = (
  update: (stored: Task[]) => Task[],
  seed: Task[] = [],
  accountId: string | null = signedIn(),
): Promise<Task[]> =>
  withStoreLock(() =>
    offlineDb.transaction(async (tx) => {
      const next = update((await readTaskList(tx, accountId)) ?? seed);
      await writeTaskList(tx, accountId, next);
      return next;
    }),
  );

export const getCachedAuthUser = async (): Promise<AuthUser | null> => {
  return await offlineDb.get<AuthUser>(AUTH_USER_KEY);
};

export const setCachedAuthUser = async (user: AuthUser): Promise<void> => {
  await offlineDb.set(AUTH_USER_KEY, user);
};

export const clearCachedAuthUser = async (): Promise<void> => {
  await offlineDb.remove(AUTH_USER_KEY);
};

export const getLastSyncTimestamp = async (): Promise<string | null> => {
  return await offlineDb.get<string>(LAST_SYNC_KEY);
};

export const setLastSyncTimestamp = async (timestamp: string): Promise<void> => {
  await offlineDb.set(LAST_SYNC_KEY, timestamp);
};
