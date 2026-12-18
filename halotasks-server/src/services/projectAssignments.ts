import mongoose from 'mongoose';
import { MAX_ACTIVE_ASSIGNEES, PROJECT_TASK_MAX_BASE_ATTEMPTS } from '../config/projectLimits';
import { PROJECT_FORBIDDEN } from '../middleware/projectAccess.middleware';
import type { AssignmentStatus } from '../utils/projectAssignmentValidators';
import { mayAssign, mayChangeAssignmentStatus } from '../utils/projectTaskRules';
import { activeAssigneeIds, activeMemberIds, findAssignment } from './projectAssignmentReads';
import { OBJECT_ID, TASK_BUSY, taskEvent, TASK_NOT_FOUND, guarded, isTaskId, readTask, reply, viewOf, type Row, type ServiceResult, type TaskContext } from './projectTasks';
import { insertAssignment, writeAssignment } from './projectTaskWrites';
import type { ActivityInput } from '../utils/projectActivityEvents';
import { scheduleAssignmentNotification } from './projectNotifications';

// Assignments of a project task (P5b, D5, Q8). Target-state operations: PUT states "this user is assigned", DELETE "this user is
// not assigned", PATCH "this assignment has this status". Repeating one changes nothing, so none needs a mutation id, and a
// request that is already true answers 200 and writes nothing (no `rev` bump). Each request writes ONE assignment row and never
// the task document (C2). Like services/projectTasks.ts this does not authorize the caller as a member (the middleware did);
// it applies the per-assignment rules. Every answer is the task with its assignees as they are after the request.
//
// There is no transaction (Q9): the task and the member list are read per request and the write lands at most one request late
// (a task deleted, or a member removed, in between). The read-time exclusion of non-members is the authority.

export const ASSIGNEE_NOT_A_MEMBER = 'ASSIGNEE_NOT_A_MEMBER';
export const ASSIGNEE_LIMIT_REACHED = 'ASSIGNEE_LIMIT_REACHED';
export const ASSIGNEE_NOT_FOUND = { message: 'Assignee not found' };
const NOT_A_MEMBER_MESSAGE = 'Only an active member of this project can be assigned';
const LIMIT_MESSAGE = `A task can have at most ${MAX_ACTIVE_ASSIGNEES} assignees. Unassign someone to add more.`;
const BUSY_MESSAGE = 'The assignment kept changing while it was being updated; nothing was changed.';

/**
 * The answer to a request that succeeded: the task read NOW, with its assignees, not the document read before the write. Another
 * request may have edited, closed or deleted the task in between, and "the task as it is after the request" must not carry
 * outdated fields. A task deleted meanwhile is 404 like every other request on a deleted task (the assignment write itself stays
 * as it is: the one-request window of Q9, which the read-time rules cover).
 */
const answer = async (ctx: TaskContext, taskId: string): Promise<ServiceResult> => {
  const fresh = await readTask(ctx, taskId);
  if (!fresh || fresh.deletedAt != null) return reply(404, TASK_NOT_FOUND);
  return reply(200, { task: await viewOf(ctx, fresh) });
};

/** The activity event of a change to one assignment (P6): who did it, to whom, on which task (title snapshot). */
const assignmentEvent = (ctx: TaskContext, type: ActivityInput['type'], taskId: string, target: string, title: unknown, data: Record<string, unknown> = {}): ActivityInput => ({
  ...taskEvent(ctx, type, taskId, title, data),
  targetUserId: target,
});

const idOf = (value: unknown): string | null => (typeof value === 'string' && OBJECT_ID.test(value) ? value.toLowerCase() : null);

/** PUT: this user is assigned. Adds the assignee, or revives a removed row (status todo). Already assigned: 200, nothing written. */
export const assignUser = (ctx: TaskContext, taskId: unknown, userId: unknown): Promise<ServiceResult> =>
  guarded(async () => {
    if (!mayAssign(ctx)) return reply(403, PROJECT_FORBIDDEN);
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    const target = idOf(userId);

    for (let attempt = 0; attempt < PROJECT_TASK_MAX_BASE_ATTEMPTS; attempt += 1) {
      const task = await readTask(ctx, taskId);
      if (!task || task.deletedAt != null) return reply(404, TASK_NOT_FOUND);
      // D5.4: only an ACTIVE member can be assigned (a user who left, was removed or never joined is refused)
      if (!target || !(await activeMemberIds(ctx.projectId)).has(target)) return reply(400, { code: ASSIGNEE_NOT_A_MEMBER, message: NOT_A_MEMBER_MESSAGE });

      const existing = await findAssignment(ctx.projectId, taskId, target);
      if (existing && existing.removedAt == null) return answer(ctx, taskId);
      if ((await activeAssigneeIds(ctx.projectId, taskId)).length >= MAX_ACTIVE_ASSIGNEES) return reply(409, { code: ASSIGNEE_LIMIT_REACHED, message: LIMIT_MESSAGE });

      if (!existing) {
        try {
          await insertAssignment({ _id: new mongoose.Types.ObjectId(), projectId: ctx.projectId, taskId, userId: target, assignedBy: ctx.userId }, assignmentEvent(ctx, 'task.assigned', taskId, target, task.title));
          // After the commit and the inline drain; detached, never awaited, never throws (P8b).
          scheduleAssignmentNotification({ projectId: ctx.projectId, taskId, targetUserId: target });
          return answer(ctx, taskId);
        } catch (error) {
          // another request added the same assignee first: read again, it is assigned now
          if ((error as { code?: unknown } | null)?.code === 11000) continue;
          throw error;
        }
      }
      const revived = await writeAssignment({
        projectId: ctx.projectId,
        taskId,
        userId: target,
        require: { removedAt: { $ne: null } },
        set: { status: 'todo', assignedBy: ctx.userId },
        unset: { removedAt: 1, doneAt: 1 },
        activity: assignmentEvent(ctx, 'task.assigned', taskId, target, task.title),
      });
      if (revived) {
        scheduleAssignmentNotification({ projectId: ctx.projectId, taskId, targetUserId: target });
        return answer(ctx, taskId);
      }
      // a miss: another request revived it first, so it is assigned now (the read at the top says so)
    }
    return reply(503, { message: BUSY_MESSAGE, code: TASK_BUSY });
  });

/** DELETE: this user is not assigned. Soft (`removedAt`). Not assigned already (or never): 200, nothing written. */
export const unassignUser = (ctx: TaskContext, taskId: unknown, userId: unknown): Promise<ServiceResult> =>
  guarded(async () => {
    if (!mayAssign(ctx)) return reply(403, PROJECT_FORBIDDEN);
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    const target = idOf(userId);
    if (!target) return reply(404, ASSIGNEE_NOT_FOUND);

    for (let attempt = 0; attempt < PROJECT_TASK_MAX_BASE_ATTEMPTS; attempt += 1) {
      const task = await readTask(ctx, taskId);
      if (!task || task.deletedAt != null) return reply(404, TASK_NOT_FOUND);
      const existing = await findAssignment(ctx.projectId, taskId, target);
      if (!existing || existing.removedAt != null) return answer(ctx, taskId);

      const removed = await writeAssignment({ projectId: ctx.projectId, taskId, userId: target, require: { removedAt: null }, set: { removedAt: new Date() }, activity: assignmentEvent(ctx, 'task.unassigned', taskId, target, task.title) });
      if (removed) return answer(ctx, taskId);
      // a miss: another request removed it first; the read at the top answers 200
    }
    return reply(503, { message: BUSY_MESSAGE, code: TASK_BUSY });
  });

/**
 * PATCH: this assignment has this status (todo, doing, done). The assignee for their own row, or an Owner for any row (D5.3).
 * Allowed on a closed task. `doneAt` is set when the status becomes done and cleared otherwise. The same status again: 200, nothing written.
 */
export const setAssignmentStatus = (ctx: TaskContext, taskId: unknown, userId: unknown, status: AssignmentStatus): Promise<ServiceResult> =>
  guarded(async () => {
    const target = idOf(userId);
    // Decided by role and identity alone, so it is answered before anything is read (like restore)
    if (!mayChangeAssignmentStatus(ctx, target ?? String(userId))) return reply(403, PROJECT_FORBIDDEN);
    if (!isTaskId(taskId)) return reply(404, TASK_NOT_FOUND);
    if (!target) return reply(404, ASSIGNEE_NOT_FOUND);

    for (let attempt = 0; attempt < PROJECT_TASK_MAX_BASE_ATTEMPTS; attempt += 1) {
      const task = await readTask(ctx, taskId);
      if (!task || task.deletedAt != null) return reply(404, TASK_NOT_FOUND);
      const existing = await findAssignment(ctx.projectId, taskId, target);
      // not assigned, unassigned, or no longer an active member: there is no such assignment (D5.5)
      if (!existing || existing.removedAt != null || !(await activeMemberIds(ctx.projectId)).has(target)) return reply(404, ASSIGNEE_NOT_FOUND);
      if (existing.status === status) return answer(ctx, taskId);

      const written = await writeAssignment({
        projectId: ctx.projectId,
        taskId,
        userId: target,
        // the stored status must still differ: a concurrent identical request that got there first makes this one a no-op
        // (a miss, then the re-read answers 200 without writing, so `rev` moves once)
        require: { removedAt: null, status: { $ne: status } },
        set: status === 'done' ? { status, doneAt: new Date() } : { status },
        ...(status === 'done' ? {} : { unset: { doneAt: 1 as const } }),
        activity: assignmentEvent(ctx, 'assignment.status', taskId, target, task.title, { status }),
      });
      if (written) return answer(ctx, taskId);
      // a miss: unassigned meanwhile, or already at this status; the read at the top decides
    }
    return reply(503, { message: BUSY_MESSAGE, code: TASK_BUSY });
  });
