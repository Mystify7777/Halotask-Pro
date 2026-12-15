import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../store/authStore';
import { asMyWork, type MyWork } from './myWorkReads';
import { readRefusal } from './projectResponses';
import { projectService } from './projectService';
import { ME_WORK_URL } from './projectUrls';
import { useOnline } from './useOnline';

/** How often My Work asks again while the page is visible (like the task list and the feed). */
export const MY_WORK_POLL_MS = 45_000;

export type MyWorkState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'ready'; work: MyWork['work']; truncated: boolean }
  | { kind: 'error' }
  | { kind: 'unavailable' };

type View = { generation: number; run: number };
type Tagged = View & { state: MyWorkState };
const IDLE: MyWorkState = { kind: 'idle' };

/**
 * The viewer's open work across their projects (P7b). A pure read, online only, NEVER saved (an offline copy would show work as if it
 * were current, and My Work is a projection, never a list of its own). Held in memory while the page is open. Every piece of state is
 * tagged with the session and the view (`run`) it was obtained for and hidden IN RENDER unless the tag is the current one; an answer
 * that finishes after the session or the view changed changes nothing. An answer that is not exactly the pinned shape is not believed
 * (an error, nothing shown). The server's exact route-missing 404 means projects are off here. There is no `known` token: every
 * read is the whole answer.
 *
 * A light poll asks again while the page is visible, the browser is online and an answer is on screen, never two at once; a poll
 * that fails or is not believed changes nothing, and one that finds projects off restarts the read, which does the saying.
 */
export function useMyWork(enabled = true) {
  const generation = useAuthStore((s) => s.sessionGeneration);
  const online = useOnline();
  const [tagged, setTagged] = useState<Tagged>({ generation, run: 0, state: IDLE });
  const [attempt, setAttempt] = useState(0);
  const runs = useRef(0);
  const taggedRef = useRef(tagged);
  taggedRef.current = tagged;

  const state: MyWorkState = enabled && online && tagged.generation === generation ? tagged.state : IDLE;
  const ready = state.kind === 'ready';

  useEffect(() => {
    const view: View = { generation: useAuthStore.getState().sessionGeneration, run: ++runs.current };
    const put = (next: MyWorkState) => setTagged({ ...view, state: next });
    if (!enabled || !online) {
      put(IDLE);
      return;
    }
    const live = () => runs.current === view.run && useAuthStore.getState().sessionGeneration === view.generation;
    put({ kind: 'loading' });
    void (async () => {
      try {
        const answer = asMyWork(await projectService.myWork());
        if (!live()) return;
        put(answer ? { kind: 'ready', work: answer.work, truncated: answer.truncated } : { kind: 'error' });
      } catch (error) {
        if (!live()) return;
        put(readRefusal(error, ME_WORK_URL) === 'route-missing' ? { kind: 'unavailable' } : { kind: 'error' });
      }
    })();
    return () => {
      if (runs.current === view.run) runs.current += 1;
    };
  }, [enabled, online, generation, attempt]);

  // The poll belongs to the view that was on screen when it started (the same run), and goes away with it.
  useEffect(() => {
    if (!ready) return;
    const held = taggedRef.current;
    const view: View = { generation: held.generation, run: held.run };
    let busy = false;
    const live = () => runs.current === view.run && useAuthStore.getState().sessionGeneration === view.generation;
    const poll = async () => {
      if (busy || typeof document === 'undefined' || document.visibilityState !== 'visible' || !live()) return;
      busy = true;
      try {
        const answer = asMyWork(await projectService.myWork());
        if (!live() || !answer) return;
        setTagged((previous) => (previous.generation === view.generation && previous.run === view.run && previous.state.kind === 'ready' ? { ...previous, state: { kind: 'ready', work: answer.work, truncated: answer.truncated } } : previous));
      } catch (error) {
        if (!live()) return;
        if (readRefusal(error, ME_WORK_URL) === 'route-missing') setAttempt((n) => n + 1);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void poll(), MY_WORK_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready, generation, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { state, retry, online };
}
