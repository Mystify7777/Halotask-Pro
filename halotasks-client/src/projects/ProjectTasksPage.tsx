import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { projectKeys } from './projectCache';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import { CachedNotice, ReadProblem } from './ReadNotice';
import type { ProjectMemberRow, ProjectTask } from './types';
import { useClosedTasks } from './useClosedTasks';
import { useProjectRead } from './useProjectRead';
import { useProjectTasks } from './useProjectTasks';
import styles from './projects.module.css';

export const FORMER_MEMBER = 'Former member';
export const TIME_NOTE = "Times are shown as entered. They are not converted to each member's time zone.";

/** A due day and time exactly as entered: the first ten characters of the day, the clock string as it is. No Date, no zone. */
export const dueText = (task: Pick<ProjectTask, 'dueDate' | 'dueTime'>): string | null =>
  task.dueDate === null ? null : `Due ${task.dueDate.slice(0, 10)}${task.dueTime !== null ? ` ${task.dueTime}` : ''}`;

function TaskRow({ task, names }: { task: ProjectTask; names: Map<string, string> | null }) {
  const due = dueText(task);
  return (
    <li className={styles.card}>
      <strong>{task.title}</strong>
      <span className={styles.badge}>{task.priority}</span>
      {task.status === 'closed' ? <span className={styles.badge}>closed</span> : null}
      {task.description ? <div>{task.description}</div> : null}
      <div className={styles.meta}>
        {due}
        {due && task.tags.length > 0 ? ' · ' : ''}
        {task.tags.map((tag) => `#${tag}`).join(' ')}
      </div>
      {task.assignees.length > 0 ? (
        <div className={styles.meta}>
          {names
            ? `Assigned: ${task.assignees.map((a) => `${names.get(a.userId) || FORMER_MEMBER} (${a.status})`).join(', ')}`
            : `${task.assignees.length} assigned`}
        </div>
      ) : null}
    </li>
  );
}

/**
 * The tasks of a project, read only (P5c): the open list (saved for offline reading, kept current by a light poll) and, on request, the
 * closed list (online only, paged, never saved). Names come from the members list; a user who is not in it is a "Former member".
 * Nothing here writes. Dates and times are shown as entered, never converted.
 */
export default function ProjectTasksPage() {
  const { projectId = '' } = useParams();
  const open = useProjectTasks(projectId);
  const members = useProjectRead<ProjectMemberRow[]>({
    scope: 'project',
    routeUrl: projectUrl(projectId, '/members'),
    projectId,
    cacheKey: (account) => projectKeys.members(account, projectId),
    fetch: () => projectService.members(projectId),
  });
  const [view, setView] = useState<{ projectId: string; closed: boolean }>({ projectId, closed: false });
  const showClosed = view.projectId === projectId && view.closed;
  const closed = useClosedTasks(projectId, showClosed);

  const memberRows = members.state.kind === 'fresh' || members.state.kind === 'cached' ? members.state.data : null;
  const names = useMemo(() => (memberRows ? new Map(memberRows.map((row) => [row.userId, row.name])) : null), [memberRows]);
  const list = open.state.kind === 'fresh' || open.state.kind === 'cached' ? open.state.data.tasks : null;
  const closedTasks = closed.state.kind === 'ready' ? closed.state.tasks : [];
  const anyTime = [...(list ?? []), ...(showClosed ? closedTasks : [])].some((task) => task.dueTime !== null);

  return (
    <section>
      <p><Link to={`/projects/${projectId}`}>← Project</Link></p>
      <h1>Tasks</h1>
      <div role="group" aria-label="Which tasks">
        <button type="button" aria-pressed={!showClosed} onClick={() => setView({ projectId, closed: false })}>Open</button>{' '}
        <button type="button" aria-pressed={showClosed} onClick={() => setView({ projectId, closed: true })}>Closed</button>
      </div>
      {anyTime ? <p className={styles.meta}>{TIME_NOTE}</p> : null}

      {!showClosed ? (
        <>
          <CachedNotice state={open.state} />
          <ReadProblem state={open.state} what="the tasks" onRetry={open.reload} />
          {list && list.length === 0 ? <p>No open tasks.</p> : null}
          {list && list.length > 0 ? (
            <ul className={styles.list} aria-label="Open tasks">
              {list.map((task) => <TaskRow key={task.id} task={task} names={names} />)}
            </ul>
          ) : null}
        </>
      ) : (
        <>
          {!closed.online ? <p className={styles.notice} role="status">Closed tasks need a connection. They aren't saved on this device.</p> : null}
          {closed.online && closed.state.kind === 'loading' ? <p role="status">Loading…</p> : null}
          {closed.state.kind === 'not-found' ? <p role="status">This project doesn't exist, or you're not a member of it.</p> : null}
          {closed.state.kind === 'unavailable' ? <p role="status">Projects aren't available on this server.</p> : null}
          {closed.online && closed.state.kind === 'error' ? (
            <div role="status">
              <p>Couldn't load the closed tasks.</p>
              <button type="button" onClick={closed.retry}>Try again</button>
            </div>
          ) : null}
          {closed.state.kind === 'ready' ? (
            <>
              {closedTasks.length === 0 ? <p>No closed tasks.</p> : (
                <ul className={styles.list} aria-label="Closed tasks">
                  {closedTasks.map((task) => <TaskRow key={task.id} task={task} names={names} />)}
                </ul>
              )}
              {closed.state.moreFailed ? <p role="status">Couldn't load more.</p> : null}
              {closed.state.hasMore ? (
                <button type="button" disabled={closed.state.loadingMore} onClick={closed.more}>
                  {closed.state.loadingMore ? 'Loading…' : `Show more (${closed.state.total - closedTasks.length} left)`}
                </button>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
