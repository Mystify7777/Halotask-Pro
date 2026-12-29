import { useState, type FormEvent, type ReactNode } from 'react';
import DangerZone from './DangerZone';
import { DESCRIPTION_MAX, NAME_MAX } from './NewProjectForm';
import { renameOp, statusOp } from './projectSettingsOps';
import type { Project } from './types';
import { useProjectWrite } from './useProjectWrite';
import { writePhaseText } from './writeText';
import styles from './projects.module.css';

type Draft = { base: string; name: string; description: string };

/**
 * Settings of ONE project, for its owner, on a fresh answer only (the page decides; roles are never taken from a saved copy).
 * Rename/description and archive/unarchive. The server re-authorizes every request; this only decides what to offer.
 * `canWrite` is false while the page re-reads: the controls stay put (so nothing typed or reported is lost) but cannot send.
 * The name and description are behind an "Edit details" button (`startOpen` is false on the page). The draft, the write lock and the
 * result line live in this component, outside the fields, so closing them loses nothing. Archive sits in the Danger zone with `children` (leaving).
 */
export default function ProjectSettings({ project, canWrite, onChanged, onReload, startOpen = true, children }: {
  project: Project;
  canWrite: boolean;
  /** The server's answer for this project, for this session: the page shows it and saves it. */
  onChanged: (project: Project) => void;
  /** Something in the answer says what the page shows may be out of date (role, archived, no longer a member). */
  onReload: () => void;
  startOpen?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const write = useProjectWrite();
  const base = `${project.id}:${project.updatedAt}:${project.status}`;
  const [stored, setStored] = useState<Draft>({ base, name: project.name, description: project.description ?? '' });
  // What is typed belongs to the project as it was shown; a newer answer for it starts the form again from that answer.
  const draft: Draft = stored.base === base ? stored : { base, name: project.name, description: project.description ?? '' };
  const [confirming, setConfirming] = useState(false);
  const [lastDone, setLastDone] = useState('Saved.');

  const name = draft.name.trim();
  const description = draft.description.trim();
  const archived = project.status === 'archived';
  const changeName = name !== project.name;
  const changeDescription = description !== (project.description ?? '');
  const problem = name.length === 0 ? 'Give the project a name.' : name.length > NAME_MAX ? `The name can be at most ${NAME_MAX} characters.` : description.length > DESCRIPTION_MAX ? `The description can be at most ${DESCRIPTION_MAX} characters.` : null;
  const locked = write.busy || !canWrite || !write.online;

  const handlers = (message: string) => ({
    onDone: (next: Project) => { setLastDone(message); setConfirming(false); onChanged(next); },
    // A refused entry (400) changes nothing about what the page shows; every other refusal says the page may be out of date.
    onRefused: (failure: { kind: string; reason?: string }) => { setConfirming(false); if (!(failure.kind === 'refused' && failure.reason === 'invalid')) onReload(); },
  });

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (locked || archived || problem || (!changeName && !changeDescription)) return;
    void write.run(renameOp(project.id, { ...(changeName ? { name } : {}), ...(changeDescription ? { description: description === '' ? null : description } : {}) }, handlers('Saved.')));
  };
  const setStatus = (target: 'archived' | 'active') => {
    if (locked) return;
    void write.run(statusOp(project.id, target, handlers(target === 'archived' ? 'Project archived.' : 'Project is active again.')));
  };

  const text = writePhaseText(write.phase, { sending: 'Saving…', done: lastDone });
  return (
    <>
      <section aria-labelledby="project-settings" className={styles.settings}>
        <div className={styles.sectionHead}>
          <h2 id="project-settings">Settings</h2>
          <button type="button" className={styles.secondaryBtn} aria-expanded={open} aria-controls="project-settings-panel" onClick={() => setOpen((value) => !value)}>Edit details</button>
        </div>
        {!write.online ? <p className={styles.notice} role="status">You're offline. Project changes need a connection.</p> : null}
        <form id="project-settings-panel" className={`${styles.form} ${styles.settingsPanel}`} hidden={!open} onSubmit={save} noValidate>
          <label className={styles.field}>
            <span>Name</span>
            <input value={draft.name} maxLength={NAME_MAX + 20} disabled={locked || archived} onChange={(event) => setStored({ ...draft, name: event.target.value })} />
          </label>
          <label className={styles.field}>
            <span>Description (optional)</span>
            <textarea value={draft.description} rows={3} disabled={locked || archived} onChange={(event) => setStored({ ...draft, description: event.target.value })} />
          </label>
          {archived ? <p className={styles.meta}>Unarchive this project to rename it.</p> : null}
          {problem && !archived ? <p className={styles.meta} role="status">{problem}</p> : null}
          <div>
            <button type="submit" data-variant="primary" className={styles.primaryBtn} disabled={locked || archived || problem !== null || (!changeName && !changeDescription)}>Save changes</button>
          </div>
        </form>

        <p aria-live="polite" role="status">
          {text}
          {write.phase.kind === 'unresolved' ? (
            <button type="button" onClick={() => void write.checkAgain()} disabled={write.phase.checking}>
              {write.phase.checking ? 'Checking…' : 'Check again'}
            </button>
          ) : null}
        </p>
      </section>
      <DangerZone>
        {archived ? (
          <div className={styles.dangerRow}>
            <button type="button" disabled={locked} onClick={() => setStatus('active')}>Unarchive project</button>
          </div>
        ) : confirming ? (
          <div className={`${styles.notice} ${styles.noticeWarn}`} role="group" aria-label="Confirm archive">
            <p>Archive “{project.name}”? It becomes read only for everyone. You can unarchive it later.</p>
            <button type="button" disabled={locked} onClick={() => setStatus('archived')}>Archive project</button>{' '}
            <button type="button" disabled={write.busy} onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        ) : (
          <div className={styles.dangerRow}>
            <button type="button" disabled={locked} onClick={() => setConfirming(true)}>Archive project…</button>
          </div>
        )}
        {children}
      </DangerZone>
    </>
  );
}
