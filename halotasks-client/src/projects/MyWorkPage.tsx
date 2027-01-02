import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDayKey, dueDayKey } from '../utils/deadline';
import { bucketWork, todayKey } from './myWorkBuckets';
import { type WorkItem } from './myWorkReads';
import { useMyWork } from './useMyWork';
import LoadingLine from './LoadingLine';
import styles from './projects.module.css';

/** How often the page checks whether the day has turned (a task due today moves to Overdue when it does, and not before). */
export const DAY_CHECK_MS = 30_000;

/** Today's day key for the viewer, kept current while the page is open. */
function useToday(): string {
  const [today, setToday] = useState(() => todayKey());
  useEffect(() => {
    const check = () => setToday(todayKey());
    const timer = setInterval(check, DAY_CHECK_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible') check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return today;
}

/** "Dec 24" and, when the task has one, ", 17:30": the day and the time exactly as entered, never converted. */
const dueText = (item: WorkItem): string => {
  const day = dueDayKey(item.dueDate);
  if (!day) return 'No due date';
  return item.dueTime ? `${formatDayKey(day)}, ${item.dueTime}` : formatDayKey(day);
};

function Group({ title, items, overdue = false }: { title: string; items: WorkItem[]; overdue?: boolean }) {
  if (items.length === 0) return null;
  return (
    <div className={styles.workGroup}>
      <h2>{title}</h2>
      <ul className={styles.workList} aria-label={title}>
        {items.map((item) => (
          <li key={item.taskId}>
            <Link to={`/projects/${item.projectId}/tasks`} className={styles.workCard}>
              <span className={styles.workHead}>
                <strong className={styles.taskTitle}>{item.title}</strong>
                <span className={styles.priorityBadge}>{item.myStatus}</span>
                <span className={item.priority === 'high' ? `${styles.priorityBadge} ${styles.priorityHigh}` : styles.priorityBadge}>{item.priority}</span>
              </span>
              <span className={overdue ? `${styles.workMeta} ${styles.workOverdue}` : styles.workMeta}>{item.projectName} · {dueText(item)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * My Work (P7b): the tasks assigned to you across your projects, read from the server, online only, never saved. It is a view, not a
 * list of its own: nothing here changes anything, and each task opens in its project. Reading only.
 */
export default function MyWorkPage() {
  const { state, retry, online } = useMyWork();
  const today = useToday();

  return (
    <section>
      <h1>My Work</h1>
      {!online ? (
        <p className={styles.notice} role="status">My Work needs a connection. It isn't saved on this device.</p>
      ) : state.kind === 'idle' || state.kind === 'loading' ? (
        <LoadingLine />
      ) : state.kind === 'unavailable' ? (
        <p role="status">Projects aren't available on this server.</p>
      ) : state.kind === 'error' ? (
        <div role="status">
          <p>Couldn't load your work.</p>
          <button type="button" onClick={retry}>Try again</button>
        </div>
      ) : (
        <>
          {state.truncated ? (
            <p className={styles.notice} role="status">
              This is only part of your work: the first assignments by project, not the most urgent. Open a project to see the rest.
            </p>
          ) : null}
          {state.work.length === 0 ? (
            <p className={styles.feedEmpty}>Nothing is assigned to you.</p>
          ) : (
            <>
              <p className={styles.workIntro}>Times are shown as entered, not converted. A task due today stays in Today until the day ends.</p>
              {(() => {
                const buckets = bucketWork(state.work, today);
                return (
                  <>
                    <Group title="Overdue" items={buckets.overdue} overdue />
                    <Group title="Today" items={buckets.today} />
                    <Group title="Upcoming" items={buckets.upcoming} />
                    <Group title="No date" items={buckets.none} />
                  </>
                );
              })()}
            </>
          )}
        </>
      )}
    </section>
  );
}
