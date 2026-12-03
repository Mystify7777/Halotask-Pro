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
