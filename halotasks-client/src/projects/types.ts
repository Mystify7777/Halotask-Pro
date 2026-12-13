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

// Project tasks, read side (P5c). halotasks-server/tests/contracts/projectTasks.json is the canonical copy.
export type TaskPriority = 'low' | 'medium' | 'high';
export type AssignmentStatus = 'todo' | 'doing' | 'done';
export type TaskAssignee = { userId: string; status: AssignmentStatus; doneAt: string | null; assignedBy: string };
export type ProjectTask = {
  id: string;
  projectId: string;
  title: string;
  description: string;
  priority: TaskPriority;
  tags: string[];
  /** `YYYY-MM-DDT00:00:00.000Z`: a calendar day, never an instant. Show its first ten characters. */
  dueDate: string | null;
  /** `HH:mm` that belongs to no time zone. Shown as entered, never converted. */
  dueTime: string | null;
  status: 'open' | 'closed';
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  closedBy: string | null;
  /** Only a delete's own answer (and an Owner's view of a deleted task) carries these; the lists never do. */
  deletedAt: string | null;
  deletedBy: string | null;
  assignees: TaskAssignee[];
};
/** The open list as the server answers it. `version` is opaque: compared for equality, never parsed. */
export type OpenTaskList = { tasks: ProjectTask[]; version: string };
export type ClosedTaskPage = { tasks: ProjectTask[]; page: number; limit: number; total: number; hasMore: boolean };

// Project activity, read side (P6e). halotasks-server/tests/contracts/projectActivity.json is the canonical copy.
export type ActivityType =
  | 'task.created' | 'task.edited' | 'task.closed' | 'task.reopened' | 'task.deleted' | 'task.restored'
  | 'task.assigned' | 'task.unassigned' | 'assignment.status'
  | 'project.created' | 'project.updated' | 'project.archived' | 'project.unarchived'
  | 'invite.sent' | 'invite.revoked'
  | 'member.joined' | 'member.left' | 'member.removed' | 'owner.transferred';
/** Who. `name` is what the person was called when the entry was recorded; '' means the account no longer existed (shown as a former member). */
export type ActivityPerson = { id: string; name: string };
export type ActivityEntry = {
  id: string;
  type: ActivityType;
  /** ISO instant, UTC. */
  at: string;
  actor: ActivityPerson;
  target?: ActivityPerson;
  taskId?: string;
  data: { title?: string; name?: string; fields?: string[]; status?: AssignmentStatus };
};
/** One page of the feed, newest first. `nextCursor` is opaque: held only to ask for the next page, never parsed or saved. */
export type ActivityPage = { entries: ActivityEntry[]; nextCursor: string | null };
