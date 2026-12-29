import type { ReactNode } from 'react';
import styles from './projects.module.css';

/** The actions that are hard to take back (archive, leave), set apart from the everyday settings. Only a frame: each action keeps its own confirmation. */
export default function DangerZone({ children }: { children: ReactNode }) {
  return (
    <section aria-labelledby="danger-zone" className={styles.dangerZone}>
      <h2 id="danger-zone">Danger zone</h2>
      {children}
    </section>
  );
}
