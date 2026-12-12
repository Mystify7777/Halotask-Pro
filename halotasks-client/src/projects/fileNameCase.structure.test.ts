import { describe, expect, it } from 'vitest';

// Two source files whose names differ only by letter case (TaskForm.tsx next to taskForm.ts) work on Linux and break on a
// case-insensitive file system (macOS, Windows): `./TaskForm` then resolves to the `.ts` file, which has no default export, and the
// page fails with "Element type is invalid ... got: undefined" (CI run #94). Git also cannot check both files out on such a system.
// This fails for any new pair. The pair listed below was already committed before this guard existed and is not touched here.
const files = Object.keys(import.meta.glob('/src/**/*.{ts,tsx,css}'));
const KNOWN = [['/src/launch/ReturnPath.test', '/src/launch/returnPath.test']];

describe('file names', () => {
  it('no two source files differ only by letter case', () => {
    const stems = new Map<string, Set<string>>();
    for (const file of files) {
      const stem = file.replace(/\.(ts|tsx|css)$/, '');
      const key = stem.toLowerCase();
      stems.set(key, (stems.get(key) ?? new Set()).add(stem));
    }
    const clashes = [...stems.values()].filter((spellings) => spellings.size > 1).map((spellings) => [...spellings].sort());
    const known = KNOWN.map((pair) => [...pair].sort());
    expect(clashes.filter((pair) => !known.some((k) => JSON.stringify(k) === JSON.stringify(pair)))).toEqual([]);
  });

  it('the guard sees the project files (it is not looking at nothing)', () => {
    expect(files).toContain('/src/projects/TaskForm.tsx');
    expect(files).toContain('/src/projects/taskDraft.ts');
    expect(files.length).toBeGreaterThan(100);
  });

  it('the known pair is still the only one (remove it from the list when it is renamed)', () => {
    expect(files).toContain('/src/launch/ReturnPath.test.tsx');
    expect(files).toContain('/src/launch/returnPath.test.ts');
  });
});
