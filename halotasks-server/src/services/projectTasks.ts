import mongoose from 'mongoose';
import ProjectTask from '../models/ProjectTask.model';
import { MAX_OPEN_PROJECT_TASKS, PROJECT_TASK_MAX_BASE_ATTEMPTS } from '../config/projectLimits';
import { PROJECT_FORBIDDEN } from '../middleware/projectAccess.middleware';
import { fingerprintOf } from '../utils/mutationFingerprint';
import type { ProjectRole } from '../utils/projectPermissions';
import { mayCloseTask, mayDeleteTask, mayEditTask, mayRestoreTask, maySeeDeletedTasks } from '../utils/projectTaskRules';
import { formatTaskVersion } from '../utils/projectTaskVersion';
import {
  DUE_TIME_NEEDS_DUE_DATE,
  type CreateTaskInput,
  type ProjectTaskFields,
  type TaskListQuery,
  type UpdateTaskInput,
} from '../utils/projectTaskValidators';
import { TASK_FIELD_CONFLICT, evaluateBase, type BaseValues, type Verdict } from '../utils/taskConflict';
import { TASK_DUE_DATE_REMOVED } from '../utils/taskValidators';
import { activeAssigneeIds, aggregateAssignments, loadAssignees, type AssigneeView } from './projectAssignmentReads';
import { ACTIVITY_BACKLOG, ACTIVITY_BACKLOG_MESSAGE, ActivityBacklogError, type ActivityInput } from '../utils/projectActivityEvents';
import { insertProjectTask, writeProjectTask, type TaskMarker } from './projectTaskWrites';

// The project task domain service (P5a; assignees on every view and in the close rule, P5b). Like services/projects.ts it does NOT authorize the caller as a member of the
// project (the middleware did, for this request); it does apply the rules about one task (utils/projectTaskRules.ts).
// It returns `{ status, body }`, the HTTP answer. It never imports personal task code (D2): the project equivalents of the
// personal constants are defined here and in config/projectLimits.ts.

export type ServiceResult = { status: number; body: Record<string, unknown>; replayed?: boolean };
export const reply = (status: number, body: Record<string, unknown>): ServiceResult => ({ status, body });

export const TASK_NOT_FOUND = { message: 'Task not found' };
export const MUTATION_ID_REUSED = 'MUTATION_ID_REUSED';
export const TASK_BUSY = 'TASK_BUSY';
export const PROJECT_TASK_LIMIT_REACHED = 'PROJECT_TASK_LIMIT_REACHED';
const LIMIT_MESSAGE = `A project can have at most ${MAX_OPEN_PROJECT_TASKS} open tasks. Close or delete some to add more.`;
const REUSED_MESSAGE = 'This mutation id was already used for a different change.';
const CONFLICT_MESSAGE = 'The task changed since this edit began; nothing was changed.';
const BUSY_MESSAGE = 'The task kept changing while this update was checked; nothing was changed.';

export type TaskContext = { userId: string; role: ProjectRole; projectId: string; membershipRevision: number };

export type Row = Record<string, any>;
export const OBJECT_ID = /^[a-f0-9]{24}$/i;
export const isTaskId = (id: unknown): id is string => typeof id === 'string' && OBJECT_ID.test(id);
const text = (value: unknown) => (value == null ? null : String(value));

/** The response shape of a task. Explicit fields only: markers, `rev` and the create fingerprint never leave the server. */
export const toTaskView = (task: Row, assignees: AssigneeView[] = []) => ({
  id: String(task._id),
  projectId: String(task.projectId),
  title: task.title,
  description: task.description ?? '',
  priority: task.priority ?? 'medium',
  tags: Array.from((task.tags ?? []) as string[]),
  dueDate: task.dueDate ?? null,
  dueTime: task.dueTime ?? null,
  status: task.status ?? 'open',
  closedAt: task.closedAt ?? null,
  closedBy: text(task.closedBy),
  deletedAt: task.deletedAt ?? null,
  deletedBy: text(task.deletedBy),
  createdBy: String(task.createdBy),
  createdAt: task.createdAt,
  updatedAt: task.updatedAt,
  // P5b: the assignees who are still active members (read-time rule, D5.5); [] when nobody is assigned
  assignees,
});

/** A task view with its assignees read now. */
export const viewOf = async (ctx: TaskContext, task: Row) => toTaskView(task, (await loadAssignees(ctx.projectId, [String(task._id)])).get(String(task._id)) ?? []);

const isMongooseInputError = (error: unknown): boolean => error instanceof mongoose.Error.ValidationError || error instanceof mongoose.Error.CastError;

// A Mongoose validation/cast error the explicit checks did not anticipate is a 400, not a 500. Genuine errors rethrow.
export const guarded = async (run: () => Promise<ServiceResult>): Promise<ServiceResult> => {
  try {
    return await run();
  } catch (error) {
    if (isMongooseInputError(error)) {
      console.error('[ProjectTasks] Rejected malformed task data:', error);
      return reply(400, { message: 'Invalid task data' });
    }
    // P6 (G5): the change could not be recorded as activity, so it was not made. Retryable.
    if (error instanceof ActivityBacklogError) return reply(503, { message: ACTIVITY_BACKLOG_MESSAGE, code: ACTIVITY_BACKLOG });
    throw error;
  }
};

const isDuplicateKeyError = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 11000;

/** The activity event of a change to one task (P6). The title is a snapshot, so a later rename or deletion keeps the entry readable. */
export const taskEvent = (ctx: TaskContext, type: ActivityInput['type'], taskId: string, title: unknown, data: Record<string, unknown> = {}): ActivityInput => ({
  type,
  actorId: ctx.userId,
  taskId,
  data: { title: String(title ?? ''), ...data },
});

const sameTime = (a: unknown, b: unknown) => (a == null && b == null) || (a != null && b != null && new Date(a as Date).getTime() === new Date(b as Date).getTime());

/** Names of the fields an edit actually changes, compared with the task as it was read. Never values (D10: no content in activity). */
export const changedFieldNames = (current: Row, fields: UpdateTaskInput['fields']): string[] => {
  const changed: string[] = [];
  if (fields.title !== undefined && fields.title !== current.title) changed.push('title');
  if (fields.description !== undefined && fields.description !== (current.description ?? '')) changed.push('description');
  if (fields.priority !== undefined && fields.priority !== (current.priority ?? 'medium')) changed.push('priority');
  if (fields.tags !== undefined && JSON.stringify(fields.tags) !== JSON.stringify(Array.from((current.tags ?? []) as string[]))) changed.push('tags');
  if (fields.dueDate !== undefined && !sameTime(fields.dueDate, current.dueDate)) changed.push('dueDate');
  if (fields.dueTime !== undefined && fields.dueTime !== (current.dueTime ?? undefined)) changed.push('dueTime');
  if (fields.clear.dueDate && current.dueDate != null && !changed.includes('dueDate')) changed.push('dueDate');
  if ((fields.clear.dueDate || (fields.clear.dueTime && fields.dueTime === undefined)) && current.dueTime != null && !changed.includes('dueTime')) changed.push('dueTime');
  return changed;
};

// -- Reads ------------------------------------------------------------------------------------------------------------

export const readTask = (ctx: TaskContext, taskId: string, withMarkers = false): Promise<Row | null> => {
  const query = ProjectTask.findOne({ _id: taskId, projectId: ctx.projectId });
  return (withMarkers ? query.select('+appliedMutations') : query).lean() as unknown as Promise<Row | null>;
};

const countOpen = (ctx: TaskContext): Promise<number> =>
  ProjectTask.countDocuments({ projectId: ctx.projectId, status: 'open', deletedAt: null }) as unknown as Promise<number>;

const isDeleted = (task: Row) => task.deletedAt != null;
/** The marker THIS USER left for this mutation id. Another member's marker with the same id is not a replay of this request. */
const markerOf = (task: Row, id: string, userId: string): TaskMarker | undefined =>
  Array.isArray(task.appliedMutations) ? task.appliedMutations.find((row: Row) => row.id === id && String(row.by) === userId) : undefined;

/**
 * The version token (R2): membership revision, then count and sum of `rev` for tasks and for assignments. Computed BEFORE the list is read and
 * returned as it was then (see utils/projectTaskVersion.ts).
 */
export const computeVersion = async (ctx: TaskContext): Promise<string> => {
  const [group] = (await ProjectTask.aggregate([
    { $match: { projectId: new mongoose.Types.ObjectId(ctx.projectId) } },
    { $group: { _id: null, count: { $sum: 1 }, revSum: { $sum: '$rev' } } },
  ])) as Array<{ count: number; revSum: number }>;
  const assignments = await aggregateAssignments(ctx.projectId);
  return formatTaskVersion({
    membershipRevision: ctx.membershipRevision,
    taskCount: group?.count ?? 0,
    taskRevSum: group?.revSum ?? 0,
    assignmentCount: assignments.count,
    assignmentRevSum: assignments.revSum,
  });
};

/** Task views for a list: one assignee read for the whole page. */
const withAssignees = async (ctx: TaskContext, tasks: Row[]) => {
  const assignees = await loadAssignees(ctx.projectId, tasks.map((task) => String(task._id)));
  return tasks.map((task) => toTaskView(task, assignees.get(String(task._id)) ?? []));
};

export const listTasks = (ctx: TaskContext, query: TaskListQuery): Promise<ServiceResult> =>
  guarded(async () => {
    if (query.status === 'open') {
      const version = await computeVersion(ctx); // BEFORE the list: a write in between costs one extra refetch, never a missed one
      if (query.known === version) return reply(200, { unchanged: true, version });
      const tasks = (await ProjectTask.find({ projectId: ctx.projectId, status: 'open', deletedAt: null }).sort({ createdAt: -1, _id: -1 }).lean()) as unknown as Row[];
      return reply(200, { tasks: await withAssignees(ctx, tasks), version });
    }

    if (query.status === 'deleted' && !maySeeDeletedTasks(ctx)) return reply(403, PROJECT_FORBIDDEN);
    const filter: Record<string, unknown> = query.status === 'closed' ? { projectId: ctx.projectId, status: 'closed', deletedAt: null } : { projectId: ctx.projectId, deletedAt: { $ne: null } };
    const { page, limit, skip } = query.pagination;
    const [tasks, total] = await Promise.all([
      ProjectTask.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).lean() as unknown as Promise<Row[]>,
      ProjectTask.countDocuments(filter) as unknown as Promise<number>,
    ]);
    return reply(200, { tasks: await withAssignees(ctx, tasks), page, limit, total, hasMore: skip + tasks.length < total });
  });

export const getTask = (ctx: TaskContext, taskId: unknown): Promise<ServiceResult> =>
  guarded(async () => {
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    const task = await readTask(ctx, taskId);
    if (!task || (isDeleted(task) && !maySeeDeletedTasks(ctx))) return reply(404, TASK_NOT_FOUND);
    return reply(200, { task: await viewOf(ctx, task) });
  });

// -- Replays ----------------------------------------------------------------------------------------------------------

/** The answer for a mutation id the task already holds: a replay (same change) or a reuse (a different one). */
const answerForMarker = async (ctx: TaskContext, task: Row, marker: TaskMarker, fp: string): Promise<ServiceResult> =>
  marker.fp !== fp ? reply(409, { message: REUSED_MESSAGE, code: MUTATION_ID_REUSED }) : { ...reply(200, { task: await viewOf(ctx, task) }), replayed: true };

const iso = (value: Date | undefined) => (value ? value.toISOString() : null);
const fieldsForFingerprint = (fields: ProjectTaskFields) => ({
  title: fields.title,
  description: fields.description,
  priority: fields.priority,
  tags: fields.tags,
  dueDate: fields.dueDate ? iso(fields.dueDate) : undefined,
  dueTime: fields.dueTime,
  clearDueDate: fields.clear.dueDate || undefined,
  clearDueTime: fields.clear.dueTime || undefined,
});
const baseForFingerprint = (base: BaseValues | undefined) =>
  base === undefined ? undefined : Object.fromEntries(Object.entries(base).map(([key, value]) => [key, value instanceof Date ? value.toISOString() : value]));

// -- Create -----------------------------------------------------------------------------------------------------------

export const createTask = (ctx: TaskContext, input: CreateTaskInput): Promise<ServiceResult> =>
  guarded(async () => {
    const { mutationId, fields } = input;
    const fp = fingerprintOf({
      kind: 'create',
      title: fields.title,
      description: fields.description ?? '',
      priority: fields.priority ?? 'medium',
      tags: fields.tags ?? [],
      dueDate: iso(fields.dueDate),
      dueTime: fields.dueTime ?? null,
    });

    // A create this member already made with this id: a retry. The same id with another payload is refused.
    const answerExisting = async (): Promise<ServiceResult | null> => {
      const existing = (await ProjectTask.findOne({ projectId: ctx.projectId, createdBy: ctx.userId, createMutationId: mutationId }).lean()) as unknown as Row | null;
      if (!existing) return null;
      return existing.createFp !== fp ? reply(409, { message: REUSED_MESSAGE, code: MUTATION_ID_REUSED }) : { ...reply(200, { task: await viewOf(ctx, existing) }), replayed: true };
    };
    const first = await answerExisting();
    if (first) return first;

    if ((await countOpen(ctx)) >= MAX_OPEN_PROJECT_TASKS) return reply(409, { code: PROJECT_TASK_LIMIT_REACHED, message: LIMIT_MESSAGE });

    try {
      const newId = new mongoose.Types.ObjectId();
      const created = await insertProjectTask({
        _id: newId,
        projectId: ctx.projectId,
        createdBy: ctx.userId,
        createMutationId: mutationId,
        createFp: fp,
        title: fields.title,
        description: fields.description ?? '',
        priority: fields.priority ?? 'medium',
        tags: fields.tags ?? [],
        ...(fields.dueDate ? { dueDate: fields.dueDate } : {}),
        ...(fields.dueTime ? { dueTime: fields.dueTime } : {}),
      }, taskEvent(ctx, 'task.created', String(newId), fields.title));
      return reply(201, { task: toTaskView(created as Row) }); // nobody is assigned to a new task
    } catch (error) {
      // Two requests with the same id raced: the unique index let one insert win. The other is a retry of it.
      if (isDuplicateKeyError(error)) {
        const winner = await answerExisting();
        if (winner) return winner;
      }
      throw error;
    }
  });

// -- Edit (#62 semantics) ---------------------------------------------------------------------------------------------

export const updateTask = (ctx: TaskContext, taskId: unknown, input: UpdateTaskInput): Promise<ServiceResult> =>
  guarded(async () => {
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    const { mutationId, fields, base } = input;
    const fp = fingerprintOf({ kind: 'update', ...fieldsForFingerprint(fields), base: baseForFingerprint(base) });
    const marker: TaskMarker = { id: mutationId, fp, by: ctx.userId };

    for (let attempt = 0; attempt < PROJECT_TASK_MAX_BASE_ATTEMPTS; attempt += 1) {
      const current = await readTask(ctx, taskId, true);
      if (!current || isDeleted(current)) return reply(404, TASK_NOT_FOUND);
      const prior = markerOf(current, mutationId, ctx.userId);
      if (prior) return answerForMarker(ctx, current, prior, fp);
      if (!mayEditTask(ctx, { createdBy: String(current.createdBy), assigneeIds: [] /* not used by this rule */ })) return reply(403, PROJECT_FORBIDDEN);

      // Conflict check (#62, opt-in: only an edit that carries `base`). After the replay check, so an applied edit still
      // answers as a replay however the field has changed since. A conflict writes nothing and leaves no marker.
      let verdict: Verdict | undefined;
      if (base) {
        verdict = evaluateBase(current, base, fields);
        if (verdict.conflicts.length > 0) {
          return reply(409, { message: CONFLICT_MESSAGE, code: TASK_FIELD_CONFLICT, conflicts: verdict.conflicts, task: await viewOf(ctx, current) });
        }
      }

      // The due time must always sit next to a due date; clearing the date clears the time with it.
      const dueDateAfter = fields.clear.dueDate ? false : fields.dueDate !== undefined || current.dueDate != null;
      if (fields.dueTime !== undefined && !dueDateAfter) return reply(400, { message: DUE_TIME_NEEDS_DUE_DATE });
      const relyOnStoredDueDate = fields.dueTime !== undefined && fields.dueDate === undefined;

      const set = {
        ...(fields.title !== undefined ? { title: fields.title } : {}),
        ...(fields.description !== undefined ? { description: fields.description } : {}),
        ...(fields.priority !== undefined ? { priority: fields.priority } : {}),
        ...(fields.tags !== undefined ? { tags: fields.tags } : {}),
        ...(fields.dueDate !== undefined ? { dueDate: fields.dueDate } : {}),
        ...(fields.dueTime !== undefined ? { dueTime: fields.dueTime } : {}),
      };
      const unset: Record<string, 1> = {
        ...(fields.clear.dueDate ? { dueDate: 1, dueTime: 1 } : {}),
        ...(fields.clear.dueTime && fields.dueTime === undefined ? { dueTime: 1 } : {}),
      };

      const edited = changedFieldNames(current, fields);
      const written = (await writeProjectTask({
        projectId: ctx.projectId,
        taskId,
        marker,
        set,
        unset,
        require: { deletedAt: null, ...(relyOnStoredDueDate ? { dueDate: { $exists: true, $ne: null } } : {}) },
        and: verdict ? verdict.clauses : undefined,
        // an edit that changes nothing is still applied and recorded as before, but is not an event
        activity: edited.length > 0 ? taskEvent(ctx, 'task.edited', taskId, fields.title ?? current.title, { fields: edited }) : null,
      })) as Row | null;
      if (written) return reply(200, { task: await viewOf(ctx, written) });

      // A miss: the task is gone or deleted, this mutation was applied meanwhile, or a pinned field changed after it was read.
      const latest = await readTask(ctx, taskId, true);
      if (!latest || isDeleted(latest)) return reply(404, TASK_NOT_FOUND);
      const applied = markerOf(latest, mutationId, ctx.userId);
      if (applied) return answerForMarker(ctx, latest, applied, fp);
      if (relyOnStoredDueDate && latest.dueDate == null) {
        return reply(409, { message: 'Task changed while it was being updated; reload and try again', code: TASK_DUE_DATE_REMOVED });
      }
      // not a conflict yet: the fresh read decides, a bounded number of times
    }
    return reply(503, { message: BUSY_MESSAGE, code: TASK_BUSY });
  });

// -- Close / reopen (Q5: compare-and-set on status) -------------------------------------------------------------------

export const changeTaskStatus = (ctx: TaskContext, taskId: unknown, mutationId: string, target: 'open' | 'closed'): Promise<ServiceResult> =>
  guarded(async () => {
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    const from = target === 'closed' ? 'open' : 'closed';
    const fp = fingerprintOf({ kind: target === 'closed' ? 'close' : 'reopen' });
    const marker: TaskMarker = { id: mutationId, fp, by: ctx.userId };
    const now = new Date();

    for (let attempt = 0; attempt < PROJECT_TASK_MAX_BASE_ATTEMPTS; attempt += 1) {
      const current = await readTask(ctx, taskId, true);
      if (!current || isDeleted(current)) return reply(404, TASK_NOT_FOUND);
      const prior = markerOf(current, mutationId, ctx.userId);
      if (prior) return answerForMarker(ctx, current, prior, fp);
      // D5.2: the creator, a current assignee, an Owner, or any member while nobody is assigned (utils/projectTaskRules.ts). The
      // assignees are read with the task; an assignment that changes between this read and the write is not re-checked (Q9: a window of one request).
      if (!mayCloseTask(ctx, { createdBy: String(current.createdBy), assigneeIds: await activeAssigneeIds(ctx.projectId, taskId) })) return reply(403, PROJECT_FORBIDDEN);
      // Already in the wanted state: a successful no-op. It is RECORDED like any other mutation (marker + rev, no business
      // field), so the same id stays a replay even after the task's state changes again.
      const noop = current.status === target;
      if (!noop && target === 'open' && (await countOpen(ctx)) >= MAX_OPEN_PROJECT_TASKS) return reply(409, { code: PROJECT_TASK_LIMIT_REACHED, message: LIMIT_MESSAGE });

      const written = (await writeProjectTask({
        projectId: ctx.projectId,
        taskId,
        marker,
        ...(noop ? {} : target === 'closed' ? { set: { status: 'closed', closedAt: now, closedBy: ctx.userId } } : { set: { status: 'open' }, unset: { closedAt: 1, closedBy: 1 } }),
        require: { status: noop ? target : from, deletedAt: null },
        activity: noop ? null : taskEvent(ctx, target === 'closed' ? 'task.closed' : 'task.reopened', taskId, current.title),
      })) as Row | null;
      if (written) return reply(200, { task: await viewOf(ctx, written) });
      // A miss: gone or deleted (404), this mutation recorded meanwhile (replay), or the status changed after the read (the
      // fresh read at the top decides again: a no-op that another request produced is recorded, not skipped).
    }
    return reply(503, { message: BUSY_MESSAGE, code: TASK_BUSY });
  });

// -- Delete and restore (soft; D12) -----------------------------------------------------------------------------------

export const deleteTask = (ctx: TaskContext, taskId: unknown, mutationId: string): Promise<ServiceResult> =>
  guarded(async () => {
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    const fp = fingerprintOf({ kind: 'delete' });
    const marker: TaskMarker = { id: mutationId, fp, by: ctx.userId };

    for (let attempt = 0; attempt < PROJECT_TASK_MAX_BASE_ATTEMPTS; attempt += 1) {
      const current = await readTask(ctx, taskId, true);
      if (!current) return reply(404, TASK_NOT_FOUND);
      // A retry of the delete that was applied answers with the deleted task; any other request for a deleted task is "not found".
      const prior = markerOf(current, mutationId, ctx.userId);
      if (prior) return answerForMarker(ctx, current, prior, fp);
      if (isDeleted(current)) return reply(404, TASK_NOT_FOUND);
      if (!mayDeleteTask(ctx, { createdBy: String(current.createdBy), assigneeIds: [] /* not used by this rule */ })) return reply(403, PROJECT_FORBIDDEN);

      const written = (await writeProjectTask({
        projectId: ctx.projectId,
        taskId,
        marker,
        set: { deletedAt: new Date(), deletedBy: ctx.userId },
        require: { deletedAt: null },
        activity: taskEvent(ctx, 'task.deleted', taskId, current.title),
      })) as Row | null;
      if (written) return reply(200, { task: await viewOf(ctx, written) });

      const latest = await readTask(ctx, taskId, true);
      if (!latest) return reply(404, TASK_NOT_FOUND);
      const applied = markerOf(latest, mutationId, ctx.userId);
      if (applied) return answerForMarker(ctx, latest, applied, fp);
      if (isDeleted(latest)) return reply(404, TASK_NOT_FOUND);
    }
    return reply(503, { message: BUSY_MESSAGE, code: TASK_BUSY });
  });

export const restoreTask = (ctx: TaskContext, taskId: unknown, mutationId: string): Promise<ServiceResult> =>
  guarded(async () => {
    // C1(a): restore is `task.delete` plus a per-task Owner rule. Role alone decides, so it is answered before any read.
    if (!mayRestoreTask(ctx)) return reply(403, PROJECT_FORBIDDEN);
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    const fp = fingerprintOf({ kind: 'restore' });
    const marker: TaskMarker = { id: mutationId, fp, by: ctx.userId };

    for (let attempt = 0; attempt < PROJECT_TASK_MAX_BASE_ATTEMPTS; attempt += 1) {
      const current = await readTask(ctx, taskId, true);
      if (!current) return reply(404, TASK_NOT_FOUND);
      const prior = markerOf(current, mutationId, ctx.userId);
      if (prior) return answerForMarker(ctx, current, prior, fp);
      // Not deleted: already restored, a successful no-op that is recorded like any other mutation (marker + rev only).
      const noop = !isDeleted(current);
      if (!noop && current.status === 'open' && (await countOpen(ctx)) >= MAX_OPEN_PROJECT_TASKS) return reply(409, { code: PROJECT_TASK_LIMIT_REACHED, message: LIMIT_MESSAGE });

      const written = (await writeProjectTask({
        projectId: ctx.projectId,
        taskId,
        marker,
        ...(noop ? {} : { unset: { deletedAt: 1, deletedBy: 1 } }),
        require: { deletedAt: noop ? null : { $ne: null } },
        activity: noop ? null : taskEvent(ctx, 'task.restored', taskId, current.title),
      })) as Row | null;
      if (written) return reply(200, { task: await viewOf(ctx, written) });
      // A miss: gone (404), recorded meanwhile (replay), or the deletion state changed after the read: read again.
    }
    return reply(503, { message: BUSY_MESSAGE, code: TASK_BUSY });
  });

/** The open, not deleted tasks among these ids, only the fields My Work shows (P7a). Makes no query for an empty list. */
export const loadOpenTasksByIds = async (taskIds: string[]): Promise<Row[]> => {
  if (taskIds.length === 0) return [];
  return (await ProjectTask.find({ _id: { $in: taskIds }, status: 'open', deletedAt: null })
    .select('projectId title priority dueDate dueTime createdAt')
    .lean()) as unknown as Row[];
};
