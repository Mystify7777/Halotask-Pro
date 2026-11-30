import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import Project from '../src/models/Project.model';
import ProjectInvite from '../src/models/ProjectInvite.model';
import ProjectMember from '../src/models/ProjectMember.model';

// Issue #70: what can be checked without a database — the declared schemas and indexes, and the personal/project boundary
// (D2) in the source. Enforcement of the unique index is in tests/projects.realmongo.test.ts.

const src = path.resolve(__dirname, '../src');
const ID = '665f1c2e9b1e8a00000000a1';
const OTHER = '665f1c2e9b1e8a00000000b2';

const PROJECT_FILES = [
  'config/projectLimits.ts',
  'controllers/project.controller.ts',
  'controllers/projectMembership.controller.ts',
  'middleware/projectAccess.middleware.ts',
  'models/ProjectInvite.model.ts',
  'models/Project.model.ts',
  'models/ProjectMember.model.ts',
  'routes/invitation.routes.ts',
  'routes/project.routes.ts',
  'services/membershipTransaction.ts',
  'services/projectInvites.ts',
  'services/projectMembership.ts',
  'services/projects.ts',
  'utils/projectPermissions.ts',
  'utils/projectValidators.ts',
  'utils/inviteToken.ts',
  'utils/invitationMessage.ts',
];

const listFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const importsOf = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\(\s*|require\(\s*|^import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]);

describe('personal / project boundary', () => {
  it.each(PROJECT_FILES)('%s imports no personal task, history, Growth, reminder or push code', (file) => {
    const banned = /Task\.model|CompletionRecord|DayHistory|EmailDelivery|tree|task|completion|history|email|push|mcp/i;
    // One exception (D11): invitations are delivered by the shared e-mail service, from the invitation service only.
    const allowed = file === 'services/projectInvites.ts' ? ['./emailService'] : [];
    expect(importsOf(path.join(src, file)).filter((target) => banned.test(target) && !allowed.includes(target))).toEqual([]);
  });

  it('outside the project files, only app.ts refers to project code, and only through the lazy router load', () => {
    const projectModule = /Project(Member|Invite)?\.model|services\/(projects|projectInvites|projectMembership|membershipTransaction)|(project|invitation)\.routes|(project|projectMembership)\.controller|projectAccess|projectPermissions|projectValidators|projectLimits|inviteToken|invitationMessage/;
    const offenders = listFiles(src)
      .map((file) => path.relative(src, file).split(path.sep).join('/'))
      .filter((file) => !PROJECT_FILES.includes(file))
      .flatMap((file) => importsOf(path.join(src, file)).filter((t) => projectModule.test(t)).map((t) => `${file} -> ${t}`));
    // the import(), its type, and the require() fallback for `npm run dev`: all inside the flag check
    expect([...new Set(offenders)].sort()).toEqual([
      'app.ts -> ./routes/invitation.routes',
      'app.ts -> ./routes/invitation.routes.js',
      'app.ts -> ./routes/project.routes',
      'app.ts -> ./routes/project.routes.js',
    ]);
    expect(fs.readFileSync(path.join(src, 'app.ts'), 'utf8')).not.toMatch(/^import .*(project|invitation)\.routes/m);
  });
});

describe('declared schema', () => {
  const indexes = ProjectMember.schema.indexes().map(([keys, options]) => [keys, Boolean(options?.unique)]);

  it('ProjectMember: unique (projectId, userId), and (userId, status)', () => {
    expect(indexes).toContainEqual([{ projectId: 1, userId: 1 }, true]);
    expect(indexes).toContainEqual([{ userId: 1, status: 1 }, false]);
    expect(ProjectMember.schema.indexes()).toContainEqual([
      { projectId: 1 },
      expect.objectContaining({ unique: true, partialFilterExpression: { role: 'owner', status: 'active' } }),
    ]);
  });

  it('ProjectInvite: unique token hash, one pending per (project, email), no token or role field', () => {
    const declared = ProjectInvite.schema.indexes();
    expect(declared).toContainEqual([{ tokenHash: 1 }, expect.objectContaining({ unique: true })]);
    expect(declared).toContainEqual([{ projectId: 1, email: 1 }, expect.objectContaining({ unique: true, partialFilterExpression: { status: 'pending' } })]);
    expect(Object.keys(ProjectInvite.schema.paths).sort()).toEqual([
      '__v', '_id', 'acceptedAt', 'acceptedBy', 'createdAt', 'email', 'expiresAt', 'invitedBy', 'issuedAt', 'projectId', 'revokedAt', 'status', 'tokenHash', 'updatedAt',
    ]);
  });

  it('Project has no userId, and neither model carries task or activity fields', () => {
    expect(Object.keys(Project.schema.paths).sort()).toEqual(['__v', '_id', 'archivedAt', 'createdAt', 'createdBy', 'description', 'membershipRevision', 'name', 'status', 'updatedAt']);
    expect(Object.keys(ProjectMember.schema.paths).sort()).toEqual(['__v', '_id', 'createdAt', 'endedAt', 'joinedAt', 'projectId', 'role', 'status', 'updatedAt', 'userId']);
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
