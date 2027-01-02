import { activityText } from './activityText';
import { formatActivityTime } from './projectDates';
import type { ActivityEntry } from './types';
import { useProjectActivity } from './useProjectActivity';
import LoadingLine from './LoadingLine';
import styles from './projects.module.css';

function Entries({ entries, label }: { entries: ActivityEntry[]; label: string }) {
  return (
    <ul className={styles.activityList} aria-label={label}>
      {entries.map((entry) => (
        <li key={entry.id} className={styles.activityRow}>
          <span>{activityText(entry)}</span>
          <time className={styles.activityTime} dateTime={entry.at} title={new Date(entry.at).toLocaleString()}>{formatActivityTime(entry.at)}</time>
        </li>
      ))}
    </ul>
  );
}

/**
 * The activity of one project: read from the server, online only, never saved (it is a pure read and an offline copy would show a
 * past as if it were current). `recent` is the Overview's short list (the newest few, no paging); otherwise the full feed pages
 * older entries on request. A change you just made may show a moment late (the feed is eventually consistent): it appears on the
 * next refresh.
 */
export default function ActivityFeed({ projectId, limit, recent = false }: { projectId: string; limit: number; recent?: boolean }) {
  const { state, more, retry, online } = useProjectActivity(projectId, limit);
  const label = recent ? 'Recent activity' : 'Activity';
  if (!online) return <p className={styles.notice} role="status">Activity needs a connection. It isn't saved on this device.</p>;
  if (state.kind === 'idle' || state.kind === 'loading') return <LoadingLine />;
  if (state.kind === 'not-found') return <p role="status">This project doesn't exist, or you're not a member of it.</p>;
  if (state.kind === 'unavailable') return <p role="status">Projects aren't available on this server.</p>;
  if (state.kind === 'error') {
    return (
      <div role="status">
        <p>Couldn't load the activity.</p>
        <button type="button" onClick={retry}>Try again</button>
      </div>
    );
  }
  if (state.entries.length === 0) return <p className={styles.feedEmpty}>No activity yet.</p>;
  return (
    <>
      <Entries entries={state.entries} label={label} />
      {!recent && state.nextCursor !== null ? (
        <p className={styles.feedMore}>
          {state.moreFailed ? <span role="status">Couldn't load older activity. </span> : null}
          <button type="button" disabled={state.loadingMore} onClick={more}>{state.loadingMore ? 'Loading…' : 'Show older activity'}</button>
        </p>
      ) : null}
    </>
  );
}
