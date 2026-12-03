import { apiClient } from '../services/api';
import type { Project, ProjectMemberRow } from './types';

// Reads only (P4a). Every call is "as the current session"; callers compare `sessionGeneration` before they use the answer.
export const projectService = {
  /** 200 = projects are enabled on this server; 404 = they are not (the route is not mounted). */
  list: async (): Promise<Project[]> => {
    const response = await apiClient.get<{ projects: Project[] }>('/api/projects', { params: { includeArchived: true } });
    return response.data.projects;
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
