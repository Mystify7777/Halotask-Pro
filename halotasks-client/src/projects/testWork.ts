import type { WorkItem } from './myWorkReads';

/** Fixtures for My Work (P7b): items exactly as the server answers them (meWork.json). */
export const workId = (n: number): string => n.toString(16).padStart(24, '0');
export const PROJECT_X = 'c'.repeat(24);
export const makeWork = (n: number, extra: Partial<WorkItem> = {}): WorkItem => ({
  taskId: workId(n),
  projectId: PROJECT_X,
  projectName: 'Apollo',
  title: `Task ${n}`,
  priority: 'medium',
  dueDate: null,
  dueTime: null,
  myStatus: 'todo',
  ...extra,
});
export const day = (ymd: string): string => `${ymd}T00:00:00.000Z`;
export const workAnswer = (work: WorkItem[], truncated = false) => ({ status: 200, data: { work, truncated } });
