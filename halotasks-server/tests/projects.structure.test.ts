import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import Project from '../src/models/Project.model';
import ProjectInvite from '../src/models/ProjectInvite.model';
import ProjectMember from '../src/models/ProjectMember.model';
import ProjectTask from '../src/models/ProjectTask.model';

// Issue #70: what can be checked without a database — the declared schemas and indexes, and the personal/project boundary
// (D2) in the source. Enforcement of the unique index is in tests/projects.realmongo.test.ts.

const src = path.resolve(__dirname, '../src');
const ID = '665f1c2e9b1e8a00000000a1';
const OTHER = '665f1c2e9b1e8a00000000b2';

const PROJECT_FILES = [
  'config/projectLimits.ts',
  'controllers/project.controller.ts',
  'controllers/projectMembership.controller.ts',
  'controllers/projectTask.controller.ts',
  'middleware/projectAccess.middleware.ts',
  'models/ProjectInvite.model.ts',
  'models/Project.model.ts',
  'models/ProjectMember.model.ts',
  'models/ProjectTask.model.ts',
  'routes/invitation.routes.ts',
  'routes/project.routes.ts',
  'services/membershipTransaction.ts',
  'services/projectInvites.ts',
  'services/projectMembership.ts',
  'services/projects.ts',
  'services/projectTasks.ts',
  'services/projectTaskWrites.ts',
  'utils/projectPermissions.ts',
  'utils/projectValidators.ts',
  'utils/projectTaskRules.ts',
  'utils/projectTaskValidators.ts',
  'utils/projectTaskVersion.ts',
  'utils/inviteToken.ts',
  'utils/invitationMessage.ts',
];

const listFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? listFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const importsOf = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\(\s*|require\(\s*|^import\s+)['"]([^'"]+)['"]/gm)].map((m) => m[1]);

// C3 (P5a): the guard used to ban every import containing "task", which blocked the shared pure modules the project task
// code is built on. It now (1) bans the NAMED personal modules, and (2) lets a project file import any other "task" module only
// if it is on a named allow-list that a second test pins to a literal, so it cannot grow silently.
const PERSONAL_BANNED = /Task\.model|task\.controller|task\.routes|taskMutations|taskSync|taskCompletion|treeAward|treeRules|completionRecords|completionValidators|CompletionRecord|DayHistory|EmailDelivery|tree|completion|history|email|push|mcp/i;
const SHARED_TASK_ALLOW_LIST = ['taskValidators', 'taskConflict', 'mutationFingerprint', 'calendarDate', 'requestBody', 'pagination'];
const isProjectTaskModule = (target: string) => /(^|\/)(ProjectTask\.model|projectTasks|projectTask[A-Z]\w*|projectTask\.controller)$/.test(target.replace(/\.js$/, ''));
const baseName = (target: string) => target.replace(/\.js$/, '').split('/').pop() as string;

describe('personal / project boundary', () => {
  it.each(PROJECT_FILES)('%s imports no personal task, history, Growth, reminder or push code', (file) => {
    // One exception (D11): invitations are delivered by the shared e-mail service, from the invitation service only.
    const allowed = file === 'services/projectInvites.ts' ? ['./emailService'] : [];
    const imports = importsOf(path.join(src, file)).filter((target) => !isProjectTaskModule(target));
    expect(imports.filter((target) => PERSONAL_BANNED.test(target) && !allowed.includes(target))).toEqual([]);
  });

  it.each(PROJECT_FILES)('%s imports any other "task" module only from the shared allow-list (C3)', (file) => {
    const extra = importsOf(path.join(src, file))
      .filter((target) => !isProjectTaskModule(target) && /task/i.test(baseName(target)))
      .map(baseName)
      .filter((name) => !SHARED_TASK_ALLOW_LIST.includes(name));
    expect(extra).toEqual([]);
  });

  it('the shared allow-list is exactly these six modules: growing it is a reviewed change to this literal', () => {
    expect([...SHARED_TASK_ALLOW_LIST].sort()).toEqual(['calendarDate', 'mutationFingerprint', 'pagination', 'requestBody', 'taskConflict', 'taskValidators']);
    // and each exists, so the list cannot name something that is not there
    for (const name of SHARED_TASK_ALLOW_LIST) expect(fs.existsSync(path.join(src, 'utils', `${name}.ts`))).toBe(true);
  });

  it('the personal task modules stay out of the allow-list and are never imported by project code', () => {
    for (const name of ['taskMutations', 'taskSync', 'taskCompletion', 'treeAward', 'completionRecords']) expect(SHARED_TASK_ALLOW_LIST).not.toContain(name);
    const offenders = PROJECT_FILES.flatMap((file) => importsOf(path.join(src, file)).filter((t) => /taskMutations|taskSync|taskCompletion|Task\.model$/.test(t.replace(/\.js$/, '')) && !isProjectTaskModule(t)).map((t) => `${file} -> ${t}`));
    expect(offenders).toEqual([]);
  });

  it('outside the project files, only app.ts refers to project code, and only through the lazy router load', () => {
    const projectModule = /Project(Member|Invite|Task)?\.model|services\/(projects|projectInvites|projectMembership|membershipTransaction|projectTasks|projectTaskWrites)|(project|invitation)\.routes|(project|projectMembership|projectTask)\.controller|projectAccess|projectPermissions|projectValidators|projectTask(Rules|Version|Validators)|projectLimits|inviteToken|invitationMessage/;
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

// -- P5a: project tasks -------------------------------------------------------------------------------------------------

const code = (file: string) =>
  fs.readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('ProjectTask schema (D1, R2)', () => {
  const declared = ProjectTask.schema.indexes();

  it('has no userId (no personal query shape can match it), and exactly these fields', () => {
    expect(Object.keys(ProjectTask.schema.paths)).not.toContain('userId');
    expect(Object.keys(ProjectTask.schema.paths).sort()).toEqual([
      '__v', '_id', 'appliedMutations', 'closedAt', 'closedBy', 'createFp', 'createMutationId', 'createdAt', 'createdBy', 'deletedAt', 'deletedBy',
      'description', 'dueDate', 'dueTime', 'priority', 'projectId', 'rev', 'status', 'tags', 'title', 'updatedAt',
    ]);
    // no personal-only fields: subtasks, startTime, estimates, reminders, completion state (Q2)
    expect(Object.keys(ProjectTask.schema.paths).filter((p) => /subtasks|startTime|estimatedMinutes|reminderSent|completed|completionId|clientKey/.test(p))).toEqual([]);
  });

  it('declares the list index, the unique partial create-dedupe index and the (projectId, rev) token index', () => {
    expect(declared).toContainEqual([{ projectId: 1, status: 1, deletedAt: 1, createdAt: 1 }, expect.any(Object)]);
    expect(declared).toContainEqual([
      { projectId: 1, createdBy: 1, createMutationId: 1 },
      expect.objectContaining({ unique: true, partialFilterExpression: { createMutationId: { $type: 'string' } } }),
    ]);
    expect(declared).toContainEqual([{ projectId: 1, rev: 1 }, expect.any(Object)]);
    expect(declared.filter(([, options]) => options?.unique)).toHaveLength(1);
  });

  it('markers are never selected, ids and attribution are immutable, rev defaults to 0', () => {
    const paths = ProjectTask.schema.paths as Record<string, { options: Record<string, unknown> }>;
    expect(paths.appliedMutations.options.select).toBe(false);
    for (const field of ['projectId', 'createdBy', 'createMutationId', 'createFp']) expect(paths[field].options.immutable).toBe(true);
    expect(new ProjectTask({ projectId: ID, createdBy: OTHER, title: 'T', createMutationId: 'm', createFp: 'f' }).rev).toBe(0);
  });

  it('a document with a time and no date is refused; the model refuses every write path but create and findOneAndUpdate', async () => {
    const bad = new ProjectTask({ projectId: ID, createdBy: OTHER, title: 'T', createMutationId: 'm', createFp: 'f', dueTime: '10:00' });
    await expect(bad.validate()).rejects.toThrow(/dueTime requires a dueDate/);
    await expect(ProjectTask.updateOne({ _id: ID }, { $set: { title: 'x' } }).exec()).rejects.toThrow(/only through services\/projectTaskWrites/);
    await expect(ProjectTask.deleteMany({}).exec()).rejects.toThrow(/only through services\/projectTaskWrites/);
  });
});

describe('one write module (Q13, R2)', () => {
  const importers = listFiles(src)
    .map((file) => path.relative(src, file).split(path.sep).join('/'))
    .filter((file) => importsOf(path.join(src, file)).some((target) => /ProjectTask\.model$/.test(target)));

  it('only the model reader and the write module import the ProjectTask model', () => {
    expect(importers.sort()).toEqual(['services/projectTaskWrites.ts', 'services/projectTasks.ts']);
  });

  it('no file but services/projectTaskWrites.ts creates, updates or removes a ProjectTask', () => {
    const write = /\b(ProjectTask\s*\.\s*(create|insertMany|bulkWrite|updateOne|updateMany|replaceOne|findOneAndUpdate|findOneAndReplace|findOneAndDelete|deleteOne|deleteMany|bulkSave)|new\s+ProjectTask)\b|\.save\s*\(/;
    for (const file of importers.filter((f) => f !== 'services/projectTaskWrites.ts')) expect([file, write.test(code(file))]).toEqual([file, false]);
    expect(write.test(code('services/projectTaskWrites.ts'))).toBe(true);
  });

  it('the write module builds every update with `$inc: { rev: 1 }` and the marker push, and has exactly one update call', () => {
    const text = code('services/projectTaskWrites.ts');
    expect(text.match(/ProjectTask\s*\.\s*findOneAndUpdate/g)).toHaveLength(1);
    expect(text).toMatch(/\$inc:\s*\{\s*rev:\s*1\s*\}/);
    expect(text).toMatch(/\$push:\s*\{\s*appliedMutations:\s*\{\s*\$each:\s*\[marker\],\s*\$slice:\s*-PROJECT_TASK_MARKER_WINDOW/);
    expect(text).toMatch(/appliedMutations:\s*\{\s*\$not:\s*\{\s*\$elemMatch:\s*\{\s*id:\s*marker\.id,\s*by:/); // scoped to (id, actor)
    expect(text).toMatch(/projectId,/); // the project is always in the filter: a task id of another project matches nothing
  });

  it('reads never write: the read service has no aggregation that writes', () => {
    expect(code('services/projectTasks.ts')).not.toMatch(/\$out|\$merge/);
  });

  it('no activity, outbox, notification, Growth or completion code exists in the project task files (P6 and later)', () => {
    for (const file of PROJECT_FILES.filter((f) => /projectTask|ProjectTask/.test(f))) {
      expect([file, /outbox|activity|notif|award|growth|CompletionRecord|DayHistory/i.test(code(file))]).toEqual([file, false]);
    }
  });

  it('the project task files read no userId from a request body or query (identity comes from the token)', () => {
    const text = code('controllers/projectTask.controller.ts');
    expect(text).not.toMatch(/req\.(body|query|params)\.userId/);
    expect(text).toMatch(/req\.user\.id/);
  });
});
