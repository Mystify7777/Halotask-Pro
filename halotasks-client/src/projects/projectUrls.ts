// Kept apart from the service so that it is plain data (tests replace the service, never the URLs the server echoes).

/** The URL of the list exactly as the server echoes it in its route-missing answer (the query string is part of it). */
export const LIST_URL = '/api/projects?includeArchived=true';
export const projectUrl = (projectId: string, tail = ''): string => `/api/projects/${encodeURIComponent(projectId)}${tail}`;

/** The task list URLs exactly as the server echoes them in its route-missing answer (the query string is part of it). */
export const OPEN_TASKS_TAIL = '/tasks?status=open';
export const tasksOpenUrl = (projectId: string): string => projectUrl(projectId, OPEN_TASKS_TAIL);
export const tasksKnownUrl = (projectId: string, known: string): string => projectUrl(projectId, `${OPEN_TASKS_TAIL}&known=${encodeURIComponent(known)}`);
export const tasksClosedUrl = (projectId: string, page: number): string => projectUrl(projectId, `/tasks?status=closed&page=${page}&limit=${CLOSED_PAGE_SIZE}`);
export const CLOSED_PAGE_SIZE = 200;
export const taskUrl = (projectId: string, taskId: string, tail = ''): string => projectUrl(projectId, `/tasks/${encodeURIComponent(taskId)}${tail}`);
export const assigneeUrl = (projectId: string, taskId: string, userId: string): string => taskUrl(projectId, taskId, `/assignees/${encodeURIComponent(userId)}`);
export const tasksCreateUrl = (projectId: string): string => projectUrl(projectId, '/tasks');

/** The activity feed URL exactly as the server echoes it in its route-missing answer (the query string is part of it). */
export const ACTIVITY_PAGE_SIZE = 30;
export const ACTIVITY_RECENT_SIZE = 5;
export const activityUrl = (projectId: string, limit: number, before?: string): string =>
  projectUrl(projectId, `/activity?limit=${limit}${before !== undefined ? `&before=${encodeURIComponent(before)}` : ''}`);

/** The My Work URL exactly as the server echoes it in its route-missing answer (no query string: the route takes none). */
export const ME_WORK_URL = '/api/me/work';

/** The project notification preference URL (P8c). No query string: the route takes none. */
export const ME_NOTIFICATIONS_URL = '/api/me/notifications';
