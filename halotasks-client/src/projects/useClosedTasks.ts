import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { readRefusal } from './projectResponses';
import { asClosedPage } from './projectTaskReads';
import { projectService } from './projectService';
import { tasksClosedUrl } from './projectUrls';
import type { ProjectTask } from './types';
import { useOnline } from './useOnline';

export type ClosedState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; page: number; tasks: ProjectTask[]; total: number; hasMore: boolean; loadingMore: boolean; moreFailed: boolean }
  | { kind: 'error' }
  | { kind: 'not-found' }
  | { kind: 'unavailable' };

/**
 * The closed list of one project, paged (Q10). It is NEVER saved (Q12): it is read when the person asks for it, online only, and held
 * in memory for as long as the view is open. An answer belongs to the session and project that asked and to the view that is still
 * open; anything else is dropped unseen. A page that is not exactly the pinned shape is not believed (an error, nothing shown).
 */
export function useClosedTasks(projectId: string, enabled: boolean) {
  const generation = useAuthStore((s) => s.sessionGeneration);
  const online = useOnline();
  const [state, setState] = useState<ClosedState>({ kind: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    if (!enabled || !online) {
      setState({ kind: 'idle' });
      return;
    }
    const started = useAuthStore.getState().sessionGeneration;
    let cancelled = false;
    setState({ kind: 'loading' });
    void (async () => {
      try {
        const page = asClosedPage(await projectService.tasksClosed(projectId, 1), projectId, 1);
        if (cancelled || useAuthStore.getState().sessionGeneration !== started) return;
        setState(page ? { kind: 'ready', page: 1, tasks: page.tasks, total: page.total, hasMore: page.hasMore, loadingMore: false, moreFailed: false } : { kind: 'error' });
      } catch (error) {
        if (cancelled || useAuthStore.getState().sessionGeneration !== started) return;
        const refusal = readRefusal(error, tasksClosedUrl(projectId, 1));
        setState(refusal === 'project-not-found' ? { kind: 'not-found' } : refusal === 'route-missing' ? { kind: 'unavailable' } : { kind: 'error' });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, enabled, online, generation, attempt]);

  const more = useCallback(() => {
    const held = stateRef.current;
    if (held.kind !== 'ready' || !held.hasMore || held.loadingMore) return;
    const started = useAuthStore.getState().sessionGeneration;
    const next = held.page + 1;
    setState({ ...held, loadingMore: true, moreFailed: false });
    void (async () => {
      try {
        const page = asClosedPage(await projectService.tasksClosed(projectId, next), projectId, next);
        if (useAuthStore.getState().sessionGeneration !== started) return;
        setState((previous) => {
          if (previous.kind !== 'ready' || previous.page !== held.page) return previous;
          if (!page) return { ...previous, loadingMore: false, moreFailed: true };
          const have = new Set(previous.tasks.map((task) => task.id));
          return { ...previous, page: next, tasks: [...previous.tasks, ...page.tasks.filter((task) => !have.has(task.id))], total: page.total, hasMore: page.hasMore, loadingMore: false, moreFailed: false };
        });
      } catch {
        if (useAuthStore.getState().sessionGeneration !== started) return;
        setState((previous) => (previous.kind === 'ready' && previous.page === held.page ? { ...previous, loadingMore: false, moreFailed: true } : previous));
      }
    })();
  }, [projectId]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, more, retry, online };
}
