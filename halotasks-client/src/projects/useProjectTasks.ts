import { useEffect } from 'react';
import { useAuthStore } from '../store/authStore';
import { writeProjectCache, projectKeys } from './projectCache';
import { readRefusal } from './projectResponses';
import { asOpenTaskList, isUnchanged, UnexpectedTaskAnswer } from './projectTaskReads';
import { projectService } from './projectService';
import { tasksKnownUrl, tasksOpenUrl } from './projectUrls';
import type { OpenTaskList } from './types';
import { useOnline } from './useOnline';
import { useProjectRead } from './useProjectRead';

/** How often the open list asks "has anything changed?" while the page is visible (Q11). */
export const TASK_POLL_MS = 45_000;

/**
 * The open task list of one project: the shared read (server first, the saved copy only when the server cannot answer) plus a light
 * poll. The poll sends the version it holds (`?known=`) and the server answers `{unchanged, version}` or the whole list. It runs only
 * while the page is visible, the browser is online and the last answer came from the SERVER (never on a saved copy), never two at
 * once, and an answer belongs to the session and project that asked: a replaced session or another project drops it unseen.
 * A poll that fails changes nothing on screen (the list on screen is simply as old as its last answer); a poll that proves the project
 * is gone, or projects are off, restarts the full read, which does the removing.
 */
export function useProjectTasks(projectId: string) {
  const read = useProjectRead<OpenTaskList>({
    scope: 'project',
    routeUrl: tasksOpenUrl(projectId),
    projectId,
    cacheKey: (account) => projectKeys.tasks(account, projectId),
    fetch: async () => {
      const list = asOpenTaskList(await projectService.tasksOpen(projectId), projectId);
      if (!list) throw new UnexpectedTaskAnswer();
      return list;
    },
  });
  const online = useOnline();
  const sessionGeneration = useAuthStore((s) => s.sessionGeneration);
  const { adopt, reload } = read;
  const version = read.state.kind === 'fresh' ? read.state.data.version : null;

  useEffect(() => {
    if (version === null || !online) return;
    const { sessionGeneration: generation, user } = useAuthStore.getState();
    const accountId = user?.id || null;
    let cancelled = false;
    let busy = false; // per effect: a stale request finishing late cannot free a newer one
    const current = () => !cancelled && useAuthStore.getState().sessionGeneration === generation;

    const poll = async () => {
      if (busy || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
      busy = true;
      try {
        const answer = await projectService.tasksKnown(projectId, version);
        if (!current()) return;
        if (isUnchanged(answer, version)) return;
        const list = asOpenTaskList(answer, projectId);
        if (!list) return; // not believed: the list on screen stays as it is
        adopt(list);
        if (accountId) await writeProjectCache(accountId, projectKeys.tasks(accountId, projectId), list);
      } catch (error) {
        if (!current()) return;
        const refusal = readRefusal(error, tasksKnownUrl(projectId, version));
        if (refusal !== 'unknown') reload();
      } finally {
        busy = false;
      }
    };

    const timer = setInterval(() => void poll(), TASK_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [version, online, projectId, sessionGeneration, adopt, reload]);

  return read;
}
