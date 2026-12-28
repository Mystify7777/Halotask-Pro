import { useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { captureSession, isSameSession } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { outcomeOfCreate, outcomeOfReread, type CreateRefusal } from './createProjectOutcome';
import { projectService } from './projectService';
import { useOnline } from './useOnline';
import styles from './projects.module.css';

// Client-side limits mirror the server's (name 1-80, description at most 1000, after trimming). The server's answer is the
// authority; these only avoid sending a request that is certain to be refused.
export const NAME_MAX = 80;
export const DESCRIPTION_MAX = 1000;

type Status =
  | { kind: 'idle' }
  | { kind: 'creating' }
  | { kind: 'created'; id: string; name: string }
  /** The server proved nothing was created (a pinned refusal). Only these let the person try again. */
  | { kind: 'refused'; message: string }
  /**
   * Nobody can say whether it was created: the answer was lost or not understood, or the re-read could not run, or the re-read
   * does not show it (which proves nothing: a 500 can leave a project that the list never shows). The form stays closed.
   */
  | { kind: 'unresolved'; name: string; checking: boolean; listed: 'unread' | 'absent' };

/** Everything the form shows, tagged with the session it belongs to: another session's state is never rendered, not even for a frame. */
type FormState = { generation: number; name: string; description: string; status: Status };
const blank = (generation: number): FormState => ({ generation, name: '', description: '', status: { kind: 'idle' } });

const REFUSAL_TEXT: Partial<Record<CreateRefusal, string>> = {
  'rate-limited': 'Too many projects created just now. Try again later.',
  unavailable: "Projects aren't available on this server.",
};

/**
 * The minimal "New project" form (Team/Projects P4c, Patch 0). Online only (D6): offline, or on a saved copy, it is not offered;
 * nothing is queued or stored. Creating is not idempotent, so a lost or unreadable answer is NEVER retried: the same session
 * re-reads the project list and decides from that. A re-read that shows the project is evidence it was created (a concurrent project with the same name would be taken for it); one that does not show it proves nothing, so the form stays closed in an explicit unresolved state.
 *
 * `baseline` is the last list the server answered (its ids) WITH the session it belongs to; a project that appears after a lost answer is recognised by being
 * new AND having the requested name. `onChanged` asks the page to re-read its list.
 */
export type ListBaseline = { generation: number; ids: string[] };

export default function NewProjectForm({
  baseline,
  onChanged,
  open = true,
  onCreated,
}: {
  baseline: ListBaseline;
  onChanged: () => void;
  /** Whether the fields are shown. The form stays mounted when closed, so a lock after an unclear answer and its notices are never lost. */
  open?: boolean;
  /** Called once a project is known to exist (the answer, or the re-read), so the page can close the fields. */
  onCreated?: () => void;
}) {
  const online = useOnline();
  const sessionNow = useAuthStore((s) => s.sessionGeneration);
  const [stored, setStored] = useState<FormState>(() => blank(sessionNow));
  // Render only state that belongs to this session; after an account switch that is an empty form in the SAME render.
  const form = stored.generation === sessionNow ? stored : blank(sessionNow);
  const { name, description, status } = form;
  const change = (patch: Partial<Omit<FormState, 'generation'>>) =>
    setStored((previous) => {
      const generation = useAuthStore.getState().sessionGeneration;
      return { ...(previous.generation === generation ? previous : blank(generation)), ...patch, generation };
    });
  // The request in flight, by identity and session: a finished request releases the lock only if it still holds it, and a lock
  // taken under another session is not a lock at all.
  const sending = useRef<{ id: symbol; generation: number } | null>(null);
  const requested = useRef<{ name: string; known: Set<string>; generation: number } | null>(null);
  // Projects this form has itself seen created (by session): the list it was given may not have reloaded yet, and they must never
  // be mistaken for the next project after a lost answer.
  const made = useRef<{ generation: number; ids: Set<string> } | null>(null);
  const remember = (id: string, generation: number) => {
    if (made.current?.generation !== generation) made.current = { generation, ids: new Set() };
    made.current.ids.add(id);
  };
  const holding = () => sending.current !== null && sending.current.generation === useAuthStore.getState().sessionGeneration;

  const trimmedName = name.trim();
  const trimmedDescription = description.trim();
  const locked = status.kind === 'creating' || status.kind === 'unresolved';
  const problem =
    trimmedName.length === 0 ? 'Give the project a name.'
    : trimmedName.length > NAME_MAX ? `The name can be at most ${NAME_MAX} characters.`
    : trimmedDescription.length > DESCRIPTION_MAX ? `The description can be at most ${DESCRIPTION_MAX} characters.`
    : null;

  /** The re-read after a lost answer. Bound to the session that asked; an answer for another session is ignored. */
  const reconcile = async (session: NonNullable<ReturnType<typeof captureSession>>, mine: symbol) => {
    const stillMine = () => sending.current?.id === mine && isSameSession(session, captureSession());
    const wanted = requested.current;
    try {
      const list = await projectService.list(session);
      if (!stillMine()) return;
      const found = wanted ? outcomeOfReread(list, wanted) : ({ kind: 'unresolved' } as const);
      if (found.kind === 'created') {
        sending.current = null;
        remember(found.project.id, requested.current?.generation ?? sessionNow);
        change({ status: { kind: 'created', id: found.project.id, name: found.project.name }, name: '', description: '' });
        onChanged();
        onCreated?.();
      } else {
        // Absent from the list is NOT "not created". The lock stays; nothing here re-enables creating.
        change({ status: { kind: 'unresolved', name: wanted?.name ?? '', checking: false, listed: 'absent' } });
      }
    } catch {
      if (!stillMine()) return;
      change({ status: { kind: 'unresolved', name: wanted?.name ?? '', checking: false, listed: 'unread' } });
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (locked || problem || !online || holding()) return;
    const session = captureSession();
    if (!session) return;
    // The baseline and the session of the request must be the same snapshot: a list that belongs to another session is no baseline.
    const generation = useAuthStore.getState().sessionGeneration;
    if (baseline.generation !== generation || baseline.generation !== sessionNow) return;
    const mine = Symbol('create');
    sending.current = { id: mine, generation };
    const known = new Set([...baseline.ids, ...(made.current?.generation === generation ? made.current.ids : [])]);
    requested.current = { name: trimmedName, known, generation };
    const stillMine = () => sending.current?.id === mine && isSameSession(session, captureSession());
    change({ status: { kind: 'creating' } });

    let outcome;
    try {
      const answer = await projectService.create({ name: trimmedName, ...(trimmedDescription ? { description: trimmedDescription } : {}) }, session);
      outcome = outcomeOfCreate(answer);
    } catch (error) {
      outcome = outcomeOfCreate({ error });
    }
    if (!stillMine()) return; // an answer for an earlier session is neither shown nor acted on

    if (outcome.kind === 'created') {
      sending.current = null;
      remember(outcome.project.id, generation);
      change({ status: { kind: 'created', id: outcome.project.id, name: outcome.project.name }, name: '', description: '' });
      onChanged();
      onCreated?.();
    } else if (outcome.kind === 'refused') {
      sending.current = null; // proven: nothing was created, so a deliberate new attempt is allowed
      change({ status: { kind: 'refused', message: REFUSAL_TEXT[outcome.reason] ?? outcome.message } });
    } else {
      // unresolved: it may or may not exist. Never retry; ask the server, as the same session.
      change({ status: { kind: 'unresolved', name: trimmedName, checking: true, listed: 'unread' } });
      await reconcile(session, mine);
    }
  };

  const checkAgain = async () => {
    const session = captureSession();
    const mine = sending.current;
    if (!session || !mine || !holding() || status.kind !== 'unresolved') return;
    change({ status: { ...status, checking: true } });
    await reconcile(session, mine.id);
  };

  if (!online) {
    return (
      <section className={styles.newProject} aria-labelledby="new-project-heading">
        <div id="new-project-panel" className={styles.newProjectPanel} hidden={!open}>
          <h2 id="new-project-heading">New project</h2>
          <p className={styles.meta}>You're offline. Creating a project needs a connection.</p>
        </div>
      </section>
    );
  }

  return (
    <section className={styles.newProject} aria-labelledby="new-project-heading">
      <div id="new-project-panel" className={styles.newProjectPanel} hidden={!open}>
      <h2 id="new-project-heading">New project</h2>
      <form onSubmit={submit} className={styles.newProjectForm} noValidate>
        <label className={styles.field}>
          <span>Name</span>
          <input value={name} onChange={(event) => change({ name: event.target.value })} disabled={locked} maxLength={NAME_MAX + 20} autoComplete="off" />
        </label>
        <label className={styles.field}>
          <span>Description (optional)</span>
          <textarea value={description} onChange={(event) => change({ description: event.target.value })} disabled={locked} rows={2} />
        </label>
        <div className={styles.formActions}>
          <button type="submit" data-variant="primary" className={styles.primaryBtn} disabled={locked || Boolean(problem)}>
            {status.kind === 'creating' ? 'Creating…' : 'Create project'}
          </button>
          {problem && (name || description) ? <span className={styles.meta} role="note"> {problem}</span> : null}
        </div>
      </form>
      </div>
      <div aria-live="polite">
        {status.kind === 'created' ? (
          <p className={`${styles.notice} ${styles.noticeOk}`}>
            Created “{status.name}”. <Link to={`/projects/${status.id}`}>Open it</Link>
          </p>
        ) : null}
        {status.kind === 'refused' ? <p className={`${styles.notice} ${styles.noticeWarn}`} role="alert">{status.message}</p> : null}
        {status.kind === 'unresolved' ? (
          <p className={`${styles.notice} ${styles.noticeWarn}`} role="alert">
            {status.listed === 'absent'
              ? `We asked again and “${status.name}” isn't in your projects, but that doesn't prove it wasn't created: a project can exist without showing up in your list. `
              : `We couldn't confirm whether “${status.name}” was created. `}
            Creating it again could make a duplicate, so this form stays closed.{' '}
            <button type="button" onClick={checkAgain} disabled={status.checking}>
              {status.checking ? 'Checking…' : 'Check again'}
            </button>
          </p>
        ) : null}
      </div>
    </section>
  );
}
