import { apiClient, type BoundSession, type SessionRequestConfig } from '../services/api';
import { LIST_URL, projectUrl, tasksClosedUrl, tasksKnownUrl, tasksOpenUrl } from './projectUrls';
import type { Project, ProjectMemberRow } from './types';

// Reads (P4a) and, since P4c, writes. A read is "as the current session"; callers compare `sessionGeneration` before they use the
// answer. A write is BOUND to the session that asked: if the account changed before the request is built, nothing is sent.
export type CreateProjectInput = { name: string; description?: string };
/** What a settings change sends: only what changed; a null description clears it (the server also clears on a blank one). */
export type UpdateProjectInput = { name?: string; description?: string | null };

const bound = (session: BoundSession | null | undefined): SessionRequestConfig => {
  // A write is always bound. Without a session nothing is sent (an unbound request would simply use whoever is signed in now).
  if (!session) throw new Error('A project write needs the session that asked for it.');
  return { session };
};
export const projectService = {
  /** 200 = projects are enabled on this server; 404 = they are not (the route is not mounted). */
  list: async (session?: BoundSession | null): Promise<Project[]> => {
    const config: SessionRequestConfig = { params: { includeArchived: true }, ...(session ? { session } : {}) };
    const response = await apiClient.get<{ projects: Project[] }>('/api/projects', config);
    return response.data.projects;
  },
  /** 201 `{project}`. NOT idempotent: sending it twice makes two projects. Never retried by the caller; see createProjectOutcome. */
  create: async (input: CreateProjectInput, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>('/api/projects', input, bound(session));
    return { status: response.status, data: response.data }; // read by createProjectOutcome, which does not trust the shape
  },
  get: async (projectId: string, session?: BoundSession | null): Promise<Project> => {
    const config: SessionRequestConfig = session ? { session } : {};
    const response = await apiClient.get<{ project: Project }>(projectUrl(projectId), config);
    return response.data.project;
  },
  /**
   * The project as the server answered it: the WHOLE response, envelope included, for a re-read that must prove the answer
   * is exactly `{project}` (a write's reconciliation). `get` unwraps and is for display only.
   */
  getAnswer: async (projectId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(projectUrl(projectId), bound(session));
    return { status: response.status, data: response.data };
  },
  /** Settings. All three answer 200 `{project}`; rename is the only one with a body. Read by projectWriteOutcome, which does not trust the shape. */
  update: async (projectId: string, input: UpdateProjectInput, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.patch<unknown>(projectUrl(projectId), input, bound(session));
    return { status: response.status, data: response.data };
  },
  archive: async (projectId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(projectUrl(projectId, '/archive'), undefined, bound(session));
    return { status: response.status, data: response.data };
  },
  unarchive: async (projectId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(projectUrl(projectId, '/unarchive'), undefined, bound(session));
    return { status: response.status, data: response.data };
  },
  /**
   * Membership (P4c Patch B). Leave and remove answer 204 with no body; transfer sends `{userId}`. Read by projectMemberOps, which does not
   * trust the shape. `membersAnswer` is the member list as the server answered it, envelope included, for a re-read that must prove
   * something (the unwrapping `members` below is for display only).
   */
  leave: async (projectId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(projectUrl(projectId, '/leave'), undefined, bound(session));
    return { status: response.status, data: response.data };
  },
  removeMember: async (projectId: string, userId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.delete<unknown>(projectUrl(projectId, `/members/${encodeURIComponent(userId)}`), bound(session));
    return { status: response.status, data: response.data };
  },
  transferOwnership: async (projectId: string, userId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(projectUrl(projectId, '/transfer-ownership'), { userId }, bound(session));
    return { status: response.status, data: response.data };
  },
  membersAnswer: async (projectId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(projectUrl(projectId, '/members'), bound(session));
    return { status: response.status, data: response.data };
  },
  /**
   * Invitations (P4c Patch C). The address in a send is a third party's: it travels in the body only (never a URL) and is never kept.
   * Resending is the same request. All three answers are read by projectInvitationOps / projectEvidence, which do not trust the shape.
   */
  invite: async (projectId: string, email: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(projectUrl(projectId, '/invitations'), { email }, bound(session));
    return { status: response.status, data: response.data };
  },
  invitationsAnswer: async (projectId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(projectUrl(projectId, '/invitations'), bound(session));
    return { status: response.status, data: response.data };
  },
  revokeInvitation: async (projectId: string, inviteId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.delete<unknown>(projectUrl(projectId, `/invitations/${encodeURIComponent(inviteId)}`), bound(session));
    return { status: response.status, data: response.data };
  },
  /**
   * Project tasks, read side (P5c). All three answer with the WHOLE response, envelope included, read by projectTaskReads, which does not
   * trust the shape. The query string is part of the URL (it is what the server echoes in a route-missing answer). No body, nothing written.
   */
  tasksOpen: async (projectId: string): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(tasksOpenUrl(projectId));
    return { status: response.status, data: response.data };
  },
  tasksKnown: async (projectId: string, known: string): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(tasksKnownUrl(projectId, known));
    return { status: response.status, data: response.data };
  },
  tasksClosed: async (projectId: string, page: number): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(tasksClosedUrl(projectId, page));
    return { status: response.status, data: response.data };
  },
  members: async (projectId: string): Promise<ProjectMemberRow[]> => {
    const response = await apiClient.get<{ members: ProjectMemberRow[] }>(projectUrl(projectId, '/members'));
    return response.data.members;
  },
};
