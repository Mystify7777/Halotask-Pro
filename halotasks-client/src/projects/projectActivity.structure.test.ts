import { describe, expect, it } from 'vitest';

// Source guards for the P6e activity read side: what these files must never do.
const raw = import.meta.glob('./*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const read = (name: string) => raw[`./${name}`].replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const app = import.meta.glob('../App.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const files = ['projectActivityReads.ts', 'useProjectActivity.ts', 'ActivityFeed.tsx', 'ProjectActivityPage.tsx', 'activityText.ts'];

describe('the activity read side', () => {
  it.each(files)('%s exists', (name) => {
    expect(raw[`./${name}`]).toBeTruthy();
  });

  it.each(files)('%s sends no write and uses no write service', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/apiClient\.(post|put|patch|delete)\b/);
    expect(source).not.toMatch(/useProjectWrite|projectService\.(update|archive|unarchive|create|leave|removeMember|transferOwnership|invite|revokeInvitation)\b/);
  });

  it.each(files)('%s never touches the personal task store or its cache key', (name) => {
    const source = read(name);
    expect(source).not.toMatch(/offlineDb\.(get|set)\(\s*['"]tasks['"]/);
    expect(source).not.toMatch(/from ['"]\.\.\/(store\/taskStore|hooks\/useTasks|services\/taskService)/);
    expect(source).not.toMatch(/['"]tasks['"]\s*\)/);
  });

  it.each(files)('%s never saves anything (the feed is online only and never kept)', (name) => {
    expect(read(name)).not.toMatch(/writeProjectCache|saveProjectAnswer|projectKeys|offlineDb|localStorage|sessionStorage|indexedDB/);
  });

  it('a cursor is only handed back: never built, decoded or parsed', () => {
    for (const name of ['projectActivityReads.ts', 'useProjectActivity.ts', 'ActivityFeed.tsx']) {
      expect(read(name)).not.toMatch(/atob|btoa|Buffer|fromBase64|cursor\.(split|slice|substring)|parseInt\(\s*\w*cursor|Number\(\s*\w*cursor/);
    }
  });

  it('the feed shows no e-mail address and never renders raw HTML', () => {
    expect(read('activityText.ts')).not.toMatch(/email/i);
    for (const name of files) expect(read(name)).not.toMatch(/dangerouslySetInnerHTML|innerHTML/);
  });

  it('the hook reads the feed only through projectService.activity', () => {
    expect(read('useProjectActivity.ts').match(/projectService\.\w+/g)?.every((use: string) => use === 'projectService.activity')).toBe(true);
  });

  it('the route is mounted under /projects, inside the same protected frame as the other project pages', () => {
    const source = Object.values(app)[0];
    expect(source).toMatch(/<Route path=":projectId\/activity" element=\{<ProjectActivityPage \/>\} \/>/);
    expect(source.indexOf(':projectId/activity')).toBeGreaterThan(source.indexOf('path="/projects"'));
    expect(source.indexOf(':projectId/activity')).toBeLessThan(source.indexOf('path="*"'));
  });
});
