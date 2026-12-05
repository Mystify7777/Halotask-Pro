// Kept apart from the service so that it is plain data (tests replace the service, never the URLs the server echoes).

/** The URL of the list exactly as the server echoes it in its route-missing answer (the query string is part of it). */
export const LIST_URL = '/api/projects?includeArchived=true';
export const projectUrl = (projectId: string, tail = ''): string => `/api/projects/${encodeURIComponent(projectId)}${tail}`;
