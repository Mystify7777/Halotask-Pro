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

/** What a piece of state was obtained for: the session, the project and the one open view (every start of a read is a new `run`). */
type Tagged = { generation: number; projectId: string; run: number; state: ClosedState };
type View = { generation: number; projectId: string; run: number };
const IDLE: ClosedState = { kind: 'idle' };
const sameView = (a: View, b: View): boolean => a.generation === b.generation && a.projectId === b.projectId && a.run === b.run;

/**
 * The closed list of one project, paged (Q10). It is NEVER saved (Q12): it is read when the person asks for it, online only, and held
 * in memory for as long as the view is open.
 *
 * Every piece of state is tagged with the session, the project and the view (`run`) it was obtained for, and what is returned is
 * hidden IN RENDER, before any effect runs, unless the tag is the current one: for the render between a project or session change
 * and the effect that restarts the read, the previous project's (or account's) tasks are never returned. A request, the first page
 * or a later one, belongs to the view that started it: its answer, success or failure, changes nothing once the session, the project
 * or the view is no longer the same (closing the closed list, going offline and starting over each end a view). A page that is not
 * exactly the pinned shape is not believed (an error, nothing shown).
 */
export function useClosedTasks(projectId: string, enabled: boolean) {
  const generation = useAuthStore((s) => s.sessionGeneration);
  const online = useOnline();
  const [tagged, setTagged] = useState<Tagged>({ generation, projectId, run: 0, state: IDLE });
  const [attempt, setAttempt] = useState(0);
  const runs = useRef(0);
  const taggedRef = useRef(tagged);
  taggedRef.current = tagged;

  const state: ClosedState = enabled && online && tagged.generation === generation && tagged.projectId === projectId ? tagged.state : IDLE;

  useEffect(() => {
    const view: View = { generation: useAuthStore.getState().sessionGeneration, projectId, run: ++runs.current };
    const put = (next: ClosedState) => setTagged({ ...view, state: next });
    if (!enabled || !online) {
      put(IDLE);
      return;
    }
    const live = () => runs.current === view.run && useAuthStore.getState().sessionGeneration === view.generation;
    put({ kind: 'loading' });
    void (async () => {
      try {
        const page = asClosedPage(await projectService.tasksClosed(projectId, 1), projectId, 1);
        if (!live()) return;
        put(page ? { kind: 'ready', page: 1, tasks: page.tasks, total: page.total, hasMore: page.hasMore, loadingMore: false, moreFailed: false } : { kind: 'error' });
      } catch (error) {
        if (!live()) return;
        const refusal = readRefusal(error, tasksClosedUrl(projectId, 1));
        put(refusal === 'project-not-found' ? { kind: 'not-found' } : refusal === 'route-missing' ? { kind: 'unavailable' } : { kind: 'error' });
      }
    })();
    return () => {
      // Ends this view: nothing it still has in flight may change anything (a later view has its own number).
      if (runs.current === view.run) runs.current += 1;
    };
  }, [projectId, enabled, online, generation, attempt]);

  const more = useCallback(() => {
    const held = taggedRef.current;
    const now = useAuthStore.getState().sessionGeneration;
    // Only for the view that is on screen: this project, this session, and the view that is still open.
    if (held.projectId !== projectId || held.generation !== now || held.run !== runs.current) return;
    if (held.state.kind !== 'ready' || !held.state.hasMore || held.state.loadingMore) return;
    const view: View = { generation: held.generation, projectId: held.projectId, run: held.run };
    const fromPage = held.state.page;
    const next = fromPage + 1;
    // Applies only to the very state the request started from; anything else (another project, session or view) is left alone.
    const apply = (change: (ready: Extract<ClosedState, { kind: 'ready' }>) => ClosedState) =>
      setTagged((previous) => {
        if (!sameView(previous, view) || previous.state.kind !== 'ready' || previous.state.page !== fromPage) return previous;
        if (useAuthStore.getState().sessionGeneration !== view.generation) return previous;
        return { ...previous, state: change(previous.state) };
      });
    apply((ready) => ({ ...ready, loadingMore: true, moreFailed: false }));
    void (async () => {
      try {
        const page = asClosedPage(await projectService.tasksClosed(view.projectId, next), view.projectId, next);
        apply((ready) => {
          if (!page) return { ...ready, loadingMore: false, moreFailed: true };
          const have = new Set(ready.tasks.map((task) => task.id));
          return { ...ready, page: next, tasks: [...ready.tasks, ...page.tasks.filter((task) => !have.has(task.id))], total: page.total, hasMore: page.hasMore, loadingMore: false, moreFailed: false };
        });
      } catch {
        apply((ready) => ({ ...ready, loadingMore: false, moreFailed: true }));
      }
    })();
  }, [projectId]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, more, retry, online };
}
