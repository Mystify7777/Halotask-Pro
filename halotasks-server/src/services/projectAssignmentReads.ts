import mongoose from 'mongoose';
import ProjectMember from '../models/ProjectMember.model';
import TaskAssignment from '../models/TaskAssignment.model';

// Reads of assignments (P5b). The only reader of the TaskAssignment model besides the write module. Read-time rule (D5.5): an
// assignee is returned only while the row is not removed AND the user is an ACTIVE member of the project now; nothing is
// written when a member leaves or is removed, so the membership read here is the authority.

type Row = Record<string, any>;

/** An assignee as a task view carries it. */
export type AssigneeView = { userId: string; status: string; doneAt: Date | null; assignedBy: string };

export const toAssigneeView = (row: Row): AssigneeView => ({
  userId: String(row.userId),
  status: row.status ?? 'todo',
  doneAt: row.doneAt ?? null,
  assignedBy: String(row.assignedBy),
});

/** The user ids of the project's ACTIVE members, read now. */
export const activeMemberIds = async (projectId: string): Promise<Set<string>> => {
  const members = (await ProjectMember.find({ projectId, status: 'active' }).select('userId').lean()) as unknown as Row[];
  return new Set(members.map((member) => String(member.userId)));
};

/**
 * The assignees of these tasks (not removed, active members only), oldest assignment first. A task without assignees has no
 * entry. Makes no query at all for an empty list.
 */
export const loadAssignees = async (projectId: string, taskIds: string[]): Promise<Map<string, AssigneeView[]>> => {
  const byTask = new Map<string, AssigneeView[]>();
  if (taskIds.length === 0) return byTask;
  const members = await activeMemberIds(projectId);
  const rows = (await TaskAssignment.find({ projectId, taskId: { $in: taskIds }, removedAt: null })
    .sort({ createdAt: 1, _id: 1 })
    .lean()) as unknown as Row[];
  for (const row of rows) {
    if (!members.has(String(row.userId))) continue;
    const key = String(row.taskId);
    byTask.set(key, [...(byTask.get(key) ?? []), toAssigneeView(row)]);
  }
  return byTask;
};

/** The ids currently assigned to one task (not removed, active members): what the close rule reads. */
export const activeAssigneeIds = async (projectId: string, taskId: string): Promise<string[]> =>
  ((await loadAssignees(projectId, [taskId])).get(taskId) ?? []).map((assignee) => assignee.userId);

/** The row for one (task, user), removed or not. */
export const findAssignment = (projectId: string, taskId: string, userId: string): Promise<Row | null> =>
  TaskAssignment.findOne({ projectId, taskId, userId }).lean() as unknown as Promise<Row | null>;

/** Count and sum of `rev` over ALL assignment rows of the project, removed ones included (the version token, R2). */
export const aggregateAssignments = async (projectId: string): Promise<{ count: number; revSum: number }> => {
  const [group] = (await TaskAssignment.aggregate([
    { $match: { projectId: new mongoose.Types.ObjectId(projectId) } },
    { $group: { _id: null, count: { $sum: 1 }, revSum: { $sum: '$rev' } } },
  ])) as Array<{ count: number; revSum: number }>;
  return { count: group?.count ?? 0, revSum: group?.revSum ?? 0 };
};

/**
 * The viewer's own open assignments in the given projects (My Work, P7a): not removed and not done, in (projectId, _id) order,
 * at most `limit` rows. The caller passes only projects the viewer is an ACTIVE member of now (D5.5) and not archived. Makes no
 * query for an empty list.
 *
 * One bounded query PER open status, merged here. The `userWork` index is (userId, status, removedAt, projectId, _id): every
 * field before projectId is an equality, so each query walks only open rows, in (projectId, _id) order, and stops at `limit`.
 * A `status: { $in }` filter would put two equalities ahead of the sort key and force a merge or a filter, so a user with many
 * `done` rows could make the scan examine far more than `limit` rows. The merge of two ordered lists cut at `limit` is exactly
 * the first `limit` open rows in (projectId, _id) order.
 */
export const MY_OPEN_STATUSES = ['todo', 'doing'] as const;

export const myOpenAssignmentsQuery = (userId: string, projectIds: string[], status: (typeof MY_OPEN_STATUSES)[number], limit: number) =>
  TaskAssignment.find({ userId, status, removedAt: null, projectId: { $in: projectIds } })
    .sort({ projectId: 1, _id: 1 })
    .limit(limit);

export const loadMyOpenAssignments = async (userId: string, projectIds: string[], limit: number): Promise<Row[]> => {
  if (projectIds.length === 0) return [];
  const lists = await Promise.all(MY_OPEN_STATUSES.map((status) => myOpenAssignmentsQuery(userId, projectIds, status, limit).lean() as unknown as Promise<Row[]>));
  // ObjectId hex strings of equal length: plain code-unit order is the byte order MongoDB sorts by
  const before = (a: Row, b: Row): number => {
    const [pa, pb, ia, ib] = [String(a.projectId), String(b.projectId), String(a._id), String(b._id)];
    return pa !== pb ? (pa < pb ? -1 : 1) : ia < ib ? -1 : ia > ib ? 1 : 0;
  };
  return lists.flat().sort(before).slice(0, limit);
};
