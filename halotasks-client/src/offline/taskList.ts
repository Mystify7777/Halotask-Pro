import { useAuthStore } from '../store/authStore';
import type { Task } from '../types/task';
import { offlineDb } from './db';
import { TASKS_KEY, withStoreLock } from './storeLock';

/**
 * Whose the stored personal task list is. The list keeps its one key (`tasks`, D17); this key beside it names the account
 * it belongs to, and the two are only ever read and written together, in one transaction. The rules:
 *   - only the owner reads it. To everyone else, and to nobody signed in, there is no stored list;
 *   - the owner may always write it. Another account takes it over by writing, and only while it is the signed-in one,
 *     so work an earlier account left running can never replace the list of whoever came after.
 * Taking over replaces the previous account's list. Its unsent changes are not lost: each account has its own sync queue.
 * It does not protect against a tab still running code from before this key existed.
 */
export const TASKS_OWNER_KEY = 'tasks_owner';

type Tx = Parameters<Parameters<typeof offlineDb.transaction>[0]>[0];

const signedInAccount = (): string | null => useAuthStore.getState().user?.id || null;

/** The stored list as `accountId` may see it; null when it has none. Call inside a transaction. */
export const readTaskList = async (tx: Tx, accountId: string | null): Promise<Task[] | null> => {
  // Like a write, a read is only ever for the signed-in account: the id a caller passes is not a key to someone else's list.
  if (!accountId || signedInAccount() !== accountId) return null;
  if ((await tx.get<string>(TASKS_OWNER_KEY)) !== accountId) return null;
  return tx.get<Task[]>(TASKS_KEY);
};

/** Stores `tasks` as `accountId`'s list, only while `accountId` is the signed-in account; false when nothing was written. Call inside a transaction. */
export const writeTaskList = async (tx: Tx, accountId: string | null, tasks: Task[]): Promise<boolean> => {
  // Only the signed-in account writes. Work begun for an account that has since signed out is refused whether or not the
  // next account has stored anything yet: the rule must not depend on who got to the slot first.
  if (!accountId || signedInAccount() !== accountId) return false;
  await tx.put(TASKS_OWNER_KEY, accountId);
  await tx.put(TASKS_KEY, tasks);
  return true;
};

/**
 * A list stored before the owner key existed names nobody. Run once during startup:
 * it goes to the account whose session was restored from this device (so an offline start after an update still shows the
 * tasks), and with no restored session it is emptied, because a later sign-in could be anyone. It is serialized through the
 * store lock, so concurrent list operations cannot observe the migration half done.
 */
export const claimLegacyTaskList = (restoredAccountId: string | null): Promise<void> =>
  withStoreLock(() =>
    offlineDb.transaction(async (tx) => {
      if ((await tx.get<string>(TASKS_OWNER_KEY)) !== null) return;
      if ((await tx.get<Task[]>(TASKS_KEY)) === null) return;
      await tx.put(TASKS_OWNER_KEY, restoredAccountId ?? '');
      if (!restoredAccountId) await tx.put(TASKS_KEY, []);
    }),
  );
