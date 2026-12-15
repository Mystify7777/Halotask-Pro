import { describe, expect, it } from 'vitest';

// Source guards for the P7b My Work read side: what these files must never do.
const raw = import.meta.glob('./*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (name: string) => strip(raw[`./${name}`]);
const everything = import.meta.glob('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const app = import.meta.glob('../App.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const files = ['myWorkReads.ts', 'myWorkBuckets.ts', 'useMyWork.ts', 'MyWorkPage.tsx'];

describe('the My Work read side', () => {
  it.each(files)('%s exists', (name) => {
    expect(raw[`./${name}`]).toBeTruthy();
  });

  it.each(files)('%s sends no write and uses no write service', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/apiClient\.(post|put|patch|delete)\b/);
    expect(source).not.toMatch(/useProjectWrite|projectService\.(update|archive|unarchive|create|leave|removeMember|transferOwnership|invite|revokeInvitation|assign|setAssignmentStatus)\w*\b/);
  });

  it.each(files)('%s never touches the personal task store, the reminders or Growth (D2)', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/offlineDb\.(get|set)\(\s*['"]tasks['"]/);
    expect(source).not.toMatch(/from ['"]\.\.\/(store\/taskStore|hooks\/useTasks|hooks\/useDashboardTasks|services\/taskService|reminders|growth|tree)/i);
    expect(source).not.toMatch(/['"]tasks['"]\s*\)/);
    expect(source).not.toMatch(/notification|reminder|streak|xp\b|tree/i);
  });

  it.each(files)('%s never saves anything (My Work is online only and never kept)', (name) => {
    expect(read(name)).not.toMatch(/writeProjectCache|saveProjectAnswer|projectKeys|offlineDb|localStorage|sessionStorage|indexedDB/);
  });

  it.each(files)('%s never builds an instant from a due day or time, and never uses the due-state helpers (R1)', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/getExactDeadline|getDueState|zonedWallClockToInstant|isPastDeadline|compareDeadlines|formatDueLabel|startInputToIso|isoToStartInput|getStartInstant|timeOfDayInZone|wallClockAt|dateKeyOffsetInZone/);
    // a due date or time is never parsed into a Date, a number or a time zone
    expect(source).not.toMatch(/new Date\(\s*[\w.]*(dueDate|dueTime|day)\b|Date\.parse\(\s*[\w.]*dueDate|dateKeyInZone\(\s*[\w.]*dueDate|toLocale\w*\([^)]*\)\s*.*dueTime/);
    expect(source).not.toMatch(/dueTime\.split|Number\(\s*[\w.]*dueTime|parseInt\(\s*[\w.]*dueTime/);
  });

  it('no due day is turned into a date by hand: no Date.UTC, no getUTC*/getTime arithmetic on a day or a time', () => {
    for (const name of files) expect(read(name)).not.toMatch(/Date\.UTC\(|\.getUTC\w+\(|\.getTime\(|\.setUTC\w+\(/);
  });

  it('the buckets use dueDayKey against dateKeyInZone of now, and nothing else decides a bucket', () => {
    const source = read('myWorkBuckets.ts');
    expect(source).toMatch(/dueDayKey\(item\.dueDate\)/);
    expect(source).toMatch(/dateKeyInZone\(now, zone\)/);
    expect(source.match(/dateKeyInZone\(/g)).toHaveLength(1);
    expect(source).toMatch(/day < today/);
    expect(source).toMatch(/day === today/);
  });

  it('the hook reads My Work only through projectService.myWork, and polls every 45 s', () => {
    const source = read('useMyWork.ts');
    expect(source.match(/projectService\.\w+/g)?.every((use) => use === 'projectService.myWork')).toBe(true);
    expect(source).toMatch(/MY_WORK_POLL_MS = 45_000/);
    expect(source).not.toMatch(/known/);
  });

  it('the page renders no raw HTML, no e-mail address and offers nothing to click but links and a retry', () => {
    const source = read('MyWorkPage.tsx');
    expect(source).not.toMatch(/dangerouslySetInnerHTML|innerHTML|email/i);
    expect((source.match(/<button/g) ?? []).length).toBe(1);
    expect(source).not.toMatch(/<input|<select|<form|onChange|onSubmit/);
  });

  it('nothing outside the projects folder and the router reaches My Work (the personal dashboard is unchanged)', () => {
    // the scan really sees the rest of the app
    expect(Object.keys(everything)).toEqual(expect.arrayContaining(['../App.tsx', '../pages/DashboardPage.tsx', '../utils/deadline.ts']));
    const offenders = Object.entries(everything)
      .filter(([path]) => !path.startsWith('./') && !path.startsWith('../projects/') && path !== '../App.tsx')
      .filter(([, source]) => /MyWorkPage|useMyWork|myWorkReads|myWorkBuckets|ME_WORK_URL|projectService\.myWork/.test(source))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('the route is /projects/work, inside the same protected frame, before the project id routes are needed, and linked from the frame', () => {
    const source = Object.values(app)[0];
    expect(source).toMatch(/<Route path="work" element=\{<MyWorkPage \/>\} \/>/);
    expect(source.indexOf('path="work"')).toBeGreaterThan(source.indexOf('path="/projects"'));
    expect(source.indexOf('path="work"')).toBeLessThan(source.indexOf('path="*"'));
    expect(source).not.toMatch(/path="\/dashboard\/work"|path="\/work"/);
    expect(read('ProjectLayout.tsx')).toMatch(/<NavLink to="\/projects\/work"/);
    expect(read('ProjectLayout.tsx')).toMatch(/My Work<\/NavLink>/);
  });
});
