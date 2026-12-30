import { useState, type FormEvent } from 'react';
import { draftProblem, EMPTY_DRAFT, type TaskDraft } from './taskDraft';
import { TASK_LIMITS } from './projectTaskReads';
import styles from './projects.module.css';

export const TIME_HELP = "Times are shown as entered. They are not converted to each member's time zone.";

/**
 * The create / edit form of a project task (P5d). It holds only what is typed; the page decides what is sent and whether it may be
 * (`locked`). The due time is a wall-clock time as entered, with no zone, and says so.
 */
export default function TaskForm({ initial, submitLabel, locked, onSubmit, onCancel }: {
  initial: TaskDraft;
  submitLabel: string;
  locked: boolean;
  onSubmit: (draft: TaskDraft) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<TaskDraft>({ ...EMPTY_DRAFT, ...initial });
  const problem = draftProblem(draft);
  const set = (change: Partial<TaskDraft>) => setDraft((previous) => ({ ...previous, ...change }));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!locked && !problem) onSubmit(draft);
  };
  return (
    <form className={`${styles.form} ${styles.taskForm}`} onSubmit={submit} noValidate aria-label={submitLabel}>
      <label className={styles.field}>
        <span>Title</span>
        <input value={draft.title} maxLength={TASK_LIMITS.titleMaxLength + 20} disabled={locked} onChange={(e) => set({ title: e.target.value })} />
      </label>
      <label className={styles.field}>
        <span>Description (optional)</span>
        <textarea value={draft.description} rows={3} disabled={locked} onChange={(e) => set({ description: e.target.value })} />
      </label>
      <label className={styles.field}>
        <span>Priority</span>
        <select value={draft.priority} disabled={locked} onChange={(e) => set({ priority: e.target.value as TaskDraft['priority'] })}>
          <option value="low">Low</option>
          <option value="medium">Medium</option>
          <option value="high">High</option>
        </select>
      </label>
      <label className={styles.field}>
        <span>Tags (separated by commas)</span>
        <input value={draft.tags} disabled={locked} onChange={(e) => set({ tags: e.target.value })} />
      </label>
      <label className={styles.field}>
        <span>Due date (optional)</span>
        <input type="date" value={draft.dueDate} disabled={locked} onChange={(e) => set(e.target.value === '' ? { dueDate: '', dueTime: '' } : { dueDate: e.target.value })} />
      </label>
      <label className={styles.field}>
        <span>Due time (optional)</span>
        <input type="time" value={draft.dueTime} disabled={locked || draft.dueDate === ''} onChange={(e) => set({ dueTime: e.target.value })} />
      </label>
      <p className={styles.meta}>{TIME_HELP}</p>
      {problem ? <p className={styles.meta} role="status">{problem}</p> : null}
      <div className={styles.formActions}>
        <button type="submit" data-variant="primary" className={styles.primaryBtn} disabled={locked || problem !== null}>{submitLabel}</button>
        <button type="button" className={styles.secondaryBtn} disabled={locked} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
