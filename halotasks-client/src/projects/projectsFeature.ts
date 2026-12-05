import { useEffect } from 'react';
import { create } from 'zustand';
import { useAuthStore } from '../store/authStore';
import { projectKeys, readProjectCache, removeAllProjectCopiesFor, writeProjectCache } from './projectCache';
import { isRouteMissing } from './projectResponses';
import { projectService } from './projectService';
import { LIST_URL } from './projectUrls';

/**
 * Whether this server has projects (PROJECTS_ENABLED), found out the only way the server tells: GET /api/projects.
 *   200            enabled
 *   exact 404      disabled (the standard "Route <url> not found" for this URL: the route is not mounted); nothing of projects is
 *                  kept for this account
 *   anything else  unknown: a network failure, a 5xx, a 429 or any other 404 says nothing about the feature. If this account has a saved
 *                  project list the feature is treated as enabled, so what was saved stays readable offline.
 * The answer belongs to ONE session: it is keyed by the auth store's `sessionGeneration`, so a new session starts at unknown
 * and an answer that arrives for an old session is dropped. No second auth lifecycle.
 */
export type FeatureStatus = 'unknown' | 'enabled' | 'disabled';

type FeatureState = { generation: number | null; status: FeatureStatus; set: (status: FeatureStatus, generation: number) => void };

export const useFeatureStore = create<FeatureState>((set) => ({
  generation: null,
  status: 'unknown',
  set: (status, generation) => set({ status, generation }),
}));

/** Records an answer for the session that asked; a stale session's answer changes nothing. */
export function recordFeatureStatus(status: FeatureStatus, generation: number): void {
  if (useAuthStore.getState().sessionGeneration !== generation) return;
  useFeatureStore.getState().set(status, generation);
}

export const featureStatusFor = (state: Pick<FeatureState, 'generation' | 'status'>, generation: number): FeatureStatus =>
  state.generation === generation ? state.status : 'unknown';

let detecting: { generation: number; promise: Promise<void> } | null = null;

export function detectProjects(): Promise<void> {
  const { sessionGeneration: generation, user, token } = useAuthStore.getState();
  const accountId = user?.id || null;
  if (!token || !accountId) return Promise.resolve();
  if (detecting?.generation === generation) return detecting.promise;

  const promise = (async () => {
    try {
      const list = await projectService.list();
      if (useAuthStore.getState().sessionGeneration !== generation) return;
      recordFeatureStatus('enabled', generation);
      await writeProjectCache(accountId, projectKeys.list(accountId), list);
    } catch (error) {
      if (useAuthStore.getState().sessionGeneration !== generation) return;
      // Only the exact route-missing answer for the list URL means "projects are off". Any other answer, a 404 included, is unknown.
      if (isRouteMissing(error, LIST_URL)) {
        recordFeatureStatus('disabled', generation);
        await removeAllProjectCopiesFor(accountId);
        return;
      }
      const saved = await readProjectCache(accountId, projectKeys.list(accountId));
      recordFeatureStatus(saved ? 'enabled' : 'unknown', generation);
    }
  })().finally(() => {
    if (detecting?.generation === generation) detecting = null;
  });
  detecting = { generation, promise };
  return promise;
}

/** The feature's status for the current session; asks the server once per session when it is still unknown. */
export function useProjectsFeature(): FeatureStatus {
  const generation = useAuthStore((s) => s.sessionGeneration);
  const token = useAuthStore((s) => s.token);
  const status = useFeatureStore((s) => featureStatusFor(s, generation));

  useEffect(() => {
    if (token && status === 'unknown') void detectProjects();
  }, [token, generation, status]);

  return status;
}
