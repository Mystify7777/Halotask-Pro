import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { removeProjectCopies } from './projectCache';
import { leaveOp } from './projectMemberOps';
import type { Project } from './types';
import { useProjectWrite } from './useProjectWrite';
import { writePhaseText } from './writeText';
import styles from './projects.module.css';

/**
 * Leaving ONE project (P4c Patch B). A member leaves from the project page, on an archived project too (the server allows it, D12).
 * An owner cannot leave (the server refuses it) and is pointed at the transfer instead. Both come from a FRESH answer only (the page
 * decides). Once the server says the person is out (a 204, the exact "Project not found", or a re-read that says so), this account's
 * saved copies of the project go, including its entry in the saved list, and the person goes back to the project list.
 */
export default function LeaveProject({ project, canWrite, onReload }: {
  project: Project;
  canWrite: boolean;
  /** Something says what the page shows may be out of date (the role changed, the project is archived now). */
  onReload: () => void;
}) {
  const navigate = useNavigate();
  const write = useProjectWrite();
  const [confirming, setConfirming] = useState(false);
  const locked = write.busy || !canWrite || !write.online;

  if (project.role === 'owner') {
    return (
      <section aria-label="Leave project" className={styles.dangerRow}>
        <p className={styles.meta}>You own this project, so you can't leave it. <Link to={`/projects/${project.id}/members`}>Transfer ownership</Link> to another member first.</p>
      </section>
    );
  }

  const out = () => {
    void removeProjectCopies(useAuthStore.getState().user?.id ?? null, project.id);
    navigate('/projects', { replace: true });
  };
  const handlers = {
    onDone: out,
    // The exact "Project not found" means the person is no longer a member, which is what leaving is for.
    onRefused: (failure: { kind: string }) => {
      setConfirming(false);
      if (failure.kind === 'gone') out();
      else onReload(); // the role may have changed (an owner cannot leave), or the project may be unavailable
    },
  };

  const text = writePhaseText(write.phase, { sending: 'Leaving…', done: 'You left the project.' });
  return (
    <section aria-label="Leave project" className={styles.dangerRow}>
      {!write.online ? <p className={styles.notice} role="status">You're offline. Project changes need a connection.</p> : null}
      {confirming ? (
        <div className={styles.notice} role="group" aria-label="Confirm leaving">
          <p>Leave “{project.name}”? You lose access to it at once. An owner can invite you again.</p>
          <button type="button" disabled={locked} onClick={() => void write.run(leaveOp(project.id, handlers))}>Leave project</button>{' '}
          <button type="button" disabled={write.busy} onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      ) : (
        <div>
          <button type="button" disabled={locked} onClick={() => setConfirming(true)}>Leave project…</button>
        </div>
      )}
      <p aria-live="polite" role="status">
        {text}
        {write.phase.kind === 'unresolved' ? (
          <button type="button" onClick={() => void write.checkAgain()} disabled={write.phase.checking}>
            {write.phase.checking ? 'Checking…' : 'Check again'}
          </button>
        ) : null}
      </p>
    </section>
  );
}
