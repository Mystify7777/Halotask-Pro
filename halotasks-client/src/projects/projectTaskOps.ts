import type { BoundSession } from '../services/api';
import { answerOf, isExactly, isProjectNotFound, type WriteFailure } from './projectResponses';
import { asOpenTaskList, TASK_NOT_FOUND } from './projectTaskReads';
import { projectService, type TaskCreateBody, type TaskUpdateBody } from './projectService';
import { tasksCreateUrl, taskUrl } from './projectUrls';
import { asConflict, asTaskAnswer, classifyTaskWriteError, type ConflictAnswer } from './taskWriteResponses';
import type { ProjectTask } from './types';
import type { Verdict, WriteOp, WriteResult } from './useProjectWrite';
import { asTaskView } from './projectTaskReads';

/**
 * The task writes as operations for useProjectWrite (P5d). Every one carries a mutation id the caller chose and is IDEMPOTENT by the
 * server's design: sending the same id and the same change again returns the first answer and changes nothing more. So a re-read
 * that does not show the effect lets the person try again, with the same id, never automatically.
 *
 * A 200/201 is believed only as exactly `{task}` for THIS project in the state the request asked for (a close must come back closed,
 * an edit must show the values it sent); anything else is unresolved and settled by a re-read of the task, judged on the whole
 * response. A create cannot be settled that way (a task has no mutation id to look for and the person may own identical tasks), so
 * its re-read only proves the project can be read and never claims the task is there: the manual retry is what settles it.
 */
type Gone = { gone: true };
type Refused = Exclude<WriteFailure, { kind: 'unresolved' }>;
export type TaskHandlers<V> = { onDone: (value: V) => void; onRefused: (failure: Refused) => void; onConflict?: (conflict: ConflictAnswer) => void };

const dayOf = (task: ProjectTask): string | null => (task.dueDate === null ? null : task.dueDate.slice(0, 10));
const sameTags = (a: string[], b: string[]) => a.length === b.length && a.every((tag, i) => tag === b[i]);

/** Whether a task shows every field the request set (a field the request does not mention is not compared). */
export function showsFields(task: ProjectTask, body: Omit<TaskUpdateBody, 'mutationId' | 'base'>): boolean {
  return (
    (body.title === undefined || task.title === body.title) &&
    (body.description === undefined || task.description === body.description) &&
    (body.priority === undefined || task.priority === body.priority) &&
    (body.tags === undefined || sameTags(task.tags, body.tags)) &&
    (body.dueDate === undefined || dayOf(task) === body.dueDate) &&
    (body.dueTime === undefined || task.dueTime === body.dueTime)
  );
}

/** What a created task must show: every field the form sent, and the defaults for every field it left out. */
const createdAsAsked = (task: ProjectTask, body: TaskCreateBody): boolean =>
  task.status === 'open' &&
  task.assignees.length === 0 &&
  showsFields(task, { title: body.title, description: body.description ?? '', priority: body.priority ?? 'medium', tags: body.tags ?? [], dueDate: body.dueDate ?? null, dueTime: body.dueTime ?? null });

/** The task, judged on the whole response: 200 and exactly `{task}` (deleted or not); an exact "Task not found" is `taskGone`; anything else throws (no evidence). */
export async function readTask(projectId: string, taskId: string, session: BoundSession): Promise<Gone | { gone: false; taskGone: true } | { gone: false; taskGone: false; task: ProjectTask }> {
  try {
    const answer = await projectService.taskAnswer(projectId, taskId, session);
    const task =
      answer.status === 200 && answer.data && typeof answer.data === 'object' && Object.keys(answer.data).join() === 'task'
        ? asTaskView((answer.data as { task: unknown }).task, projectId, { status: 'any', deleted: false }) ??
          asTaskView((answer.data as { task: unknown }).task, projectId, { status: 'any', deleted: true })
        : null;
    if (!task || task.id !== taskId) throw new Error('unreadable');
    return { gone: false, taskGone: false, task };
  } catch (error) {
    if (isProjectNotFound(error)) return { gone: true };
    const answer = answerOf(error);
    if (answer && answer.status === 404 && isExactly(answer.data, TASK_NOT_FOUND)) return { gone: false, taskGone: true };
    throw error;
  }
}

const taskFailure = (error: unknown, url: string): WriteFailure => classifyTaskWriteError(error, url);

const withHandlers = <V,>(op: Omit<WriteOp<V>, 'onDone' | 'onRefused'>, handlers: TaskHandlers<V>, conflict?: () => ConflictAnswer | null): WriteOp<V> => ({
  ...op,
  onDone: handlers.onDone,
  onRefused: (failure) => {
    const found = conflict?.();
    if (failure.kind === 'refused' && failure.reason === 'conflict' && found) handlers.onConflict?.(found);
    handlers.onRefused(failure);
  },
});

export const createOp = (projectId: string, body: TaskCreateBody, handlers: TaskHandlers<ProjectTask>): WriteOp<ProjectTask> =>
  withHandlers<ProjectTask>(
    {
      idempotent: true,
      send: (session) => projectService.taskCreate(projectId, body, session),
      interpret: (answer): WriteResult<ProjectTask> => {
        if ('data' in answer) {
          const task = asTaskAnswer(answer, projectId, [201, 200], { status: 'open', deleted: false });
          return task && createdAsAsked(task, body) ? { kind: 'done', value: task } : { kind: 'unresolved' };
        }
        return taskFailure(answer.error, tasksCreateUrl(projectId));
      },
      verify: async (session): Promise<Verdict<ProjectTask>> => {
        try {
          const answer = await projectService.tasksOpenBound(projectId, session);
          if (!asOpenTaskList(answer, projectId)) throw new Error('unreadable');
        } catch (error) {
          if (isProjectNotFound(error)) return { kind: 'gone' };
          throw error;
        }
        return { kind: 'not-applied' }; // see above: only the manual retry with the same id can settle a create
      },
    },
    handlers,
  );

export const updateOp = (projectId: string, taskId: string, body: TaskUpdateBody, handlers: TaskHandlers<ProjectTask>): WriteOp<ProjectTask> => {
  let conflict: ConflictAnswer | null = null;
  return withHandlers<ProjectTask>(
    {
      idempotent: true,
      send: (session) => projectService.taskUpdate(projectId, taskId, body, session),
      interpret: (answer): WriteResult<ProjectTask> => {
        if ('data' in answer) {
          const task = asTaskAnswer(answer, projectId, [200], { status: 'any', deleted: false });
          return task && task.id === taskId && showsFields(task, body) ? { kind: 'done', value: task } : { kind: 'unresolved' };
        }
        const found = answerOf(answer.error);
        const lost = found ? asConflict(found, projectId) : null;
        if (lost && lost.task.id === taskId) {
          conflict = lost;
          return { kind: 'refused', reason: 'conflict', message: '' };
        }
        return taskFailure(answer.error, taskUrl(projectId, taskId));
      },
      verify: async (session): Promise<Verdict<ProjectTask>> => {
        const read = await readTask(projectId, taskId, session);
        if (read.gone) return { kind: 'gone' };
        if (read.taskGone || read.task.deletedAt !== null) return { kind: 'not-applied' };
        return showsFields(read.task, body) ? { kind: 'applied', value: read.task } : { kind: 'not-applied' };
      },
    },
    handlers,
    () => conflict,
  );
};

export const statusOp = (projectId: string, taskId: string, target: 'open' | 'closed', mutationId: string, handlers: TaskHandlers<ProjectTask>): WriteOp<ProjectTask> =>
  withHandlers<ProjectTask>(
    {
      idempotent: true,
      send: (session) => (target === 'closed' ? projectService.taskClose(projectId, taskId, mutationId, session) : projectService.taskReopen(projectId, taskId, mutationId, session)),
      interpret: (answer): WriteResult<ProjectTask> => {
        if ('data' in answer) {
          const task = asTaskAnswer(answer, projectId, [200], { status: target, deleted: false });
          return task && task.id === taskId ? { kind: 'done', value: task } : { kind: 'unresolved' };
        }
        return taskFailure(answer.error, taskUrl(projectId, taskId, target === 'closed' ? '/close' : '/reopen'));
      },
      verify: async (session): Promise<Verdict<ProjectTask>> => {
        const read = await readTask(projectId, taskId, session);
        if (read.gone) return { kind: 'gone' };
        if (read.taskGone || read.task.deletedAt !== null) return { kind: 'not-applied' };
        return read.task.status === target ? { kind: 'applied', value: read.task } : { kind: 'not-applied' };
      },
    },
    handlers,
  );

export const deleteOp = (projectId: string, taskId: string, mutationId: string, handlers: TaskHandlers<{ taskId: string }>): WriteOp<{ taskId: string }> =>
  withHandlers<{ taskId: string }>(
    {
      idempotent: true,
      send: (session) => projectService.taskDelete(projectId, taskId, mutationId, session),
      interpret: (answer): WriteResult<{ taskId: string }> => {
        if ('data' in answer) {
          const task = asTaskAnswer(answer, projectId, [200], { status: 'any', deleted: true });
          return task && task.id === taskId ? { kind: 'done', value: { taskId } } : { kind: 'unresolved' };
        }
        return taskFailure(answer.error, taskUrl(projectId, taskId, '/delete'));
      },
      verify: async (session): Promise<Verdict<{ taskId: string }>> => {
        const read = await readTask(projectId, taskId, session);
        if (read.gone) return { kind: 'gone' };
        // Gone from view (a member's 404) or shown as deleted (an Owner's view): the wanted state, whoever got it there.
        return read.taskGone || read.task.deletedAt !== null ? { kind: 'applied', value: { taskId } } : { kind: 'not-applied' };
      },
    },
    handlers,
  );
