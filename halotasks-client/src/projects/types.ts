// What GET /api/projects, /api/projects/:id and /api/projects/:id/members answer (halotasks-server services/projects.ts).

export type ProjectRole = 'owner' | 'member';

export type Project = {
  id: string;
  name: string;
  description: string | null;
  status: 'active' | 'archived';
  archivedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** The caller's role, as of that answer. Never proof of access later: the server decides on every request. */
  role: ProjectRole;
};

export type ProjectMemberRow = {
  userId: string;
  name: string;
  role: ProjectRole;
  joinedAt: string;
};

/** A pending invitation as the owner's list answers it (halotasks-server tests/contracts/projectInvitations.json). The address is a third party's: memory only, never stored. */
export type Invitation = {
  id: string;
  email: string;
  status: 'pending';
  expired: boolean;
  invitedBy: string;
  sentAt: string;
  expiresAt: string;
};

/** What the server said about the e-mail when it sent an invitation. Only the answer to the request itself says it; nothing remembers it. */
export type Delivery = 'sent' | 'failed' | 'unknown';
