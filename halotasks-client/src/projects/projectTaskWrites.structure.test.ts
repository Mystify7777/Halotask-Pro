import { describe, expect, it } from 'vitest';

// Source guards for the P5d write side: what these files must never do. They fail loudly if a later patch queues a project write
// offline, sends one around the shared write hook, invents its own mutation ids, turns a floating due time into an instant, or
// reaches for what P5d leaves out (assignments are P5e; there is no restore UI in P5).
const raw = import.meta.glob('./*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const read = (name: string) => raw[`./${name}`].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const writeSide = ['ProjectTasksPage.tsx', 'TaskActions.tsx', 'projectTaskOps.ts', 'TaskForm.tsx', 'taskDraft.ts', 'taskWriteResponses.ts', 'mutationId.ts', 'projectAssignmentOps.ts', 'assignmentResponses.ts'];

describe('the task write side', () => {
  it.each(writeSide)('%s has no offline queue, no storage and no direct HTTP client', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/offlineDb|localStorage|sessionStorage|indexedDB|syncQueue|enqueue/i);
    expect(source).not.toMatch(/apiClient|axios\.(get|post|put|patch|delete)|\bfetch\(/);
  });

  it('the page sends writes only through the shared write hook and the operations', () => {
    const page = read('ProjectTasksPage.tsx');
    expect(page).toMatch(/useProjectWrite\(/);
    expect(page).not.toMatch(/projectService\.task(Create|Update|Close|Reopen|Delete)\b/);
    const ops = read('projectTaskOps.ts');
    for (const method of ['taskCreate', 'taskUpdate', 'taskClose', 'taskReopen', 'taskDelete']) expect(ops).toMatch(new RegExp(`projectService\\.${method}\\b`));
    expect(ops).toMatch(/idempotent: true/);
    expect(ops).not.toMatch(/idempotent: false/);
  });

  it('assignment writes are target-state operations: sent only through the service, idempotent, with no mutation id', () => {
    const ops = read('projectAssignmentOps.ts');
    for (const method of ['assignmentPut', 'assignmentDelete', 'assignmentStatus']) expect(ops).toMatch(new RegExp(`projectService\\.${method}\\b`));
    expect(ops).toMatch(/idempotent: true/);
    expect(ops).not.toMatch(/mutationId|newMutationId|useIntentId/);
    expect(read('ProjectTasksPage.tsx')).not.toMatch(/projectService\.assignment/);
  });

  it('mutation ids come only from newMutationId, held per change by useIntentId', () => {
    for (const name of ['ProjectTasksPage.tsx', 'projectTaskOps.ts', 'taskDraft.ts', 'TaskForm.tsx']) {
      const source = read(name);
      expect(source).not.toMatch(/crypto\.|randomUUID|Math\.random|Date\.now\(/);
    }
    expect(read('ProjectTasksPage.tsx')).toMatch(/useIntentId\(/);
    expect(read('mutationId.ts')).toMatch(/getRandomValues/);
  });

  it('a due day and time are never turned into an instant or a zone', () => {
    for (const name of ['taskDraft.ts', 'TaskForm.tsx', 'projectTaskOps.ts', 'ProjectTasksPage.tsx']) {
      expect(read(name)).not.toMatch(/new Date\(|Date\.parse|Date\.UTC|toISOString|toLocale(Date|Time)?String|Intl\.DateTimeFormat|getTimezoneOffset/);
    }
  });

  it.each(writeSide)('%s leaves out restore (no restore UI in P5, Q7)', (name) => {
    expect(read(name)).not.toMatch(/\/restore|taskRestore|restoreTask/i);
  });

  it('no write file reaches for the personal task store', () => {
    for (const name of writeSide) {
      expect(read(name)).not.toMatch(/from ['"]\.\.\/(store\/taskStore|hooks\/useTasks|services\/taskService)/);
    }
  });
});
