import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import Project from '../src/models/Project.model';
import ProjectMember from '../src/models/ProjectMember.model';

// Issue #70: what can be checked without a database — the declared schemas and indexes, and the personal/project boundary
// (D2) in the source. Enforcement of the unique index is in tests/projects.realmongo.test.ts.

const src = path.resolve(__dirname, '../src');
const ID = '665f1c2e9b1e8a00000000a1';
const OTHER = '665f1c2e9b1e8a00000000b2';

const PROJECT_FILES = [
  'config/projectLimits.ts',
  'controllers/project.controller.ts',
  'middleware/projectAccess.middleware.ts',
  'models/Project.model.ts',
  'models/ProjectMember.model.ts',
  'routes/project.routes.ts',
  'services/projects.ts',
  'utils/projectPermissions.ts',
  'utils/projectValidators.ts',
];

const listFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const importsOf = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\(\s*|require\(\s*|^import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]);

describe('personal / project boundary', () => {
  it.each(PROJECT_FILES)('%s imports no personal task, history, Growth, reminder or push code', (file) => {
    const banned = /Task\.model|CompletionRecord|DayHistory|EmailDelivery|tree|task|completion|history|email|push|mcp/i;
    expect(importsOf(path.join(src, file)).filter((target) => banned.test(target))).toEqual([]);
  });

  it('outside the project files, only app.ts refers to project code, and only through the lazy router load', () => {
    const projectModule = /Project(Member)?\.model|services\/projects|project\.(routes|controller)|projectAccess|projectPermissions|projectValidators|projectLimits/;
    const offenders = listFiles(src)
      .map((file) => path.relative(src, file).split(path.sep).join('/'))
      .filter((file) => !PROJECT_FILES.includes(file))
      .flatMap((file) => importsOf(path.join(src, file)).filter((t) => projectModule.test(t)).map((t) => `${file} -> ${t}`));
    // the import(), its type, and the require() fallback for `npm run dev`: all inside the flag check
    expect([...new Set(offenders)].sort()).toEqual(['app.ts -> ./routes/project.routes', 'app.ts -> ./routes/project.routes.js']);
    expect(fs.readFileSync(path.join(src, 'app.ts'), 'utf8')).not.toMatch(/^import .*project\.routes/m);
  });
});

describe('declared schema', () => {
  const indexes = ProjectMember.schema.indexes().map(([keys, options]) => [keys, Boolean(options?.unique)]);

  it('ProjectMember: unique (projectId, userId), and (userId, status)', () => {
    expect(indexes).toContainEqual([{ projectId: 1, userId: 1 }, true]);
    expect(indexes).toContainEqual([{ userId: 1, status: 1 }, false]);
  });

  it('Project has no userId, and neither model carries task, invite or activity fields', () => {
    expect(Object.keys(Project.schema.paths).sort()).toEqual(['__v', '_id', 'archivedAt', 'createdAt', 'createdBy', 'description', 'name', 'status', 'updatedAt']);
    expect(Object.keys(ProjectMember.schema.paths).sort()).toEqual(['__v', '_id', 'createdAt', 'joinedAt', 'projectId', 'role', 'status', 'updatedAt', 'userId']);
  });

  const errorsOf = async (document: { validate: () => Promise<void> }) =>
    document.validate().then(
      () => [] as string[],
      (error: { errors: object }) => Object.keys(error.errors),
    );

  it('Project validation: defaults to active, trims, bounds name and description, refuses other statuses', async () => {
    const ok = new Project({ name: '  A  ', createdBy: ID });
    expect(await errorsOf(ok)).toEqual([]);
    expect([ok.name, ok.status, ok.archivedAt]).toEqual(['A', 'active', undefined]);
    for (const [field, bad] of [
      ['name', { name: '   ' }],
      ['name', { name: 'a'.repeat(81) }],
      ['description', { name: 'A', description: 'a'.repeat(1001) }],
      ['status', { name: 'A', status: 'deleted' }],
    ] as const) {
      expect(await errorsOf(new Project({ createdBy: ID, ...bad }))).toEqual([field]);
    }
    expect(await errorsOf(new Project({ name: 'A' }))).toEqual(['createdBy']);
  });

  it('ProjectMember validation: roles are owner/member only; "invited" is not a member status', async () => {
    const make = (extra: object) => new ProjectMember({ projectId: ID, userId: OTHER, role: 'member', ...extra });
    expect(await errorsOf(make({}))).toEqual([]);
    expect(make({}).status).toBe('active');
    expect(make({}).joinedAt).toBeInstanceOf(Date);
    for (const [field, bad] of [
      ['role', { role: 'admin' }],
      ['role', { role: 'viewer' }],
      ['role', { role: undefined }],
      ['status', { status: 'invited' }],
    ] as const) {
      expect(await errorsOf(make(bad))).toEqual([field]);
    }
  });
});
