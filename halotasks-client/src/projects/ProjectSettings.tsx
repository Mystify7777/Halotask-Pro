import { useState, type FormEvent } from 'react';
import { DESCRIPTION_MAX, NAME_MAX } from './NewProjectForm';
import { renameOp, statusOp } from './projectSettingsOps';
import type { Project } from './types';
import { useProjectWrite, type WritePhase } from './useProjectWrite';
import styles from './projects.module.css';

type Draft = { base: string; name: string; description: string };

const REFUSED_TEXT = {
  forbidden: "You no longer have permission to do that.",
  archived: 'This project is archived. Unarchive it first.',
} as const;

const phaseText = (phase: WritePhase, done: string): string | null => {
  switch (phase.kind) {
    case 'sending': return 'Saving…';
    case 'done': return done;
    case 'refused': return phase.reason === 'invalid' ? phase.message : REFUSED_TEXT[phase.reason];
    case 'gone': return "You're no longer a member of this project.";
    case 'feature-off': return "Projects aren't available on this server.";
    case 'not-applied': return "That change doesn't appear to have been made. You can try again.";
    case 'unresolved':
      return phase.seen === 'differs'
        ? "We checked again and the project doesn't show the change yet, but it may still arrive. "
        : "We couldn't confirm whether the change was made. ";
    default: return null;
  }
};

/**
 * Settings of ONE project, for its owner, on a fresh answer only (the page decides; roles are never taken from a saved copy).
 * Rename/description and archive/unarchive. The server re-authorizes every request; this only decides what to offer.
 * `canWrite` is false while the page re-reads: the controls stay put (so nothing typed or reported is lost) but cannot send.
 */
export default function ProjectSettings({ project, canWrite, onChanged, onReload }: {
  project: Project;
  canWrite: boolean;
  /** The server's answer for this project, for this session: the page shows it and saves it. */
  onChanged: (project: Project) => void;
  /** Something in the answer says what the page shows may be out of date (role, archived, no longer a member). */
  onReload: () => void;
}) {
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

  const text = phaseText(write.phase, lastDone);
  return (
    <section aria-labelledby="project-settings" className={styles.settings}>
      <h2 id="project-settings">Settings</h2>
      {!write.online ? <p className={styles.notice} role="status">You're offline. Project changes need a connection.</p> : null}
      <form className={styles.form} onSubmit={save} noValidate>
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
          <button type="submit" disabled={locked || archived || problem !== null || (!changeName && !changeDescription)}>Save changes</button>
        </div>
      </form>

      {archived ? (
        <div>
          <button type="button" disabled={locked} onClick={() => setStatus('active')}>Unarchive project</button>
        </div>
      ) : confirming ? (
        <div className={styles.notice} role="group" aria-label="Confirm archive">
          <p>Archive “{project.name}”? It becomes read only for everyone. You can unarchive it later.</p>
          <button type="button" disabled={locked} onClick={() => setStatus('archived')}>Archive project</button>{' '}
          <button type="button" disabled={write.busy} onClick={() => setConfirming(false)}>Cancel</button>
        </div>
      ) : (
        <div>
          <button type="button" disabled={locked} onClick={() => setConfirming(true)}>Archive project…</button>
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
