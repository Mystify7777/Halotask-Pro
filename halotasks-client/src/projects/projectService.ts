import { apiClient, type BoundSession, type SessionRequestConfig } from '../services/api';
import type { Project, ProjectMemberRow } from './types';

// Reads (P4a) and, since P4c, writes. A read is "as the current session"; callers compare `sessionGeneration` before they use the
// answer. A write is BOUND to the session that asked: if the account changed before the request is built, nothing is sent.
export type CreateProjectInput = { name: string; description?: string };
export const projectService = {
  /** 200 = projects are enabled on this server; 404 = they are not (the route is not mounted). */
  list: async (session?: BoundSession | null): Promise<Project[]> => {
    const config: SessionRequestConfig = { params: { includeArchived: true }, ...(session ? { session } : {}) };
    const response = await apiClient.get<{ projects: Project[] }>('/api/projects', config);
    return response.data.projects;
  },
  /** 201 `{project}`. NOT idempotent: sending it twice makes two projects. Never retried by the caller; see createProjectOutcome. */
  create: async (input: CreateProjectInput, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    // A write is always bound. Without a session nothing is sent (an unbound request would simply use whoever is signed in now).
    if (!session) throw new Error('A project write needs the session that asked for it.');
    const config: SessionRequestConfig = { session };
    const response = await apiClient.post<unknown>('/api/projects', input, config);
    return { status: response.status, data: response.data }; // read by createProjectOutcome, which does not trust the shape
  },
  get: async (projectId: string): Promise<Project> => {
    const response = await apiClient.get<{ project: Project }>(`/api/projects/${encodeURIComponent(projectId)}`);
    return response.data.project;
  },
  members: async (projectId: string): Promise<ProjectMemberRow[]> => {
    const response = await apiClient.get<{ members: ProjectMemberRow[] }>(`/api/projects/${encodeURIComponent(projectId)}/members`);
    return response.data.members;
  },
};
