import Project from '../models/Project.model';
import ProjectMember from '../models/ProjectMember.model';
import User from '../models/User.model';
import { MAX_OWNED_ACTIVE_PROJECTS } from '../config/projectLimits';
import { drainQuietly } from './projectActivityOutbox';
import { insertProject, writeProjectDocument } from './projectTaskWrites';
import type { MemberStatus, ProjectRole, ProjectStatus } from '../utils/projectPermissions';
import type { ProjectInput } from '../utils/projectValidators';

// The project domain service (Issue #70). It does NOT authorize: callers run the membership middleware and can() first
// (D15: scope -> authorization -> domain service). `userId` is always the authenticated one, never from the request body.

export type ProjectRecord = {
  _id: unknown;
  name: string;
  description?: string | null;
  status: ProjectStatus;
  archivedAt?: Date | null;
  createdBy: unknown;
  createdAt?: Date;
  updatedAt?: Date;
};

const ACTIVE_MEMBER: MemberStatus = 'active';

/** The response shape. `role` is the CALLER's role in this project. */
export const toProjectView = (project: ProjectRecord, role: ProjectRole) => ({
  id: String(project._id),
  name: project.name,
  description: project.description ?? null,
  status: project.status,
  archivedAt: project.archivedAt ?? null,
  createdBy: String(project.createdBy),
  createdAt: project.createdAt,
  updatedAt: project.updatedAt,
  role,
});

/**
 * The caller's ACTIVE membership and the project, both read now; null when either is missing. Membership is looked up
 * first, so a stranger and a nonexistent project do the same work and are indistinguishable.
 */
export async function findProjectAccess(userId: string, projectId: string) {
  const membership = await ProjectMember.findOne({ projectId, userId, status: ACTIVE_MEMBER }).select('role').lean();
  if (!membership) return null;
  const project = (await Project.findById(projectId).lean()) as ProjectRecord | null;
  if (!project) return null;
  return { role: membership.role as ProjectRole, project };
}

async function countOwnedActiveProjects(userId: string): Promise<number> {
  const owned = await ProjectMember.find({ userId, role: 'owner', status: ACTIVE_MEMBER }).select('projectId').lean();
  if (owned.length === 0) return 0;
  return Project.countDocuments({ _id: { $in: owned.map((row) => row.projectId) }, status: 'active' });
}

/**
 * Creates a project and its owner membership; null when the caller is at the ownership limit (see config/projectLimits.ts
 * for what that check does not cover).
 *
 * Two writes, no transaction, in this order on purpose: if the process dies or the second write fails, what is left is a
 * project with no member, which no route can reach or list. The other order could not leave a visible ownerless project
 * either, but would leave a membership pointing at nothing. The orphan is not deleted (D12: nothing is purged).
 */
export async function createProject(userId: string, input: ProjectInput & { name: string }) {
  if ((await countOwnedActiveProjects(userId)) >= MAX_OWNED_ACTIVE_PROJECTS) return null;

  // The creation event is part of the project document itself (P6b): the project and its event exist together or not at all.
  const project = (await insertProject(
    {
      name: input.name,
      ...(input.description ? { description: input.description } : {}),
      createdBy: userId,
    },
    { type: 'project.created', actorId: userId, data: { name: input.name } },
  )) as unknown as ProjectRecord;
  await ProjectMember.create({ projectId: String(project._id), userId, role: 'owner', status: ACTIVE_MEMBER });
  await drainQuietly({ kind: 'project', filter: { _id: project._id } });

  return toProjectView(project, 'owner');
}

/** Projects the caller is an active member of, newest first. Archived ones only when asked (D12). */
export async function listProjects(userId: string, includeArchived: boolean) {
  const memberships = await ProjectMember.find({ userId, status: ACTIVE_MEMBER }).select('projectId role').lean();
  if (memberships.length === 0) return [];

  const roles = new Map(memberships.map((row) => [String(row.projectId), row.role as ProjectRole]));
  const projects = (await Project.find({
    _id: { $in: memberships.map((row) => row.projectId) },
    ...(includeArchived ? {} : { status: 'active' }),
  })
    .sort({ createdAt: -1, _id: -1 })
    .lean()) as unknown as ProjectRecord[];

  return projects.map((project) => toProjectView(project, roles.get(String(project._id)) as ProjectRole));
}

/**
 * Updates name/description only while the project is still active: the status is part of the write's filter, so an
 * archive that lands after the permission check cannot be written over. null = it is no longer active.
 */
export async function updateProject(projectId: string, actorId: string, input: ProjectInput): Promise<ProjectRecord | null> {
  const set: Record<string, string> = {};
  if (input.name !== undefined) set.name = input.name;
  if (typeof input.description === 'string') set.description = input.description;

  const update = {
    ...(Object.keys(set).length > 0 ? { $set: set } : {}),
    ...(input.description === null ? { $unset: { description: '' } } : {}),
  };

  // Field NAMES only, never values (D10). Nothing to record when the input names no field.
  const fields = [...Object.keys(set), ...(input.description === null ? ['description'] : [])];
  const activity = fields.length > 0 ? { type: 'project.updated' as const, actorId, data: { fields } } : null;
  return (await writeProjectDocument({ _id: projectId, status: 'active' }, update, activity)) as ProjectRecord | null;
}

/**
 * Moves a project to `target`. Idempotent: the write only matches a project in the OTHER state, so repeating it changes
 * nothing (the first `archivedAt` is kept) and the stored project is returned. null = no such project.
 */
export async function setProjectStatus(projectId: string, actorId: string, target: ProjectStatus): Promise<ProjectRecord | null> {
  const from: ProjectStatus = target === 'archived' ? 'active' : 'archived';
  const update =
    target === 'archived'
      ? { $set: { status: target, archivedAt: new Date() } }
      : { $set: { status: target }, $unset: { archivedAt: '' } };

  const changed = await writeProjectDocument({ _id: projectId, status: from }, update, {
    type: target === 'archived' ? 'project.archived' : 'project.unarchived',
    actorId,
  });

  return (changed ?? (await Project.findById(projectId).lean())) as ProjectRecord | null;
}

/** Active members, oldest first. Names only: no e-mail address or other account field is read. */
export async function listMembers(projectId: string) {
  const members = await ProjectMember.find({ projectId, status: ACTIVE_MEMBER })
    .select('userId role joinedAt')
    .sort({ joinedAt: 1, _id: 1 })
    .lean();
  const users = await User.find({ _id: { $in: members.map((row) => row.userId) } })
    .select('name')
    .lean();
  const names = new Map(users.map((user) => [String(user._id), user.name]));

  return members.map((row) => ({
    userId: String(row.userId),
    name: names.get(String(row.userId)) ?? '',
    role: row.role as ProjectRole,
    joinedAt: row.joinedAt,
  }));
}
