import axios from 'axios';
import { useCallback, useEffect, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { isProjectsRouteMissing, recordFeatureStatus } from './projectsFeature';
import { readProjectCache, removeAllProjectCopiesFor, removeProjectCopies, writeProjectCache } from './projectCache';

/**
 * One read of project data: the server first, a saved copy only when the server cannot answer.
 *
 *   loading      nothing to show yet
 *   fresh        the server answered just now (and the answer was saved)
 *   cached       the server could not answer and a copy saved for THIS account is shown, with when it was saved
 *   error        the server could not answer and nothing is saved
 *   not-found    the server says this project is not this account's (404/403): the saved copy is removed, never shown
 *   unavailable  the server has no projects feature (the route is not mounted)
 *
 * Authorization is the server's: a saved copy is shown only after the server failed to answer (or the browser is offline),
 * and a 404/403 beats any copy. A request belongs to the session that sent it: if the session was replaced or ended while it
 * was out, its answer is neither shown nor saved.
 */
export type ReadState<T> =
  | { kind: 'loading' }
  | { kind: 'fresh'; data: T }
  | { kind: 'cached'; data: T; savedAt: string; reason: 'offline' | 'unreachable' }
  | { kind: 'error'; reason: 'offline' | 'unreachable' }
  | { kind: 'not-found' }
  | { kind: 'unavailable' };

type Options<T> = {
  /** The cache key for an account, or null when this read has none. Changing it starts a new read. */
  cacheKey: (accountId: string) => string;
  fetch: () => Promise<T>;
  /** A 404 on the list means projects are off; on one project it means that project is not this account's. */
  scope: 'feature' | 'project';
  projectId?: string;
};

/** The last answer the SERVER itself gave for this read (not a saved copy), with the session it was obtained for. */
export type FreshSnapshot<T> = { generation: number; data: T };

export function useProjectRead<T>({ cacheKey, fetch, scope, projectId }: Options<T>): { state: ReadState<T>; reload: () => void; fresh: FreshSnapshot<T> | null } {
  // A read belongs to a session: a new one (even for the same account) starts over.
  const sessionGeneration = useAuthStore((s) => s.sessionGeneration);
  // Every state is tagged with the session it was obtained for. For the one render between a session change and the effect that
  // restarts the read, the previous account's state must not be shown (or acted on) as if it were the new account's.
  // `fresh` is the last server answer of THIS session: kept across a re-read (so a screen can stay up while it reloads), replaced
  // by a newer answer, and dropped with the session. It is state, not a ref, so it is never mutated during render.
  const [tagged, setTagged] = useState<{ generation: number; state: ReadState<T>; fresh: T | null }>({ generation: sessionGeneration, state: { kind: 'loading' }, fresh: null });
  const current_ = tagged.generation === sessionGeneration;
  const state: ReadState<T> = current_ ? tagged.state : { kind: 'loading' };
  const fresh: FreshSnapshot<T> | null = current_ && tagged.fresh !== null ? { generation: sessionGeneration, data: tagged.fresh } : null;
  const [attempt, setAttempt] = useState(0);
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false);

  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    const { sessionGeneration: generation, user } = useAuthStore.getState();
    const accountId = user?.id || null;
    let cancelled = false;
    const current = () => !cancelled && useAuthStore.getState().sessionGeneration === generation;
    const setState = (next: ReadState<T>) =>
      setTagged((previous) => ({
        generation,
        state: next,
        fresh: next.kind === 'fresh' ? next.data : previous.generation === generation ? previous.fresh : null,
      }));
    setState({ kind: 'loading' });

    const showSaved = async (reason: 'offline' | 'unreachable') => {
      const copy = accountId ? await readProjectCache<T>(accountId, cacheKey(accountId)) : null;
      if (!current()) return;
      setState(copy ? { kind: 'cached', data: copy.data, savedAt: copy.savedAt, reason } : { kind: 'error', reason });
    };

    void (async () => {
      if (!online) {
        await showSaved('offline');
        return;
      }
      try {
        const data = await fetch();
        if (!current()) return;
        setState({ kind: 'fresh', data });
        if (scope === 'feature') recordFeatureStatus('enabled', generation);
        if (accountId) await writeProjectCache(accountId, cacheKey(accountId), data);
      } catch (error) {
        if (!current()) return;
        const status = axios.isAxiosError(error) ? error.response?.status : undefined;
        if (status === 404 || (status === 403 && scope === 'project')) {
          if (scope === 'feature' || isProjectsRouteMissing(error)) {
            recordFeatureStatus('disabled', generation);
            await removeAllProjectCopiesFor(accountId);
            if (current()) setState({ kind: 'unavailable' });
          } else {
            if (projectId) await removeProjectCopies(accountId, projectId);
            if (current()) setState({ kind: 'not-found' });
          }
          return;
        }
        // 401 ends the session in the API client (the generation changes and this read is dropped above).
        // Network failure, 5xx, 429 and anything else: the server could not answer.
        await showSaved(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'unreachable');
      }
    })();

    return () => {
      cancelled = true;
    };
    // `fetch` and `cacheKey` are rebuilt every render by callers; the read restarts on what identifies it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, scope, attempt, online, sessionGeneration]);

  return { state, reload, fresh };
}
