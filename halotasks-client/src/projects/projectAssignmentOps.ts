import { assigneeUrl } from './projectUrls';
import { projectService } from './projectService';
import { readTask, type TaskHandlers } from './projectTaskOps';
import { classifyAssignmentError } from './assignmentResponses';
import { asTaskAnswer } from './taskWriteResponses';
import type { AssignmentStatus, ProjectTask } from './types';
import type { Verdict, WriteOp, WriteResult } from './useProjectWrite';

/**
 * The assignment writes as operations for useProjectWrite (P5e). They are TARGET-STATE operations ("this person is assigned", "is not
 * assigned", "has status X"): no mutation id, and doing one twice changes nothing more, so a re-read that does not show the state lets
 * the person try again. (Two DIFFERENT assignment writes can still reorder if the first one's outcome is unknown, which is why the page
 * keeps an unconfirmed attempt locked, as for every other task write.)
 *
 * A 200 is believed only as exactly `{task}` for THIS project, not deleted, that shows the wanted state for that person. Anything
 * else is unresolved and settled by a whole-response re-read of the task.
 */
export type AssignmentWanted = { kind: 'assigned' } | { kind: 'unassigned' } | { kind: 'status'; status: AssignmentStatus };

/** Whether the task shows the wanted state for this person. */
export function showsAssignment(task: ProjectTask, userId: string, wanted: AssignmentWanted): boolean {
  const row = task.assignees.find((assignee) => assignee.userId === userId);
  if (wanted.kind === 'unassigned') return row === undefined;
  if (wanted.kind === 'assigned') return row !== undefined;
  return row !== undefined && row.status === wanted.status;
}

function assignmentOp(
  projectId: string,
  taskId: string,
  userId: string,
  wanted: AssignmentWanted,
  send: WriteOp<ProjectTask>['send'],
  handlers: TaskHandlers<ProjectTask>,
): WriteOp<ProjectTask> {
  return {
    idempotent: true,
    send,
    interpret: (answer): WriteResult<ProjectTask> => {
      if ('data' in answer) {
        const task = asTaskAnswer(answer, projectId, [200], { status: 'any', deleted: false });
        return task && task.id === taskId && showsAssignment(task, userId, wanted) ? { kind: 'done', value: task } : { kind: 'unresolved' };
      }
      return classifyAssignmentError(answer.error, assigneeUrl(projectId, taskId, userId));
    },
    verify: async (session): Promise<Verdict<ProjectTask>> => {
      const read = await readTask(projectId, taskId, session);
      if (read.gone) return { kind: 'gone' };
      if (read.taskGone || read.task.deletedAt !== null) return { kind: 'not-applied' };
      return showsAssignment(read.task, userId, wanted) ? { kind: 'applied', value: read.task } : { kind: 'not-applied' };
    },
    onDone: handlers.onDone,
    onRefused: handlers.onRefused,
  };
}

export const assignOp = (projectId: string, taskId: string, userId: string, handlers: TaskHandlers<ProjectTask>): WriteOp<ProjectTask> =>
  assignmentOp(projectId, taskId, userId, { kind: 'assigned' }, (session) => projectService.assignmentPut(projectId, taskId, userId, session), handlers);

export const unassignOp = (projectId: string, taskId: string, userId: string, handlers: TaskHandlers<ProjectTask>): WriteOp<ProjectTask> =>
  assignmentOp(projectId, taskId, userId, { kind: 'unassigned' }, (session) => projectService.assignmentDelete(projectId, taskId, userId, session), handlers);

export const assignmentStatusOp = (projectId: string, taskId: string, userId: string, status: AssignmentStatus, handlers: TaskHandlers<ProjectTask>): WriteOp<ProjectTask> =>
  assignmentOp(projectId, taskId, userId, { kind: 'status', status }, (session) => projectService.assignmentStatus(projectId, taskId, userId, status, session), handlers);
