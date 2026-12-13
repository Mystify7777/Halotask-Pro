import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { asActivityPage, sortedNewestFirst } from './projectActivityReads';
import { readRefusal } from './projectResponses';
import { projectService } from './projectService';
import { activityUrl } from './projectUrls';
import type { ActivityEntry } from './types';
import { useOnline } from './useOnline';

/** How often the feed asks for newer entries while the page is visible (D7, like the task list). */
export const ACTIVITY_POLL_MS = 45_000;

export type ActivityState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; entries: ActivityEntry[]; nextCursor: string | null; loadingMore: boolean; moreFailed: boolean }
  | { kind: 'error' }
  | { kind: 'not-found' }
  | { kind: 'unavailable' };

type View = { generation: number; projectId: string; run: number };
type Tagged = View & { state: ActivityState };
const IDLE: ActivityState = { kind: 'idle' };
const sameView = (a: View, b: View): boolean => a.generation === b.generation && a.projectId === b.projectId && a.run === b.run;

/**
 * Newer entries joined to what is held. When the new first page overlaps what is held the older pages stay; when it does not (more
 * than a page of new entries arrived) the held older pages would leave a hole, so the view starts again from the new first page.
 */
export function mergeNewer(held: { entries: ActivityEntry[]; nextCursor: string | null }, page: { entries: ActivityEntry[]; nextCursor: string | null }) {
  if (held.entries.length === 0) return { entries: page.entries, nextCursor: page.nextCursor };
  const have = new Set(held.entries.map((e) => e.id));
  const overlaps = page.entries.some((e) => have.has(e.id)) || page.nextCursor === null;
  if (!overlaps) return { entries: page.entries, nextCursor: page.nextCursor };
  const fresh = new Set(page.entries.map((e) => e.id));
  const kept = page.nextCursor === null ? [] : held.entries.filter((e) => !fresh.has(e.id));
  return { entries: sortedNewestFirst([...page.entries, ...kept]), nextCursor: page.nextCursor === null ? null : held.nextCursor };
}

/**
 * The activity feed of one project (P6e). Never saved (the feed is a pure read, online only, like the closed task list): held in memory
 * for as long as the view is open. Every piece of state is tagged with the session, the project and the view (`run`) it was obtained
 * for and is hidden IN RENDER unless the tag is the current one; an answer that finishes after the session, project or view changed
 * changes nothing. A page that is not exactly the pinned shape is not believed (an error, nothing shown).
 *
 * A light poll asks for the newest page again while the page is visible, the browser is online and a read is on screen, never two at
 * once. A poll that fails or is not believed changes nothing; a poll that proves the project is gone (or projects are off) restarts the
 * read, which does the saying. The poll never changes what a person is reading below the top: older pages stay where they are.
 */
export function useProjectActivity(projectId: string, limit: number, enabled = true) {
  const generation = useAuthStore((s) => s.sessionGeneration);
  const online = useOnline();
  const [tagged, setTagged] = useState<Tagged>({ generation, projectId, run: 0, state: IDLE });
  const [attempt, setAttempt] = useState(0);
  const runs = useRef(0);
  const taggedRef = useRef(tagged);
  taggedRef.current = tagged;

  const state: ActivityState = enabled && online && tagged.generation === generation && tagged.projectId === projectId ? tagged.state : IDLE;
  const ready = state.kind === 'ready';

  useEffect(() => {
    const view: View = { generation: useAuthStore.getState().sessionGeneration, projectId, run: ++runs.current };
    const put = (next: ActivityState) => setTagged({ ...view, state: next });
    if (!enabled || !online) {
      put(IDLE);
      return;
    }
    const live = () => runs.current === view.run && useAuthStore.getState().sessionGeneration === view.generation;
    put({ kind: 'loading' });
    void (async () => {
      try {
        const page = asActivityPage(await projectService.activity(projectId, limit), limit);
        if (!live()) return;
        put(page ? { kind: 'ready', entries: page.entries, nextCursor: page.nextCursor, loadingMore: false, moreFailed: false } : { kind: 'error' });
      } catch (error) {
        if (!live()) return;
        const refusal = readRefusal(error, activityUrl(projectId, limit));
        put(refusal === 'project-not-found' ? { kind: 'not-found' } : refusal === 'route-missing' ? { kind: 'unavailable' } : { kind: 'error' });
      }
    })();
    return () => {
      if (runs.current === view.run) runs.current += 1;
    };
  }, [projectId, limit, enabled, online, generation, attempt]);

  // The poll belongs to the view that was on screen when it started (the same run), and goes away with it.
  useEffect(() => {
    if (!ready) return;
    const held = taggedRef.current;
    const view: View = { generation: held.generation, projectId: held.projectId, run: held.run };
    let busy = false;
    const live = () => runs.current === view.run && useAuthStore.getState().sessionGeneration === view.generation;
    const poll = async () => {
      if (busy || typeof document === 'undefined' || document.visibilityState !== 'visible' || !live()) return;
      busy = true;
      try {
        const page = asActivityPage(await projectService.activity(view.projectId, limit), limit);
        if (!live() || !page) return;
        setTagged((previous) => {
          if (!sameView(previous, view) || previous.state.kind !== 'ready') return previous;
          const merged = mergeNewer(previous.state, page);
          return { ...previous, state: { ...previous.state, ...merged } };
        });
      } catch (error) {
        if (!live()) return;
        if (readRefusal(error, activityUrl(view.projectId, limit)) !== 'unknown') setAttempt((n) => n + 1);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void poll(), ACTIVITY_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, projectId, limit, generation, attempt]);

  const more = useCallback(() => {
    const held = taggedRef.current;
    const now = useAuthStore.getState().sessionGeneration;
    if (held.projectId !== projectId || held.generation !== now || held.run !== runs.current) return;
    if (held.state.kind !== 'ready' || held.state.nextCursor === null || held.state.loadingMore) return;
    const view: View = { generation: held.generation, projectId: held.projectId, run: held.run };
    const cursor = held.state.nextCursor;
    // Marked at once (not only after the next render): a second call in the same tick must see that one is already out.
    taggedRef.current = { ...held, state: { ...held.state, loadingMore: true, moreFailed: false } };
    const apply = (change: (r: Extract<ActivityState, { kind: 'ready' }>) => ActivityState) =>
      setTagged((previous) => {
        if (!sameView(previous, view) || previous.state.kind !== 'ready' || previous.state.nextCursor !== cursor) return previous;
        if (useAuthStore.getState().sessionGeneration !== view.generation) return previous;
        return { ...previous, state: change(previous.state) };
      });
    apply((r) => ({ ...r, loadingMore: true, moreFailed: false }));
    void (async () => {
      try {
        const page = asActivityPage(await projectService.activity(view.projectId, limit, cursor), limit);
        apply((r) => {
          if (!page) return { ...r, loadingMore: false, moreFailed: true };
          const have = new Set(r.entries.map((e) => e.id));
          return { kind: 'ready', entries: [...r.entries, ...page.entries.filter((e) => !have.has(e.id))], nextCursor: page.nextCursor, loadingMore: false, moreFailed: false };
        });
      } catch (error) {
        // The same two 404s as the first read and the poll: access ended or the project is gone. Restart the read, which says so;
        // anything else (no answer, a failure) keeps what is shown and offers another try.
        const live = runs.current === view.run && useAuthStore.getState().sessionGeneration === view.generation;
        if (live && readRefusal(error, activityUrl(view.projectId, limit, cursor)) !== 'unknown') setAttempt((n) => n + 1);
        else apply((r) => ({ ...r, loadingMore: false, moreFailed: true }));
      }
    })();
  }, [projectId, limit]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, more, retry, online };
}
