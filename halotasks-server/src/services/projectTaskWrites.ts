import mongoose from 'mongoose';
import ProjectTask from '../models/ProjectTask.model';
import { PROJECT_TASK_MARKER_WINDOW } from '../config/projectLimits';

// The ONLY module that writes ProjectTask documents (P5a, Q13). tests/projects.structure.test.ts fails if any other file
// creates or updates them. Two reasons for one place:
//  - every committed change to an existing document increments `rev` in the SAME single-document write (R2), and this module
//    adds that `$inc` itself, so no call site can forget it;
//  - P6 adds the activity outbox append here, in one place. No activity, event or outbox code exists in P5.
// No authorization happens here: callers have already checked membership and the per-task rules.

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
export const insertProjectTask = async (doc: NewProjectTask): Promise<Record<string, unknown>> => {
  const created = await ProjectTask.create({ ...doc, status: 'open', rev: 0 });
  return created.toObject() as unknown as Record<string, unknown>;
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
};

/**
 * One conditional single-document write. Returns the document after the change, or null when the filter matched nothing
 * (the task is gone or in another project, the mutation was already applied, or a required condition no longer held).
 */
export const writeProjectTask = ({ projectId, taskId, marker, set, unset, require, and }: ProjectTaskWrite) =>
  ProjectTask.findOneAndUpdate(
    {
      _id: taskId,
      projectId,
      // the duplicate guard: a mutation id THIS USER already applied to the task matches nothing, so a replay writes nothing.
      // Scoped to (id, actor): another member's identical id is an independent mutation and is never suppressed by it.
      appliedMutations: { $not: { $elemMatch: { id: marker.id, by: new mongoose.Types.ObjectId(marker.by) } } },
      ...(require ?? {}),
      ...(and && and.length > 0 ? { $and: and } : {}),
    },
    {
      ...(set && Object.keys(set).length > 0 ? { $set: set } : {}),
      ...(unset && Object.keys(unset).length > 0 ? { $unset: unset } : {}),
      // the marker rides the same write as the change, so they apply together or not at all
      $push: { appliedMutations: { $each: [marker], $slice: -PROJECT_TASK_MARKER_WINDOW } },
      // R2: every committed change moves the version token
      $inc: { rev: 1 },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean();
