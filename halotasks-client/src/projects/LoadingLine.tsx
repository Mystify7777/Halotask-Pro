import styles from './projects.module.css';

/** The one "still waiting for the server" line: a small spinner and the word. Fades in after a moment, so a fast answer shows no flash. */
export default function LoadingLine() {
  return (
    <p className={styles.loading} role="status">
      <span className={styles.spinner} aria-hidden="true" />
      Loading…
    </p>
  );
}
