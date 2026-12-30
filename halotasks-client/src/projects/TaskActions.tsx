import { useEffect, useId, useRef, useState } from 'react';
import styles from './projects.module.css';

export type TaskAction = { key: string; label: string; ariaLabel: string; onSelect: () => void; danger?: boolean };

/**
 * The "…" actions of one task card (Edit, Close or Reopen, Delete). A disclosure, not an ARIA menu: one button that shows or hides a
 * short list of ordinary buttons, so Tab and Enter behave as everywhere else. Escape closes it and gives the focus back; so does a
 * click elsewhere or choosing an action. The actions keep the same accessible names as before ("Edit <title>"), and are disabled
 * while a write is in flight (`locked`) exactly like the old row of buttons.
 */
export default function TaskActions({ title, actions, locked }: { title: string; actions: TaskAction[]; locked: boolean }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [open]);

  return (
    <div
      className={styles.taskActions}
      ref={wrap}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button type="button" ref={trigger} className={styles.iconBtn} aria-label={`Actions for ${title}`} aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((value) => !value)}>
        <span aria-hidden="true">⋯</span>
      </button>
      {open ? (
        <ul id={panelId} className={styles.actionList} aria-label={`Actions for ${title}`}>
          {actions.map((action) => (
            <li key={action.key}>
              <button
                type="button"
                className={action.danger ? `${styles.actionItem} ${styles.actionDanger}` : styles.actionItem}
                disabled={locked}
                aria-label={action.ariaLabel}
                onClick={() => { setOpen(false); action.onSelect(); }}
              >
                {action.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
