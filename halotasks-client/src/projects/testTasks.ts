import { PID } from './testSupport';
import type { ProjectTask, TaskAssignee } from './types';

/** Test fixtures for project tasks, in the exact pinned shape (halotasks-server/tests/contracts/projectTasks.json). */
export const UID_A = 'a1'.repeat(12);
export const UID_B = 'b2'.repeat(12);
export const taskId = (n: number): string => n.toString(16).padStart(24, '0');
export const makeTask = (over: Partial<ProjectTask> = {}): ProjectTask => ({
  id: taskId(1),
  projectId: PID,
  title: 'Write the plan',
  description: '',
  priority: 'medium',
  tags: [],
  dueDate: null,
  dueTime: null,
  status: 'open',
  createdBy: UID_A,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
  closedAt: null,
  closedBy: null,
  deletedAt: null,
  deletedBy: null,
  assignees: [],
  ...over,
});
export const makeClosed = (over: Partial<ProjectTask> = {}): ProjectTask =>
  makeTask({ status: 'closed', closedAt: '2026-11-03T00:00:00.000Z', closedBy: UID_A, ...over });
export const makeAssignee = (over: Partial<TaskAssignee> = {}): TaskAssignee => ({ userId: UID_A, status: 'todo', doneAt: null, assignedBy: UID_A, ...over });
export const openAnswer = (tasks: ProjectTask[], version = '2.1.1.0.0.0') => ({ status: 200, data: { tasks, version } });
export const closedAnswer = (tasks: ProjectTask[], page = 1, total = tasks.length, hasMore = false, limit = 200) => ({ status: 200, data: { tasks, page, limit, total, hasMore } });
