import { useCallback, useEffect, useState } from 'react';
import { captureSession } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { removeAllProjectCopiesFor, removeProjectCopies } from './projectCache';
import { answerOf, asInvitationList, isExactly, isProjectNotFound, isRouteMissing, PROJECT_ARCHIVED, PROJECT_FORBIDDEN } from './projectResponses';
import { recordFeatureStatus } from './projectsFeature';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import type { Invitation } from './types';
import { useOnline } from './useOnline';

/**
 * The pending invitations of one project, read for its OWNER (P4c Patch C). Unlike every other project read this one has NO saved copy:
 * the rows hold third parties' e-mail addresses, so they live in this hook's state and nowhere else (not IndexedDB, not localStorage,
 * not sessionStorage). Offline there is simply nothing to show: going offline drops the rows that were read while online.
 *
 *   loading      asking the server
 *   fresh        the server answered just now (rows are the answer)
 *   archived     the exact 409 of an archived project: the list is refused while archived
 *   not-owner    the exact 403: the caller is no longer the owner (the page re-reads the project)
 *   gone         the exact "Project not found": this account's saved copies of the project are removed
 *   unavailable  the exact route-missing 404: the projects feature is off
 *   error        nothing could be read (offline, unreachable, or an answer that is not the pinned list): unknown, nothing is removed
 *
 * A request belongs to the session AND the project it was sent for: another session's or another project's answer is neither shown nor
 * acted on, and the state is tagged with both so that a render between a change and the effect that restarts the read shows nothing of
 * the old one. `rows` is the last answer of THIS session and project (kept while it is read again so the list does not flicker); a write
 * is offered only while `state.kind` is `fresh`.
 */
export type InvitationsState =
  | { kind: 'loading' }
  | { kind: 'fresh' }
  | { kind: 'archived' }
  | { kind: 'not-owner' }
  | { kind: 'gone' }
  | { kind: 'unavailable' }
  | { kind: 'error'; reason: 'offline' | 'unreachable' | 'unreadable' };

type Tagged = { generation: number; projectId: string; state: InvitationsState; rows: Invitation[] | null };

export function useInvitations(projectId: string): { state: InvitationsState; rows: Invitation[] | null; reload: () => void } {
  const generationNow = useAuthStore((s) => s.sessionGeneration);
  const online = useOnline();
  const [tagged, setTagged] = useState<Tagged>({ generation: generationNow, projectId, state: { kind: 'loading' }, rows: null });
  const [attempt, setAttempt] = useState(0);
  const current_ = tagged.generation === generationNow && tagged.projectId === projectId;
  // Connectivity is applied while rendering, not in the effect: the first render after the connection goes would otherwise still return
  // the previous answer and its rows until the effect has run.
  const state: InvitationsState = !online ? { kind: 'error', reason: 'offline' } : current_ ? tagged.state : { kind: 'loading' };
  const rows = online && current_ ? tagged.rows : null;

  const reload = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    const session = captureSession();
    const generation = useAuthStore.getState().sessionGeneration;
    let cancelled = false;
    const current = () => !cancelled && useAuthStore.getState().sessionGeneration === generation;
    const set = (next: InvitationsState, nextRows?: Invitation[] | null) =>
      setTagged((previous) => ({
        generation,
        projectId,
        state: next,
        rows: nextRows !== undefined ? nextRows : previous.generation === generation && previous.projectId === projectId ? previous.rows : null,
      }));
    set({ kind: 'loading' });
    if (!session) return undefined;
    const accountId = session.userId || null;

    void (async () => {
      if (!online) {
        set({ kind: 'error', reason: 'offline' }, null); // nothing vouches for the old rows any more, and none is saved to show instead
        return;
      }
      try {
        const answer = await projectService.invitationsAnswer(projectId, session);
        if (!current()) return;
        const list = asInvitationList(answer);
        if (list) set({ kind: 'fresh' }, list);
        else set({ kind: 'error', reason: 'unreadable' });
      } catch (error) {
        if (!current()) return;
        const url = projectUrl(projectId, '/invitations');
        if (isRouteMissing(error, url)) {
          recordFeatureStatus('disabled', generation);
          await removeAllProjectCopiesFor(accountId);
          if (current()) set({ kind: 'unavailable' }, null);
          return;
        }
        if (isProjectNotFound(error)) {
          await removeProjectCopies(accountId, projectId);
          if (current()) set({ kind: 'gone' }, null);
          return;
        }
        const answer = answerOf(error);
        if (answer && answer.status === 403 && isExactly(answer.data, PROJECT_FORBIDDEN)) {
          set({ kind: 'not-owner' }, null);
          return;
        }
        if (answer && answer.status === 409 && isExactly(answer.data, PROJECT_ARCHIVED)) {
          set({ kind: 'archived' }, null);
          return;
        }
        // 401 ends the session in the API client (the generation changes and this read is dropped above). Anything else is unknown.
        set({ kind: 'error', reason: typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'unreachable' });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [projectId, attempt, online, generationNow]);

  return { state, rows, reload };
}
