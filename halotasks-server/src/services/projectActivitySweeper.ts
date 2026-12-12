import { ACTIVITY_MAX_PER_PROJECT } from '../config/projectLimits';
import { activityStore, drainHost } from './projectActivityOutbox';
import { pendingHostIds, type OutboxHost } from './projectTaskWrites';

// The activity sweeper (P6c, D10 G3). An event whose projection failed after its commit waits in the outbox of its document; the
// inline drain and the next change to that document retry it, but a document nobody changes again would wait forever. The sweeper is
// the guarantee: it finds every host document that still holds events and drains it, then enforces the per-project cap (D13).
//   - triggered by POST /api/internal/activity/sweep (an external scheduler: the production host may be asleep, so there is no
//     in-process timer) and once at startup;
//   - a drain is idempotent (unique eventId), so overlapping, repeated or concurrent sweeps are harmless;
//   - every host is tried at most once per run, so a document that cannot be drained cannot hold the run; the run is bounded by a
//     time budget and a host cap, and reports what it left. The budget is SOFT: the deadline is checked between operations, so a
//     single database call or one host's drain that is already running is not interrupted and may end after it;
//   - it only drains and trims: it never changes `rev`, `updatedAt` or anything a client can see.
// Age-based retention is not here: it is a TTL index on ProjectActivity.at (models/ProjectActivity.model.ts).

const KINDS: Array<OutboxHost['kind']> = ['project', 'task', 'assignment'];
const BATCH = 100;
const MAX_HOSTS_PER_KIND = 2000;
const TRIM_PROJECTS_PER_RUN = 25;
export const SWEEP_DEFAULT_BUDGET_MS = 25_000;

export type SweepSummary = {
  /** Host documents that were drained or attempted. */
  hosts: number;
  /** Events moved from an outbox into the feed. */
  drained: number;
  /** Hosts whose drain failed (they keep their events for the next run). */
  failed: number;
  /** Feed entries deleted by the per-project cap. */
  trimmed: number;
  /** false = the time, host or per-run trim limit ended the run with work left; the next run continues. */
  complete: boolean;
};

export async function sweepActivity(options: { budgetMs?: number; now?: () => number } = {}): Promise<SweepSummary> {
  const now = options.now ?? Date.now;
  const deadline = now() + (options.budgetMs ?? SWEEP_DEFAULT_BUDGET_MS);
  const summary: SweepSummary = { hosts: 0, drained: 0, failed: 0, trimmed: 0, complete: true };

  for (const kind of KINDS) {
    const attempted = new Set<string>();
    while (attempted.size < MAX_HOSTS_PER_KIND) {
      if (now() >= deadline) {
        summary.complete = false;
        break;
      }
      // Ids already tried (and still pending, because their drain failed) come back first: ask for enough to get past them.
      const fresh = (await pendingHostIds(kind, attempted.size + BATCH)).filter((id) => !attempted.has(id)).slice(0, BATCH);
      if (fresh.length === 0) break;
      for (const id of fresh) {
        if (now() >= deadline) {
          summary.complete = false;
          break;
        }
        attempted.add(id);
        summary.hosts += 1;
        try {
          summary.drained += await drainHost({ kind, filter: { _id: id } });
        } catch (error) {
          summary.failed += 1;
          console.error(`[ProjectActivity] Sweep could not drain a ${kind}:`, error instanceof Error ? error.message : error);
        }
      }
      if (!summary.complete) break;
    }
    if (attempted.size >= MAX_HOSTS_PER_KIND) summary.complete = false;
  }

  // The per-project cap (D13): after the drains, so the newest entries are in.
  if (now() < deadline) {
    try {
      // One more than a run trims: a 26th over-cap project means work is left, so the answer must not say "complete".
      const over = await activityStore.overLimit(ACTIVITY_MAX_PER_PROJECT, TRIM_PROJECTS_PER_RUN + 1);
      if (over.length > TRIM_PROJECTS_PER_RUN) summary.complete = false;
      for (const projectId of over.slice(0, TRIM_PROJECTS_PER_RUN)) {
        if (now() >= deadline) {
          summary.complete = false;
          break;
        }
        summary.trimmed += await activityStore.trim(projectId, ACTIVITY_MAX_PER_PROJECT);
      }
    } catch (error) {
      summary.failed += 1;
      console.error('[ProjectActivity] Sweep could not trim:', error instanceof Error ? error.message : error);
    }
  } else {
    summary.complete = false;
  }

  return summary;
}

/** The startup sweep: after the database is connected. Never throws (a failure only means the scheduled sweep does it). */
export async function runStartupSweep(): Promise<void> {
  try {
    const summary = await sweepActivity();
    console.log(`[ProjectActivity] Startup sweep: ${summary.drained} drained, ${summary.trimmed} trimmed, ${summary.failed} failed${summary.complete ? '' : ' (incomplete)'}`);
  } catch (error) {
    console.error('[ProjectActivity] Startup sweep failed:', error instanceof Error ? error.message : error);
  }
}
