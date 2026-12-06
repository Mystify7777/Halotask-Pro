import { useCallback, useEffect, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { readRefusal } from './projectResponses';
import { recordFeatureStatus } from './projectsFeature';
import { useOnline } from './useOnline';
import { readProjectCache, removeAllProjectCopiesFor, removeProjectCopies, writeProjectCache } from './projectCache';

/**
 * One read of project data: the server first, a saved copy only when the server cannot answer.
 *
 *   loading      nothing to show yet
 *   fresh        the server answered just now (and the answer was saved)
 *   cached       the server could not answer and a copy saved for THIS account is shown, with when it was saved
 *   error        the server could not answer and nothing is saved
 *   not-found    the server says this project is not this account's (the exact 404 "Project not found"): its saved copies are removed, never shown
 *   unavailable  the server has no projects feature (the exact route-missing 404 for this URL)
 *
 * Authorization is the server's: a saved copy is shown only after the server failed to answer (or the browser is offline),
 * and the exact "Project not found" beats any copy. Any OTHER answer (another 404, a 403, a 5xx) is unknown: it is treated as the
 * server not answering and never removes anything. A request belongs to the session that sent it: if the session was replaced or ended while it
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
  /** `feature`: the list, where only the exact route-missing 404 means projects are off. `project`: one project, where the exact "Project not found" means it is not this account's. */
  scope: 'feature' | 'project';
  projectId?: string;
  /** The URL exactly as the server will echo it in its route-missing answer ("Route <url> not found"), query string included. */
  routeUrl: string;
};

/** The last answer the SERVER itself gave for this read (not a saved copy), with the session it was obtained for. */
export type FreshSnapshot<T> = { generation: number; data: T };

export function useProjectRead<T>({ cacheKey, fetch, scope, projectId, routeUrl }: Options<T>): {
  state: ReadState<T>;
  reload: () => void;
  fresh: FreshSnapshot<T> | null;
  /** Shows an answer the server just gave (for this session and this read) without asking again. */
  adopt: (data: T) => void;
  /**
   * Forgets the last server answer of this read (`fresh` becomes null AT ONCE, in the same commit) and asks again. For something that
   * is known to have changed what the answer says about the caller (an ownership transfer): nothing that depends on `fresh` is
   * rendered again until a newer answer confirms it.
   */
  invalidate: () => void;
} {
  // A read belongs to a session: a new one (even for the same account) starts over.
  const sessionGeneration = useAuthStore((s) => s.sessionGeneration);
  // Every state is tagged with the session it was obtained for. For the one render between a session change and the effect that
  // restarts the read, the previous account's state must not be shown (or acted on) as if it were the new account's.
  // `fresh` is the last server answer of THIS session: kept across a re-read (so a screen can stay up while it reloads), replaced
  // by a newer answer, and dropped with the session. It is state, not a ref, so it is never mutated during render.
  // The tag also names WHAT was read (scope and project): the same component instance can be pointed at another project by the URL,
  // and the previous project's state must not be shown, or kept as the "fresh" one, for the new project.
  const identity = `${scope}:${projectId ?? ''}`;
  const [tagged, setTagged] = useState<{ generation: number; identity: string; state: ReadState<T>; fresh: T | null }>({ generation: sessionGeneration, identity, state: { kind: 'loading' }, fresh: null });
  const current_ = tagged.generation === sessionGeneration && tagged.identity === identity;
  const state: ReadState<T> = current_ ? tagged.state : { kind: 'loading' };
  const fresh: FreshSnapshot<T> | null = current_ && tagged.fresh !== null ? { generation: sessionGeneration, data: tagged.fresh } : null;
  const [attempt, setAttempt] = useState(0);
  const online = useOnline();

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    const { sessionGeneration: generation, user } = useAuthStore.getState();
    const accountId = user?.id || null;
    let cancelled = false;
    const current = () => !cancelled && useAuthStore.getState().sessionGeneration === generation;
    const setState = (next: ReadState<T>) =>
      setTagged((previous) => ({
        generation,
        identity,
        state: next,
        fresh: next.kind === 'fresh' ? next.data : previous.generation === generation && previous.identity === identity ? previous.fresh : null,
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
        const refusal = readRefusal(error, routeUrl);
        if (refusal === 'route-missing') {
          recordFeatureStatus('disabled', generation);
          await removeAllProjectCopiesFor(accountId);
          if (current()) setState({ kind: 'unavailable' });
          return;
        }
        if (refusal === 'project-not-found' && scope === 'project') {
          if (projectId) await removeProjectCopies(accountId, projectId);
          if (current()) setState({ kind: 'not-found' });
          return;
        }
        // 401 ends the session in the API client (the generation changes and this read is dropped above).
        // Network failure, 5xx, 429, a 403, any other 404 and anything else: unknown. The server could not answer; nothing is removed.
        await showSaved(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'unreachable');
      }
    })();

    return () => {
      cancelled = true;
    };
    // `fetch` and `cacheKey` are rebuilt every render by callers; the read restarts on what identifies it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, scope, attempt, online, sessionGeneration]);

  const adopt = useCallback(
    (data: T) =>
      setTagged((previous) => {
        const { sessionGeneration: now } = useAuthStore.getState();
        // Only for the session and the read it was obtained for; anything else changes nothing.
        if (previous.generation !== now || previous.identity !== identity) return previous;
        return { generation: now, identity, state: { kind: 'fresh', data }, fresh: data };
      }),
    [identity],
  );

  const invalidate = useCallback(() => {
    setTagged((previous) => {
      const { sessionGeneration: now } = useAuthStore.getState();
      if (previous.generation !== now || previous.identity !== identity) return previous;
      return { generation: now, identity, state: { kind: 'loading' }, fresh: null };
    });
    setAttempt((n) => n + 1);
  }, [identity]);

  return { state, reload, fresh, adopt, invalidate };
}
