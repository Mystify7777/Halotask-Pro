import ProjectActivity from '../models/ProjectActivity.model';
import { encodeCursor, type ActivityQuery } from '../utils/projectActivityFeed';

// GET /api/projects/:projectId/activity (P6d, D10). A PURE READ: it never drains an outbox, never writes and never touches
// `updatedAt`. An event appears once its outbox has been drained (normally in the request that made it, at worst at the next
// sweep, P6c): that lag is the documented price of the outbox. Authentication, membership and `activity.read` have already run
// (routes/project.routes.ts), so a non-member or removed member never reaches this; an archived project is readable.

type Row = {
  eventId: string;
  type: string;
  at: Date;
  actorId: unknown;
  actorName?: string;
  targetUserId?: unknown;
  targetName?: string;
  taskId?: unknown;
  data?: unknown;
};

const present = (row: Row) => ({
  id: row.eventId,
  type: row.type,
  at: row.at.toISOString(),
  actor: { id: String(row.actorId), name: row.actorName ?? '' },
  ...(row.targetUserId ? { target: { id: String(row.targetUserId), name: row.targetName ?? '' } } : {}),
  ...(row.taskId ? { taskId: String(row.taskId) } : {}),
  data: row.data ?? {},
});

export async function listActivity(projectId: string, query: ActivityQuery): Promise<{ status: number; body: Record<string, unknown> }> {
  const { limit, before } = query;
  const filter: Record<string, unknown> = { projectId };
  // Strictly older than the cursor in the feed order (at desc, eventId desc).
  if (before) filter.$or = [{ at: { $lt: before.at } }, { at: before.at, eventId: { $lt: before.eventId } }];
  const rows = (await ProjectActivity.find(filter).sort({ at: -1, eventId: -1 }).limit(limit + 1).lean()) as unknown as Row[];
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { status: 200, body: { activity: page.map(present), nextCursor: rows.length > limit && last ? encodeCursor(last.at, last.eventId) : null } };
}
