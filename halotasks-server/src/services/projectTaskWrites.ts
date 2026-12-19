import mongoose, { type ClientSession } from 'mongoose';
import Project from '../models/Project.model';
import ProjectTask from '../models/ProjectTask.model';
import TaskAssignment from '../models/TaskAssignment.model';
import { ACTIVITY_OUTBOX_CAPACITY, PROJECT_TASK_MARKER_WINDOW } from '../config/projectLimits';
import { ActivityBacklogError, ROOM_FILTER, buildEvent, type ActivityInput, type OutboxEvent } from '../utils/projectActivityEvents';
import { drainQuietly } from './projectActivityOutbox';

// The ONLY module that writes ProjectTask and TaskAssignment documents (P5a, P5b, Q13). tests/projects.structure.test.ts fails if any other file
// creates or updates them. Two reasons for one place:
//  - every committed change to an existing document increments `rev` in the SAME single-document write (R2), and this module
//    adds that `$inc` itself, so no call site can forget it;
//  - P6 (D10): every change that is visible to members appends ONE activity event to the `outbox` of the document it changes, in
//    that SAME write (G1), and an outbox that is full makes the write match nothing (G5). The append, the room check and the
//    projection trigger live here and nowhere else. A caller states the event, or passes `activity: null` to say "this write is
//    deliberately not an event" (a recorded no-op); leaving it out on a write that changes something throws.
// No authorization happens here: callers have already checked membership and the per-task rules.

// -- The outbox (P6) --------------------------------------------------------------------------------------------------

/** One host document of an outbox: which model, and the filter that finds it. */
export type OutboxHost = { kind: 'task' | 'assignment' | 'project'; filter: Record<string, unknown> };
// The two models share the query methods used here; one structural type keeps the union from blocking the call.
type HostModel = {
  findOne: (filter: Record<string, unknown>) => { select: (fields: string) => { lean: () => Promise<unknown> } };
  findOneAndUpdate: (filter: Record<string, unknown>, update: Record<string, unknown>, options: Record<string, unknown>) => { lean: () => Promise<unknown> };
  countDocuments: (filter: Record<string, unknown>) => PromiseLike<number>;
  find: (filter: Record<string, unknown>) => { select: (fields: string) => { limit: (n: number) => { lean: () => Promise<unknown> } } };
};
const modelOf = (kind: OutboxHost['kind']): HostModel =>
  (kind === 'task' ? ProjectTask : kind === 'assignment' ? TaskAssignment : Project) as unknown as HostModel;
const hostModel = (host: OutboxHost): HostModel => modelOf(host.kind);

/** Ids of host documents of one kind that still hold events (the partial `outbox.0` index), at most `limit`. For the sweeper (P6c). */
export const pendingHostIds = async (kind: OutboxHost['kind'], limit: number): Promise<string[]> => {
  const rows = (await modelOf(kind).find({ 'outbox.0': { $exists: true } }).select('_id').limit(limit).lean()) as Array<{ _id: unknown }>;
  return rows.map((row) => String(row._id));
};

/** The pending events of a host document (oldest first), and what the projector needs to know about it. null = no such document. */
export const readOutbox = async (host: OutboxHost): Promise<{ id: string; projectId: unknown; events: OutboxEvent[] } | null> => {
  const row = (await hostModel(host).findOne(host.filter).select('+outbox').lean()) as { _id: unknown; projectId: unknown; outbox?: OutboxEvent[] } | null;
  // A Project document is its own project: its id is what the feed groups by.
  return row ? { id: String(row._id), projectId: host.kind === 'project' ? row._id : row.projectId, events: row.outbox ?? [] } : null;
};

/**
 * Removes projected events from a host's outbox. NOT a visible change: it moves neither `rev` nor `updatedAt`, so it cannot wake a
 * poller or disturb a conflict check (the list version token and every edit base stay as they were).
 */
export const pullOutbox = async (host: OutboxHost, id: string, eventIds: string[]): Promise<void> => {
  await hostModel(host).findOneAndUpdate({ _id: id }, { $pull: { outbox: { eventId: { $in: eventIds } } } }, { timestamps: false, returnDocument: 'after' }).lean();
};

// One count, so a write that misses for an ordinary reason (a replay, a changed state) costs one cheap probe, not a read of the outbox.
const outboxFull = async (host: OutboxHost): Promise<boolean> =>
  (await hostModel(host).countDocuments({ ...host.filter, [`outbox.${ACTIVITY_OUTBOX_CAPACITY - 1}`]: { $exists: true } })) > 0;

/**
 * Runs a write that carries the room condition. A miss with a full outbox drains once and tries again; still full means nothing
 * was written and the caller is told (503 ACTIVITY_BACKLOG, G5). A miss for any other reason is returned as null, as before.
 */
const withRoom = async <T,>(attempt: () => Promise<T | null>, host: OutboxHost): Promise<T | null> => {
  const first = await attempt();
  if (first) return first;
  if (!(await outboxFull(host))) return null;
  await drainQuietly(host);
  const second = await attempt();
  if (second) return second;
  if (await outboxFull(host)) throw new ActivityBacklogError();
  return null;
};

const eventFor = (activity: ActivityInput | null | undefined, changes: boolean): OutboxEvent | null => {
  if (activity) return buildEvent(activity);
  if (activity === undefined && changes) throw new Error('A project change must state its activity event, or null when it is deliberately none');
  return null;
};

export type TaskMarker = { id: string; fp: string; by: string };

export type NewProjectTask = {
  _id: mongoose.Types.ObjectId;
  projectId: string;
  createdBy: string;
  createMutationId: string;
  createFp: string;
  title: string;
  description: string;
  priority: 'low' | 'medium' | 'high';
  tags: string[];
  dueDate?: Date;
  dueTime?: string;
};

/** Creates a task (status open, rev 0). A duplicate (projectId, createdBy, createMutationId) fails on the unique index. */
export const insertProjectTask = async (doc: NewProjectTask, activity: ActivityInput): Promise<Record<string, unknown>> => {
  // The creation event is part of the document itself: the task and its event exist together or not at all (G1).
  const created = await ProjectTask.create({ ...doc, status: 'open', rev: 0, outbox: [buildEvent(activity)] });
  await drainQuietly({ kind: 'task', filter: { _id: doc._id } });
  const { outbox: _outbox, ...view } = created.toObject() as unknown as Record<string, unknown>;
  return view;
};

export type ProjectTaskWrite = {
  projectId: string;
  taskId: string;
  /**
   * The mutation this write applies (id + actor). It is pushed in the same write, and a task that already holds this actor's id
   * matches nothing. A write with no `set`/`unset` records a successful no-op (the marker and `rev` only).
   */
  marker: TaskMarker;
  set?: Record<string, unknown>;
  unset?: Record<string, 1>;
  /** Further equality conditions the write requires (for example `status`, or that the task is not deleted). */
  require?: Record<string, unknown>;
  /** Further clauses that must all hold (the #62 observed-value pins). */
  and?: Record<string, unknown>[];
  /** The event this change is (P6). `null` = deliberately none. Required whenever `set` or `unset` change something. */
  activity?: ActivityInput | null;
};

/**
 * One conditional single-document write. Returns the document after the change, or null when the filter matched nothing
 * (the task is gone or in another project, the mutation was already applied, or a required condition no longer held).
 */
export const writeProjectTask = async ({ projectId, taskId, marker, set, unset, require, and, activity }: ProjectTaskWrite) => {
  const changes = Boolean((set && Object.keys(set).length > 0) || (unset && Object.keys(unset).length > 0));
  const event = eventFor(activity, changes);
  const host: OutboxHost = { kind: 'task', filter: { _id: taskId, projectId } };
  const attempt = () =>
    ProjectTask.findOneAndUpdate(
      {
        _id: taskId,
        projectId,
        // the duplicate guard: a mutation id THIS USER already applied to the task matches nothing, so a replay writes nothing.
        // Scoped to (id, actor): another member's identical id is an independent mutation and is never suppressed by it.
        appliedMutations: { $not: { $elemMatch: { id: marker.id, by: new mongoose.Types.ObjectId(marker.by) } } },
        ...(require ?? {}),
        ...(and && and.length > 0 ? { $and: and } : {}),
        // P6: a full outbox matches nothing (G5)
        ...(event ? ROOM_FILTER : {}),
      },
      {
        ...(set && Object.keys(set).length > 0 ? { $set: set } : {}),
        ...(unset && Object.keys(unset).length > 0 ? { $unset: unset } : {}),
        // the marker rides the same write as the change, so they apply together or not at all; so does the activity event (G1)
        $push: { appliedMutations: { $each: [marker], $slice: -PROJECT_TASK_MARKER_WINDOW }, ...(event ? { outbox: event } : {}) },
        // R2: every committed change moves the version token
        $inc: { rev: 1 },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean();

  const written = event ? await withRoom(attempt, host) : await attempt();
  if (written && event) await drainQuietly(host);
  return written;
};

// -- Assignments (P5b) ------------------------------------------------------------------------------------------------
// Target-state operations: no mutation id and no marker (repeating one changes nothing). An assignment write touches ONLY its own
// row (C2), never the task document, and moves only that row's `rev`.

export type NewAssignment = {
  _id: mongoose.Types.ObjectId;
  projectId: string;
  taskId: string;
  userId: string;
  assignedBy: string;
};

/** Adds an assignee (status todo, rev 0). A second row for the same (task, user) fails on the unique index. */
export const insertAssignment = async (doc: NewAssignment, activity: ActivityInput): Promise<Record<string, unknown>> => {
  const event = buildEvent(activity);
  // The event that made this row assigned is recorded with it (P8b): a later revive overwrites it, so work queued for an earlier one can tell.
  const created = await TaskAssignment.create({ ...doc, status: 'todo', rev: 0, ...(event.type === 'task.assigned' ? { assignedEventId: event.eventId } : {}), outbox: [event] });
  await drainQuietly({ kind: 'assignment', filter: { _id: doc._id } });
  const { outbox: _outbox, ...view } = created.toObject() as unknown as Record<string, unknown>;
  return view;
};

export type AssignmentWrite = {
  projectId: string;
  taskId: string;
  userId: string;
  /** The state the write requires (for example `removedAt: null`): a row that changed meanwhile matches nothing. */
  require: Record<string, unknown>;
  set?: Record<string, unknown>;
  unset?: Record<string, 1>;
  /** The event this change is (P6). `null` = deliberately none. Required whenever `set` or `unset` change something. */
  activity?: ActivityInput | null;
};

/** One conditional single-document write of one assignment row. Returns the row after the change, or null when nothing matched. */
export const writeAssignment = async ({ projectId, taskId, userId, require, set, unset, activity }: AssignmentWrite) => {
  const changes = Boolean((set && Object.keys(set).length > 0) || (unset && Object.keys(unset).length > 0));
  const event = eventFor(activity, changes);
  const host: OutboxHost = { kind: 'assignment', filter: { projectId, taskId, userId } };
  // Assigning (a revive) records which event did it, in the same write (P8b).
  const incarnation = event && event.type === 'task.assigned' ? { assignedEventId: event.eventId } : {};
  const attempt = () =>
    TaskAssignment.findOneAndUpdate(
      { projectId, taskId, userId, ...require, ...(event ? ROOM_FILTER : {}) },
      {
        ...((set && Object.keys(set).length > 0) || Object.keys(incarnation).length > 0 ? { $set: { ...(set ?? {}), ...incarnation } } : {}),
        ...(unset && Object.keys(unset).length > 0 ? { $unset: unset } : {}),
        // the activity event rides the same write as the change (G1, P6)
        ...(event ? { $push: { outbox: event } } : {}),
        // R2: every committed change moves the version token
        $inc: { rev: 1 },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean();

  const written = event ? await withRoom(attempt, host) : await attempt();
  if (written && event) await drainQuietly(host);
  return written;
};

// -- The project document as a host (P6b) -----------------------------------------------------------------------------
// Project, membership and invitation events ride the `Project` document: every membership transaction already writes it first
// (the lock), and a project-level change is a single-document write of it. Same rules as above: one event per change, appended
// in the same write or transaction, a full outbox refuses the change, the drain moves nothing a client can see.

/**
 * Appends one event to a project's outbox INSIDE a membership transaction (so it commits or aborts with the change it
 * describes). A full outbox throws, which aborts the transaction: the caller drains and tries the whole change once more
 * (services/projectMembership.ts `outcome`), and a second failure is reported as 503 ACTIVITY_BACKLOG. Not `updatedAt`.
 */
export const appendProjectEvent = async (projectId: string, activity: ActivityInput, session: ClientSession): Promise<void> => {
  const written = await Project.findOneAndUpdate(
    { _id: projectId, ...ROOM_FILTER },
    { $push: { outbox: buildEvent(activity) } },
    { session, timestamps: false, returnDocument: 'after' },
  ).lean();
  if (!written) throw new ActivityBacklogError(projectId);
};

/**
 * One conditional single-document write of a project, with its event in the same write. `activity: null` = deliberately none
 * (the caller has nothing to record). Returns null when the filter matches nothing, as before.
 */
export const writeProjectDocument = async (filter: Record<string, unknown>, update: Record<string, unknown>, activity: ActivityInput | null) => {
  const event = activity ? buildEvent(activity) : null;
  const host: OutboxHost = { kind: 'project', filter: { _id: filter._id } };
  const attempt = () =>
    Project.findOneAndUpdate(
      { ...filter, ...(event ? ROOM_FILTER : {}) },
      event ? { ...update, $push: { outbox: event } } : update,
      { returnDocument: 'after', runValidators: true },
    ).lean();
  const written = event ? await withRoom(attempt, host) : await attempt();
  if (written && event) await drainQuietly(host);
  return written;
};

/** Creates a project together with its creation event (one document, one write). */
export const insertProject = async (doc: Record<string, unknown>, activity: ActivityInput) => {
  const created = await Project.create({ ...doc, outbox: [buildEvent(activity)] });
  const { outbox: _outbox, ...record } = created.toObject() as unknown as Record<string, unknown>;
  return record;
};
