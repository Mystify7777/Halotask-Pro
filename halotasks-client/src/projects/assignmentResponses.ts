import { classifyWriteError, type RefusalPin, type WriteFailure } from './projectResponses';
import { TASK_BUSY, TASK_WRITE_PINS } from './taskWriteResponses';

/**
 * The exact refusals an assignment write can answer (canonical copy: halotasks-server/tests/contracts/projectTasks.json, responses
 * assigneeNotAMember, assigneeLimitReached, assigneeNotFound). Only these exact shapes count as proof the change was refused; anything
 * else is an unknown outcome. 403 FORBIDDEN, 409 PROJECT_ARCHIVED and "Project not found" are read by the shared classifier.
 */
export const ASSIGNEE_NOT_A_MEMBER = { code: 'ASSIGNEE_NOT_A_MEMBER', message: 'Only an active member of this project can be assigned' } as const;
export const ASSIGNEE_LIMIT_REACHED = { code: 'ASSIGNEE_LIMIT_REACHED', message: 'A task can have at most 20 assignees. Unassign someone to add more.' } as const;
export const ASSIGNEE_NOT_FOUND = { message: 'Assignee not found' } as const;

const pick = (reason: RefusalPin['reason']) => TASK_WRITE_PINS.find((pin) => pin.reason === reason) as RefusalPin;

export const ASSIGNMENT_PINS: readonly RefusalPin[] = [
  { status: 400, body: ASSIGNEE_NOT_A_MEMBER, reason: 'assignee-not-member' },
  { status: 409, body: ASSIGNEE_LIMIT_REACHED, reason: 'assignee-limit' },
  { status: 404, body: ASSIGNEE_NOT_FOUND, reason: 'assignee-not-found' },
  pick('task-not-found'),
  { status: 503, body: TASK_BUSY, reason: 'busy' },
  pick('rate-limited'),
];

export const classifyAssignmentError = (error: unknown, url: string): WriteFailure => classifyWriteError(error, url, [], ASSIGNMENT_PINS);
