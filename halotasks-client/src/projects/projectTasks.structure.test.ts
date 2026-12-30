import { describe, expect, it } from 'vitest';

// Source guards for the P5c read side: what these files must never do. Cheap, and they fail loudly if a later patch lets a read file
// write, reach for the personal task store, or turn a floating time into an instant.
// Every source file of this folder, as text (Vite's ?raw glob: no Node typings in the client).
const raw = import.meta.glob('./*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const read = (name: string) => raw[`./${name}`].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const readSide = ['projectTaskReads.ts', 'useProjectTasks.ts', 'useClosedTasks.ts'];
// The page reads AND (P5d) writes, through the hooks and operations below only; see projectTaskWrites.structure.test.ts.
const notPersonal = [...readSide, 'ProjectTasksPage.tsx', 'TaskActions.tsx', 'projectTaskOps.ts', 'TaskForm.tsx', 'taskDraft.ts', 'taskWriteResponses.ts', 'mutationId.ts'];

describe('the task read side', () => {
  it.each(readSide)('%s sends no write and uses no write service', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/apiClient\.(post|put|patch|delete)\b/);
    expect(source).not.toMatch(/useProjectWrite|projectService\.(update|archive|unarchive|create|leave|removeMember|transferOwnership|invite|revokeInvitation)\b/);
  });

  it.each(notPersonal)('%s never touches the personal task store or its cache key', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/offlineDb\.(get|set)\(\s*['"]tasks['"]/);
    expect(source).not.toMatch(/from ['"]\.\.\/(store\/taskStore|hooks\/useTasks|services\/taskService)/);
    expect(source).not.toMatch(/['"]tasks['"]\s*\)/);
  });

  it('the page never builds an instant from a due day and time, or converts one to a zone', () => {
    const source = read('ProjectTasksPage.tsx');
    expect(source).not.toMatch(/new Date\(|Date\.parse|Date\.UTC|toLocale(Date|Time)?String|Intl\.DateTimeFormat|getTimezoneOffset/);
    expect(source).toMatch(/dueDate\.slice\(0, 10\)/);
  });

  it('the parsers never parse the version, and the poll only compares it', () => {
    const reads = read('projectTaskReads.ts');
    expect(reads).not.toMatch(/version\.split|parseInt\(\s*\w*version|Number\(\s*\w*version|version\s*[<>]/);
    const poll = read('useProjectTasks.ts');
    expect(poll).not.toMatch(/version\.split|parseInt|Number\(|version\s*[<>]/);
  });

  it('the closed list is never saved', () => {
    const source = read('useClosedTasks.ts');
    expect(source).not.toMatch(/writeProjectCache|projectKeys|offlineDb|localStorage|sessionStorage/);
  });

  it('the only key the task read side writes is the open list key', () => {
    expect(read('useProjectTasks.ts').match(/projectKeys\.\w+/g)?.every((use: string) => use === 'projectKeys.tasks')).toBe(true);
    expect(read('ProjectTasksPage.tsx').match(/projectKeys\.\w+/g)?.every((use: string) => use === 'projectKeys.members' || use === 'projectKeys.detail')).toBe(true);
  });
});
