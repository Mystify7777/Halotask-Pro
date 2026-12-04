import { apiClient, type BoundSession, type SessionRequestConfig } from '../services/api';
import type { Project } from '../projects/types';

export type AcceptAnswer = { project: Project; alreadyMember: boolean };

export const invitationService = {
  /**
   * The token goes in the BODY (never a URL). Bound to the session that clicked Join: if the account changed before the
   * request is built, it is not sent at all (SessionChangedError).
   */
  accept: async (token: string, session: BoundSession | null): Promise<AcceptAnswer> => {
    const config: SessionRequestConfig = { session: session ?? undefined };
    const response = await apiClient.post<AcceptAnswer>('/api/invitations/accept', { token }, config);
    return response.data;
  },
};
