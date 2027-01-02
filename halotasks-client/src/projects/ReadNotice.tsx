import type { ReadState } from './useProjectRead';
import LoadingLine from './LoadingLine';
import styles from './projects.module.css';

const when = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'earlier' : date.toLocaleString();
};

/** The one honest line about where what is on screen came from. Nothing for a fresh answer. */
export function CachedNotice({ state }: { state: ReadState<unknown> }) {
  if (state.kind !== 'cached') return null;
  return (
    <p className={styles.notice} role="status">
      {state.reason === 'offline' ? "You're offline." : "Can't reach the server."} Showing the copy saved {when(state.savedAt)}. It is read only and may be out of date.
    </p>
  );
}

/** What replaces the page when there is nothing to show. */
export function ReadProblem({ state, what, onRetry }: { state: ReadState<unknown>; what: string; onRetry: () => void }) {
  if (state.kind === 'loading') return <LoadingLine />;
  if (state.kind === 'unavailable') return <p role="status">Projects aren't available on this server.</p>;
  if (state.kind === 'not-found') return <p role="status">This project doesn't exist, or you're not a member of it.</p>;
  if (state.kind === 'error') {
    return (
      <div role="status">
        <p>
          {state.reason === 'offline'
            ? `You're offline, and ${what} hasn't been saved on this device.`
            : `Couldn't load ${what}, and it hasn't been saved on this device.`}
        </p>
        <button type="button" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  return null;
}
