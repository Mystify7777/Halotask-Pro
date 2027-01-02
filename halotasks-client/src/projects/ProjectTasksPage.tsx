import { useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useAuthStore } from '../store/authStore';
import { useIntentId } from './mutationId';
import { projectKeys } from './projectCache';
import { assignmentStatusOp, assignOp, unassignOp } from './projectAssignmentOps';
import { createOp, deleteOp, statusOp, updateOp, type TaskHandlers } from './projectTaskOps';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import ProjectTabs from './ProjectTabs';
import { CachedNotice, ReadProblem } from './ReadNotice';
import TaskActions from './TaskActions';
import TaskForm from './TaskForm';
import { createBody, draftOf, EMPTY_DRAFT, showValue, updateBody, type TaskDraft } from './taskDraft';
import type { ConflictAnswer } from './taskWriteResponses';
import type { AssignmentStatus, Project, ProjectMemberRow, ProjectTask } from './types';
import { useClosedTasks } from './useClosedTasks';
import { useProjectRead } from './useProjectRead';
import { useProjectTasks } from './useProjectTasks';
import { useProjectWrite, type WriteOp } from './useProjectWrite';
import { writePhaseText } from './writeText';
import LoadingLine from './LoadingLine';
import styles from './projects.module.css';

export const FORMER_MEMBER = 'Former member';
export const TIME_NOTE = "Times are shown as entered. They are not converted to each member's time zone.";

/** A due day and time exactly as entered: the first ten characters of the day, the clock string as it is. No Date, no zone. */
export const dueText = (task: Pick<ProjectTask, 'dueDate' | 'dueTime'>): string | null =>
  task.dueDate === null ? null : `Due ${task.dueDate.slice(0, 10)}${task.dueTime !== null ? ` ${task.dueTime}` : ''}`;

/** Who may close or reopen (D5.2): the creator, a current assignee, an Owner, or any member while nobody is assigned. The server decides; this only decides what to offer. */
export const mayClose = (task: ProjectTask, me: string | null, role: Project['role'] | null): boolean =>
  me !== null && (role === 'owner' || task.createdBy === me || task.assignees.length === 0 || task.assignees.some((a) => a.userId === me));

type Controls = {
  locked: boolean;
  me: string | null;
  role: Project['role'] | null;
  confirmingDelete: boolean;
  onEdit: () => void;
  onToggle: () => void;
  onAskDelete: () => void;
  onDelete: () => void;
  onCancelDelete: () => void;
  /** Assignments (P5e), open tasks only, offered only when the members list is a fresh answer. */
  team: {
    eligible: { userId: string; name: string }[];
    onAssign: (userId: string) => void;
    onUnassign: (userId: string) => void;
    onStatus: (userId: string, status: AssignmentStatus) => void;
  } | null;
};

export const STATUS_LABEL: Record<AssignmentStatus, string> = { todo: 'To do', doing: 'Doing', done: 'Done' };
/** Everyone assigned is done (D5.6): a hint computed when the task is shown, never stored or sent. */
export const everyoneDone = (task: ProjectTask): boolean => task.status === 'open' && task.assignees.length > 0 && task.assignees.every((a) => a.status === 'done');

function Assignees({ task, names, controls }: { task: ProjectTask; names: Map<string, string> | null; controls: Controls | null }) {
  const [chosen, setChosen] = useState('');
  const [managing, setManaging] = useState(false);
  const team = controls && task.status === 'open' ? controls.team : null;
  const eligible = team ? team.eligible.filter((member) => !task.assignees.some((a) => a.userId === member.userId)) : [];
  const pick = eligible.some((member) => member.userId === chosen) ? chosen : '';
  if (task.assignees.length === 0 && !team) return null;
  const list =
    task.assignees.length === 0 ? null : team && controls && names ? (
      <ul className={styles.chips} aria-label={`Assigned to ${task.title}`}>
        {task.assignees.map((a) => {
          const name = names.get(a.userId) || FORMER_MEMBER;
          const mayStatus = a.userId === controls.me || controls.role === 'owner';
          return (
            <li key={a.userId} className={styles.chip}>
              <span className={managing ? styles.assignName : undefined}>{name}</span>
              {managing && mayStatus ? (
                <select className={styles.miniSelect} aria-label={`Status of ${name} on ${task.title}`} value={a.status} disabled={controls.locked} onChange={(event) => team.onStatus(a.userId, event.target.value as AssignmentStatus)}>
                  {(Object.keys(STATUS_LABEL) as AssignmentStatus[]).map((status) => <option key={status} value={status}>{STATUS_LABEL[status]}</option>)}
                </select>
              ) : (
                <span className={styles.chipStatus}>{` (${STATUS_LABEL[a.status]})`}</span>
              )}
              {managing ? (
                <button type="button" className={styles.chipBtn} disabled={controls.locked} onClick={() => team.onUnassign(a.userId)} aria-label={`Unassign ${name} from ${task.title}`}>Unassign</button>
              ) : null}
            </li>
          );
        })}
      </ul>
    ) : names ? (
      <p className={styles.meta}>{`Assigned: ${task.assignees.map((a) => `${names.get(a.userId) || FORMER_MEMBER} (${a.status})`).join(', ')}`}</p>
    ) : (
      <p className={styles.meta}>{`${task.assignees.length} assigned`}</p>
    );
  return (
    <div className={styles.assignees}>
      {team && controls && managing ? (
        <div className={styles.assignPanel}>
          {list}
          <div className={styles.assignRow}>
            <select className={styles.miniSelect} aria-label={`Assign someone to ${task.title}`} value={pick} disabled={controls.locked || eligible.length === 0} onChange={(event) => setChosen(event.target.value)}>
              <option value="">{eligible.length === 0 ? 'Everyone is assigned' : 'Assign someone…'}</option>
              {eligible.map((member) => <option key={member.userId} value={member.userId}>{member.name}</option>)}
            </select>
            <button type="button" className={styles.secondaryBtn} disabled={controls.locked || pick === ''} onClick={() => { team.onAssign(pick); setChosen(''); }} aria-label={`Assign to ${task.title}`}>Assign</button>
          </div>
        </div>
      ) : (
        list
      )}
      {everyoneDone(task) ? <p className={styles.meta} role="status">Everyone assigned is done.{controls && mayClose(task, controls.me, controls.role) ? ' You can close this task.' : ''}</p> : null}
      {team && controls ? (
        <div className={styles.assignTools}>
          <button type="button" className={styles.secondaryBtn} aria-expanded={managing} onClick={() => setManaging((value) => !value)} aria-label={`Manage assignees of ${task.title}`}>
            {task.assignees.length === 0 ? 'Assign…' : 'Manage'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function TaskRow({ task, names, controls }: { task: ProjectTask; names: Map<string, string> | null; controls: Controls | null }) {
  const due = dueText(task);
  return (
    <li className={task.status === 'closed' ? `${styles.taskCard} ${styles.taskCardClosed}` : styles.taskCard}>
      <div className={styles.taskHead}>
        <strong className={styles.taskTitle}>{task.title}</strong>
        <span className={task.priority === 'high' ? `${styles.priorityBadge} ${styles.priorityHigh}` : styles.priorityBadge}>{task.priority}</span>
        {task.status === 'closed' ? <span className={styles.priorityBadge}>closed</span> : null}
        {controls && !controls.confirmingDelete ? (
          <TaskActions
            title={task.title}
            locked={controls.locked}
            actions={[
              { key: 'edit', label: 'Edit', ariaLabel: `Edit ${task.title}`, onSelect: controls.onEdit },
              ...(mayClose(task, controls.me, controls.role)
                ? [{ key: 'toggle', label: task.status === 'open' ? 'Close' : 'Reopen', ariaLabel: `${task.status === 'open' ? 'Close' : 'Reopen'} ${task.title}`, onSelect: controls.onToggle }]
                : []),
              { key: 'delete', label: 'Delete', ariaLabel: `Delete ${task.title}`, onSelect: controls.onAskDelete, danger: true },
            ]}
          />
        ) : null}
      </div>
      {task.description ? <p className={styles.taskDescription}>{task.description}</p> : null}
      <div className={styles.meta}>
        {due}
        {due && task.tags.length > 0 ? ' · ' : ''}
        {task.tags.map((tag) => `#${tag}`).join(' ')}
      </div>
      <Assignees task={task} names={names} controls={controls} />
      {controls && controls.confirmingDelete ? (
        <div className={`${styles.notice} ${styles.noticeWarn}`} role="group" aria-label={`Confirm delete ${task.title}`}>
          <p>Delete “{task.title}”? Only a project owner can bring it back.</p>
          <button type="button" className={styles.dangerBtn} disabled={controls.locked} onClick={controls.onDelete}>Delete task</button>{' '}
          <button type="button" className={styles.secondaryBtn} disabled={controls.locked} onClick={controls.onCancelDelete}>Cancel</button>
        </div>
      ) : null}
    </li>
  );
}

type Ui =
  | { mode: 'none' }
  | { mode: 'create' }
  | { mode: 'edit'; task: ProjectTask }
  | { mode: 'delete'; task: ProjectTask };
type Scoped = { projectId: string; generation: number; ui: Ui };

/**
 * The tasks of a project (P5c read side, P5d writes): the open list (saved for offline reading, kept current by a light poll) and, on
 * request, the closed list (online only, paged, never saved). Names come from the members list; a user who is not in it is a "Former member".
 *
 * Writes (create, edit, close, reopen, delete) are online only and go through useProjectWrite, one at a time, each with a mutation id
 * that is resent unchanged when the same change is tried again. They are offered only on a FRESH answer of this session (open list
 * and project), never on a saved copy, and never on an archived project. The role is taken from that fresh project answer.
 * Dates and times are shown and entered as written, never converted.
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
  const project = useProjectRead<Project>({
    scope: 'project',
    routeUrl: projectUrl(projectId),
    projectId,
    cacheKey: (account) => projectKeys.detail(account, projectId),
    fetch: () => projectService.get(projectId),
  });
  const write = useProjectWrite();
  const intent = useIntentId();
  const me = useAuthStore((s) => s.user?.id ?? null);
  const generation = useAuthStore((s) => s.sessionGeneration);
  const [view, setView] = useState<{ projectId: string; closed: boolean }>({ projectId, closed: false });
  const showClosed = view.projectId === projectId && view.closed;
  const closed = useClosedTasks(projectId, showClosed);

  // What is being created, edited or confirmed belongs to this project and this session; for any other it is not shown, in the same render.
  const [scoped, setScoped] = useState<Scoped>({ projectId, generation, ui: { mode: 'none' } });
  const ui: Ui = scoped.projectId === projectId && scoped.generation === generation ? scoped.ui : { mode: 'none' };
  const setUi = (next: Ui) => setScoped({ projectId, generation: useAuthStore.getState().sessionGeneration, ui: next });
  const [restarts, setRestarts] = useState(0);
  const [conflict, setConflict] = useState<{ projectId: string; generation: number; value: ConflictAnswer } | null>(null);
  const shownConflict = conflict && conflict.projectId === projectId && conflict.generation === generation ? conflict.value : null;
  const [lastDone, setLastDone] = useState('Saved.');
  // The attempt whose outcome is not known. While it is held, nothing else can be sent: a changed form would carry a NEW mutation id,
  // and the first request may still land, so both could succeed. Only the exact same request can be repeated (same id, same payload),
  // or the attempt is discarded on purpose. Tagged with project and session like the rest of the page state.
  const [attempt, setAttempt] = useState<{ projectId: string; generation: number; again: () => void } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const pending = attempt && attempt.projectId === projectId && attempt.generation === generation ? attempt : null;
  const afterWriteRef = useRef<() => void>(() => undefined);

  const memberRows = members.state.kind === 'fresh' || members.state.kind === 'cached' ? members.state.data : null;
  const names = useMemo(() => (memberRows ? new Map(memberRows.map((row) => [row.userId, row.name])) : null), [memberRows]);
  const list = open.state.kind === 'fresh' || open.state.kind === 'cached' ? open.state.data.tasks : null;
  const closedTasks = closed.state.kind === 'ready' ? closed.state.tasks : [];
  const anyTime = [...(list ?? []), ...(showClosed ? closedTasks : [])].some((task) => task.dueTime !== null);

  // Writing needs a fresh answer for BOTH the tasks and the project (the role and the archived state come from the server, this session).
  const freshProject = project.state.kind === 'fresh' ? project.state.data : null;
  const role = freshProject?.role ?? null;
  const archived = freshProject?.status === 'archived';
  const ready = open.state.kind === 'fresh' && freshProject !== null && !archived;
  const locked = write.busy || !write.online || !ready || pending !== null;

  const afterWrite = () => {
    open.reload();
    project.reload();
    if (showClosed) closed.retry();
  };
  afterWriteRef.current = afterWrite;
  // Starts a write and remembers how to repeat exactly that request (`make` rebuilds the same operation: same id, same payload).
  const start = <V,>(make: () => WriteOp<V>) => {
    const again = () => void write.run(make());
    setAttempt({ projectId, generation: useAuthStore.getState().sessionGeneration, again });
    setDiscarding(false);
    again();
  };
  const settled = () => {
    setAttempt(null);
    setDiscarding(false);
  };
  const discard = () => {
    intent.release();
    settled();
    setUi({ mode: 'none' });
    setConflict(null);
    afterWrite();
  };
  const handlers = <V,>(done: string, after?: (value: V) => void): TaskHandlers<V> => ({
    onDone: (value) => {
      settled();
      intent.release();
      setLastDone(done);
      setUi({ mode: 'none' });
      setConflict(null);
      after?.(value);
      afterWriteRef.current();
    },
    onRefused: (failure) => {
      settled();
      intent.release();
      // A refused entry changes nothing about what is shown; every other refusal says what is shown may be out of date.
      if (!(failure.kind === 'refused' && (failure.reason === 'invalid' || failure.reason === 'conflict'))) afterWriteRef.current();
    },
    onConflict: (found) => setConflict({ projectId, generation: useAuthStore.getState().sessionGeneration, value: found }),
  });

  const submitCreate = (draft: TaskDraft) => {
    if (locked) return;
    const key = JSON.stringify(['create', projectId, me, createBody(draft, '')]);
    const body = createBody(draft, intent.idFor(key));
    start(() => createOp(projectId, body, handlers('Task added.')));
  };
  const submitEdit = (task: ProjectTask, draft: TaskDraft) => {
    if (locked) return;
    const body = updateBody(task, draft, '');
    if (!body) {
      setUi({ mode: 'none' });
      return;
    }
    const key = JSON.stringify(['update', projectId, me, task.id, body]);
    const sent = { ...body, mutationId: intent.idFor(key) };
    start(() => updateOp(projectId, task.id, sent, handlers('Task saved.')));
  };
  const toggle = (task: ProjectTask) => {
    if (locked) return;
    const target = task.status === 'open' ? 'closed' : 'open';
    const id = intent.idFor(JSON.stringify([target === 'closed' ? 'close' : 'reopen', projectId, me, task.id]));
    start(() => statusOp(projectId, task.id, target, id, handlers(target === 'closed' ? 'Task closed.' : 'Task reopened.')));
  };
  // Assign only a person the (fresh) members list shows; unassign and set a status only for someone the task shows as assigned; open tasks only.
  const assigned = (task: ProjectTask, userId: string, adding: boolean, make: () => WriteOp<ProjectTask>) => {
    if (locked || !names || task.status !== 'open') return;
    if (adding ? !names.has(userId) : !task.assignees.some((a) => a.userId === userId)) return;
    start(make);
  };
  const remove = (task: ProjectTask) => {
    if (locked) return;
    const id = intent.idFor(JSON.stringify(['delete', projectId, me, task.id]));
    start(() => deleteOp(projectId, task.id, id, handlers('Task deleted.')));
  };

  const controlsFor = (task: ProjectTask): Controls | null =>
    ready || write.busy
      ? {
          locked,
          me,
          role,
          confirmingDelete: ui.mode === 'delete' && ui.task.id === task.id,
          onEdit: () => { setConflict(null); setUi({ mode: 'edit', task }); },
          onToggle: () => toggle(task),
          onAskDelete: () => setUi({ mode: 'delete', task }),
          onDelete: () => remove(task),
          onCancelDelete: () => setUi({ mode: 'none' }),
          team:
            members.state.kind === 'fresh' && names
              ? {
                  eligible: members.state.data.map((m) => ({ userId: m.userId, name: m.name })),
                  onAssign: (userId) => assigned(task, userId, true, () => assignOp(projectId, task.id, userId, handlers('Assigned.'))),
                  onUnassign: (userId) => assigned(task, userId, false, () => unassignOp(projectId, task.id, userId, handlers('Unassigned.'))),
                  onStatus: (userId, status) => assigned(task, userId, false, () => assignmentStatusOp(projectId, task.id, userId, status, handlers('Status updated.'))),
                }
              : null,
        }
      : null;

  const row = (task: ProjectTask) =>
    ui.mode === 'edit' && ui.task.id === task.id ? (
      <li key={task.id} className={styles.card}>
        <TaskForm key={`${task.id}:${ui.task.updatedAt}:${restarts}`} initial={draftOf(ui.task)} submitLabel="Save task" locked={locked} onSubmit={(draft) => submitEdit(ui.task, draft)} onCancel={() => { setConflict(null); setUi({ mode: 'none' }); }} />
        {shownConflict && shownConflict.task.id === task.id ? (
          <div className={styles.notice} role="group" aria-label="Someone else changed this task">
            <p>Someone else changed this task while you were editing. Nothing was saved.</p>
            <ul>
              {shownConflict.conflicts.map((c) => (
                <li key={c.field}>{c.field}: now {showValue(c.field, c.current)} (you wanted {showValue(c.field, c.requested)})</li>
              ))}
            </ul>
            <button type="button" disabled={locked} onClick={() => { setUi({ mode: 'edit', task: shownConflict.task }); setConflict(null); setRestarts((n) => n + 1); }}>Start again from the latest</button>
          </div>
        ) : null}
      </li>
    ) : (
      <TaskRow key={task.id} task={task} names={names} controls={controlsFor(task)} />
    );

  const waiting = write.phase.kind === 'not-applied' && pending !== null;
  const text = writePhaseText(write.phase, {
    sending: 'Saving…',
    done: lastDone,
    notApplied: "We couldn't confirm that the change was made. You can try again: it won't be applied twice.",
    unresolved: {
      unread: "We couldn't confirm whether the change was made. ",
      differs: "We checked and the task doesn't show the change yet, but it may still arrive. ",
    },
    refusals: { 'rate-limited': 'Too many task changes for now. Try again in a minute.' },
  });
  const archivedNote = archived ? <p className={styles.notice} role="status">This project is archived. Tasks can be read but not changed.</p> : null;

  return (
    <section>
      <ProjectTabs projectId={projectId} />
      <div className={styles.pageHead}>
        <h1>Tasks</h1>
        {ready && ui.mode !== 'create' ? (
          <button type="button" data-variant="primary" className={styles.primaryBtn} disabled={locked} onClick={() => setUi({ mode: 'create' })}><span aria-hidden="true">+ </span>New task</button>
        ) : null}
      </div>
      {!write.online ? <p className={styles.notice} role="status">You're offline. Task changes need a connection.</p> : null}
      {archivedNote}
      <div role="group" aria-label="Which tasks" className={styles.segmented}>
        <button type="button" className={!showClosed ? `${styles.segment} ${styles.segmentOn}` : styles.segment} aria-pressed={!showClosed} onClick={() => setView({ projectId, closed: false })}>Open</button>
        <button type="button" className={showClosed ? `${styles.segment} ${styles.segmentOn}` : styles.segment} aria-pressed={showClosed} onClick={() => setView({ projectId, closed: true })}>Closed</button>
      </div>
      {anyTime ? <p className={styles.meta}>{TIME_NOTE}</p> : null}

      {ui.mode === 'create' ? (
        <TaskForm initial={EMPTY_DRAFT} submitLabel="Add task" locked={locked} onSubmit={submitCreate} onCancel={() => setUi({ mode: 'none' })} />
      ) : null}

      <p aria-live="polite" role="status">
        {write.phase.kind === 'not-applied' && !waiting ? null : text}
        {write.phase.kind === 'unresolved' ? (
          <button type="button" onClick={() => void write.checkAgain()} disabled={write.phase.checking}>
            {write.phase.checking ? 'Checking…' : 'Check again'}
          </button>
        ) : null}
      </p>

      {waiting ? (
        <div className={styles.notice} role="group" aria-label="Unconfirmed change">
          <p>This change is locked until it is settled, so it can't be sent twice. Try the same change again, or discard it.</p>
          {discarding ? (
            <>
              <p>It may still have been saved. If you discard it, the lists are read again so you can see what the server has.</p>
              <button type="button" disabled={!write.online} onClick={discard}>Discard anyway</button>{' '}
              <button type="button" onClick={() => setDiscarding(false)}>Keep it</button>
            </>
          ) : (
            <>
              <button type="button" disabled={!write.online || !ready} onClick={() => pending.again()}>Try again</button>{' '}
              <button type="button" onClick={() => setDiscarding(true)}>Discard this attempt</button>
            </>
          )}
        </div>
      ) : null}

      {!showClosed ? (
        <>
          <CachedNotice state={open.state} />
          <ReadProblem state={open.state} what="the tasks" onRetry={open.reload} />
          {list && list.length === 0 ? <p>No open tasks.</p> : null}
          {list && list.length > 0 ? (
            <ul className={styles.list} aria-label="Open tasks">
              {list.map(row)}
            </ul>
          ) : null}
        </>
      ) : (
        <>
          {!closed.online ? <p className={styles.notice} role="status">Closed tasks need a connection. They aren't saved on this device.</p> : null}
          {closed.online && closed.state.kind === 'loading' ? <LoadingLine /> : null}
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
                  {closedTasks.map(row)}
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
