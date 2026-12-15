import { loadMyOpenAssignments } from './projectAssignmentReads';
import { listProjects } from './projects';
import { loadOpenTasksByIds } from './projectTasks';
import { compareWork, MY_WORK_ASSIGNMENT_READ_CAP, MY_WORK_RESULT_CAP, type WorkItem, type WorkKey } from '../utils/myWork';

// My Work (P7a, D8): a projection computed at read time, never stored. A pure read: no write, no outbox, no activity, and nothing
// of the personal task list (D2). The viewer's ACTIVE, non-archived projects are read first; only those are searched for the
// viewer's open assignments, so an assignment in a project the viewer left, was removed from or that is archived never matches.
// A task counts only while open and not deleted. Each read is point-in-time (a membership that ends between two of them shows
// on the next read).
//
// Bounds (Q5): at most MY_WORK_ASSIGNMENT_READ_CAP assignment rows are read, in (projectId, _id) order, and at most
// MY_WORK_RESULT_CAP items are returned in the response order. `truncated` is true when either bound dropped something: then the
// list is a subset (the first rows by project and id, not the most urgent overall) and no total is ever given.

const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : null);

export async function listMyWork(userId: string): Promise<{ status: number; body: { work: WorkItem[]; truncated: boolean } }> {
  const projects = await listProjects(userId, false);
  const names = new Map(projects.map((project) => [project.id, project.name]));
  const rows = await loadMyOpenAssignments(userId, [...names.keys()], MY_WORK_ASSIGNMENT_READ_CAP + 1);
  let truncated = rows.length > MY_WORK_ASSIGNMENT_READ_CAP;
  const candidates = rows.slice(0, MY_WORK_ASSIGNMENT_READ_CAP);

  const tasks = await loadOpenTasksByIds(candidates.map((row) => String(row.taskId)));
  const byId = new Map(tasks.map((task) => [String(task._id), task]));
  const keyed: WorkKey[] = [];
  for (const row of candidates) {
    const task = byId.get(String(row.taskId));
    const projectId = String(row.projectId);
    // the task must be the one of that assignment's project, and the project one of the viewer's
    if (!task || String(task.projectId) !== projectId || !names.has(projectId)) continue;
    keyed.push({
      item: {
        taskId: String(task._id),
        projectId,
        projectName: names.get(projectId) as string,
        title: task.title,
        priority: task.priority ?? 'medium',
        dueDate: iso(task.dueDate),
        dueTime: task.dueTime ?? null,
        myStatus: row.status === 'doing' ? 'doing' : 'todo',
      },
      createdAt: task.createdAt instanceof Date ? task.createdAt.getTime() : 0,
      id: String(task._id),
    });
  }
  keyed.sort(compareWork);
  if (keyed.length > MY_WORK_RESULT_CAP) truncated = true;
  return { status: 200, body: { work: keyed.slice(0, MY_WORK_RESULT_CAP).map((entry) => entry.item), truncated } };
}
