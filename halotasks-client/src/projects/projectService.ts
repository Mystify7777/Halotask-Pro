import { apiClient, type BoundSession, type SessionRequestConfig } from '../services/api';
import { LIST_URL, ME_WORK_URL, activityUrl, assigneeUrl, projectUrl, taskUrl, tasksClosedUrl, tasksCreateUrl, tasksKnownUrl, tasksOpenUrl } from './projectUrls';
import type { Project, ProjectMemberRow } from './types';

// Reads (P4a) and, since P4c, writes. A read is "as the current session"; callers compare `sessionGeneration` before they use the
// answer. A write is BOUND to the session that asked: if the account changed before the request is built, nothing is sent.
/** What a task create sends: `mutationId` and `title`, plus only the fields that were set. */
export type TaskCreateBody = { mutationId: string; title: string; description?: string; priority?: 'low' | 'medium' | 'high'; tags?: string[]; dueDate?: string; dueTime?: string };
/** What a task edit sends: `mutationId`, the changed fields (null clears a due date or time) and `base`, the values the person began editing from. */
export type TaskUpdateBody = { mutationId: string; base?: Record<string, unknown> } & Partial<Omit<TaskCreateBody, 'mutationId' | 'dueDate' | 'dueTime'>> & { dueDate?: string | null; dueTime?: string | null };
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
  /** One page of the activity feed. A pure read; read by projectActivityReads, which does not trust the shape. */
  activity: async (projectId: string, limit: number, before?: string): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(activityUrl(projectId, limit, before));
    return { status: response.status, data: response.data };
  },
  /** The viewer's open work across their projects (P7b). A pure read; read by myWorkReads, which does not trust the shape. */
  myWork: async (): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(ME_WORK_URL);
    return { status: response.status, data: response.data };
  },
  tasksClosed: async (projectId: string, page: number): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(tasksClosedUrl(projectId, page));
    return { status: response.status, data: response.data };
  },
  /**
   * Project task WRITES (P5d). Every one is bound to the session that asked (nothing is sent if the account changed first), carries a
   * mutation id the caller chose (resent UNCHANGED when the same change is tried again) and answers with the whole response,
   * read by projectTaskOps, which does not trust the shape. Nothing here is retried.
   */
  taskCreate: async (projectId: string, body: TaskCreateBody, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(tasksCreateUrl(projectId), body, bound(session));
    return { status: response.status, data: response.data };
  },
  taskUpdate: async (projectId: string, taskId: string, body: TaskUpdateBody, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.patch<unknown>(taskUrl(projectId, taskId), body, bound(session));
    return { status: response.status, data: response.data };
  },
  taskClose: async (projectId: string, taskId: string, mutationId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(taskUrl(projectId, taskId, '/close'), { mutationId }, bound(session));
    return { status: response.status, data: response.data };
  },
  taskReopen: async (projectId: string, taskId: string, mutationId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(taskUrl(projectId, taskId, '/reopen'), { mutationId }, bound(session));
    return { status: response.status, data: response.data };
  },
  taskDelete: async (projectId: string, taskId: string, mutationId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.post<unknown>(taskUrl(projectId, taskId, '/delete'), { mutationId }, bound(session));
    return { status: response.status, data: response.data };
  },
  /**
   * Assignments (P5e): target-state operations, no mutation id and no body for PUT and DELETE (halotasks-server contract: assign,
   * unassign, assignmentStatus). Every answer is the task as it is after the request.
   */
  assignmentPut: async (projectId: string, taskId: string, userId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.put<unknown>(assigneeUrl(projectId, taskId, userId), undefined, bound(session));
    return { status: response.status, data: response.data };
  },
  assignmentDelete: async (projectId: string, taskId: string, userId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.delete<unknown>(assigneeUrl(projectId, taskId, userId), bound(session));
    return { status: response.status, data: response.data };
  },
  assignmentStatus: async (projectId: string, taskId: string, userId: string, status: 'todo' | 'doing' | 'done', session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.patch<unknown>(assigneeUrl(projectId, taskId, userId), { status }, bound(session));
    return { status: response.status, data: response.data };
  },
  /** One task, the whole response, for the re-read that settles an ambiguous write. */
  taskAnswer: async (projectId: string, taskId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(taskUrl(projectId, taskId), bound(session));
    return { status: response.status, data: response.data };
  },
  /** The open list, the whole response, bound to the session that wrote (the display read `tasksOpen` is unbound). */
  tasksOpenBound: async (projectId: string, session: BoundSession): Promise<{ status: number; data: unknown }> => {
    const response = await apiClient.get<unknown>(tasksOpenUrl(projectId), bound(session));
    return { status: response.status, data: response.data };
  },
  members: async (projectId: string): Promise<ProjectMemberRow[]> => {
    const response = await apiClient.get<{ members: ProjectMemberRow[] }>(projectUrl(projectId, '/members'));
    return response.data.members;
  },
};
