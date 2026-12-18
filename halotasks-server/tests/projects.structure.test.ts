import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import Project from '../src/models/Project.model';
import ProjectInvite from '../src/models/ProjectInvite.model';
import ProjectMember from '../src/models/ProjectMember.model';
import ProjectTask from '../src/models/ProjectTask.model';
import ProjectActivity from '../src/models/ProjectActivity.model';
import TaskAssignment from '../src/models/TaskAssignment.model';

// Issue #70: what can be checked without a database — the declared schemas and indexes, and the personal/project boundary
// (D2) in the source. Enforcement of the unique index is in tests/projects.realmongo.test.ts.

const src = path.resolve(__dirname, '../src');
const ID = '665f1c2e9b1e8a00000000a1';
const OTHER = '665f1c2e9b1e8a00000000b2';

const PROJECT_FILES = [
  'config/projectLimits.ts',
  'config/projectNotifications.ts',
  'controllers/activitySweep.controller.ts',
  'controllers/project.controller.ts',
  'controllers/projectActivity.controller.ts',
  'controllers/projectMembership.controller.ts',
  'controllers/projectNotificationPrefs.controller.ts',
  'controllers/projectAssignment.controller.ts',
  'controllers/projectTask.controller.ts',
  'controllers/myWork.controller.ts',
  'middleware/projectAccess.middleware.ts',
  'models/ProjectActivity.model.ts',
  'models/outboxEvent.schema.ts',
  'models/ProjectInvite.model.ts',
  'models/Project.model.ts',
  'models/ProjectNotification.model.ts',
  'models/NotificationCounter.model.ts',
  'models/ProjectMember.model.ts',
  'models/ProjectTask.model.ts',
  'models/TaskAssignment.model.ts',
  'routes/invitation.routes.ts',
  'routes/me.routes.ts',
  'routes/project.routes.ts',
  'services/membershipTransaction.ts',
  'services/myWork.ts',
  'services/projectInvites.ts',
  'services/projectMembership.ts',
  'services/projectNotifications.ts',
  'services/projects.ts',
  'services/projectAssignmentReads.ts',
  'services/projectAssignments.ts',
  'services/projectActivityFeed.ts',
  'services/projectActivityOutbox.ts',
  'services/projectActivitySweeper.ts',
  'services/projectTasks.ts',
  'services/projectTaskWrites.ts',
  'utils/myWork.ts',
  'utils/projectActivityEvents.ts',
  'utils/projectActivityTypes.ts',
  'utils/projectNotificationValidators.ts',
  'utils/projectPermissions.ts',
  'utils/projectValidators.ts',
  'utils/projectAssignmentValidators.ts',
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
const isProjectTaskModule = (target: string) => /(^|\/)(ProjectTask\.model|TaskAssignment\.model|projectTasks|projectTask[A-Z]\w*|projectTask\.controller)$/.test(target.replace(/\.js$/, ''));
const baseName = (target: string) => target.replace(/\.js$/, '').split('/').pop() as string;

describe('personal / project boundary', () => {
  it.each(PROJECT_FILES)('%s imports no personal task, history, Growth, reminder or push code', (file) => {
    // Two exceptions, each named by file and import: invitations are delivered by the shared e-mail service, from the invitation
    // service only (D11); assignment notifications are sent through the push delivery service and its outcome table, from the
    // notification service only (P8b, Q7).
    const allowed = file === 'services/projectInvites.ts' ? ['./emailService'] : file === 'services/projectNotifications.ts' ? ['./pushDelivery', '../utils/pushOutcome'] : [];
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
    const projectModule = /Project(Member|Invite|Task)?\.model|TaskAssignment\.model|services\/(projects|projectInvites|projectMembership|membershipTransaction|projectTasks|projectTaskWrites|projectAssignments|projectAssignmentReads)|(project|invitation|me)\.routes|(project|projectMembership|projectTask|projectAssignment|myWork)\.controller|services\/myWork|utils\/myWork|projectAccess|projectPermissions|projectValidators|projectAssignmentValidators|projectTask(Rules|Version|Validators)|projectLimits|inviteToken|invitationMessage/;
    const offenders = listFiles(src)
      .map((file) => path.relative(src, file).split(path.sep).join('/'))
      .filter((file) => !PROJECT_FILES.includes(file))
      .flatMap((file) => importsOf(path.join(src, file)).filter((t) => projectModule.test(t)).map((t) => `${file} -> ${t}`));
    // the import(), its type, and the require() fallback for `npm run dev`: all inside the flag check
    expect([...new Set(offenders)].sort()).toEqual([
      'app.ts -> ./routes/invitation.routes',
      'app.ts -> ./routes/invitation.routes.js',
      'app.ts -> ./routes/me.routes',
      'app.ts -> ./routes/me.routes.js',
      'app.ts -> ./routes/project.routes',
      'app.ts -> ./routes/project.routes.js',
    ]);
    expect(fs.readFileSync(path.join(src, 'app.ts'), 'utf8')).not.toMatch(/^import .*(project|invitation|me)\.routes/m);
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

  it('Project has no userId, and neither model carries task fields (the Project outbox is P6b)', () => {
    expect(Object.keys(Project.schema.paths).sort()).toEqual(['__v', '_id', 'archivedAt', 'createdAt', 'createdBy', 'description', 'membershipRevision', 'name', 'outbox', 'status', 'updatedAt']);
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
      'description', 'dueDate', 'dueTime', 'outbox', 'priority', 'projectId', 'rev', 'status', 'tags', 'title', 'updatedAt',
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

  it('no notification, Growth or completion code exists in the project task files (the activity outbox is P6, P8 adds notifications)', () => {
    for (const file of PROJECT_FILES.filter((f) => /projectTask|ProjectTask/.test(f))) {
      expect([file, /notif|award|growth|CompletionRecord|DayHistory/i.test(code(file))]).toEqual([file, false]);
    }
  });

  it('the project task files read no userId from a request body or query (identity comes from the token)', () => {
    const text = code('controllers/projectTask.controller.ts');
    expect(text).not.toMatch(/req\.(body|query|params)\.userId/);
    expect(text).toMatch(/req\.user\.id/);
  });
});

// -- P5b: task assignments ------------------------------------------------------------------------------------------------

/** The text of the call that starts at `from` (the index of its opening parenthesis), parentheses balanced. */
const callText = (text: string, from: number) => {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')' && (depth -= 1) === 0) return text.slice(from, i + 1);
  }
  return text.slice(from);
};

describe('TaskAssignment schema (D5, Q8, R2)', () => {
  const declared = TaskAssignment.schema.indexes();

  it('has exactly these fields; the row names the assignee in `userId`, records which event made it assigned, and carries no activity text or task data', () => {
    expect(Object.keys(TaskAssignment.schema.paths).sort()).toEqual([
      '__v', '_id', 'assignedBy', 'assignedEventId', 'createdAt', 'doneAt', 'outbox', 'projectId', 'removedAt', 'rev', 'status', 'taskId', 'updatedAt', 'userId',
    ]);
  });

  it('declares unique (taskId, userId), the read index and the (projectId, rev) token index; nothing else is unique', () => {
    expect(declared).toContainEqual([{ taskId: 1, userId: 1 }, expect.objectContaining({ unique: true })]);
    expect(declared).toContainEqual([{ projectId: 1, taskId: 1, removedAt: 1 }, expect.any(Object)]);
    expect(declared).toContainEqual([{ projectId: 1, rev: 1 }, expect.any(Object)]);
    expect(declared.filter(([, options]) => options?.unique)).toHaveLength(1);
  });

  it('ids are immutable, status is todo/doing/done defaulting to todo, rev defaults to 0', () => {
    const paths = TaskAssignment.schema.paths as Record<string, { options: Record<string, unknown> }>;
    for (const field of ['projectId', 'taskId', 'userId']) expect(paths[field].options.immutable).toBe(true);
    expect(paths.status.options.enum).toEqual(['todo', 'doing', 'done']);
    const row = new TaskAssignment({ projectId: ID, taskId: ID, userId: OTHER, assignedBy: OTHER });
    expect([row.status, row.rev]).toEqual(['todo', 0]);
  });

  it('the model refuses every write path but create and findOneAndUpdate', async () => {
    await expect(TaskAssignment.updateOne({ _id: ID }, { $set: { status: 'done' } }).exec()).rejects.toThrow(/only through services\/projectTaskWrites/);
    await expect(TaskAssignment.deleteMany({}).exec()).rejects.toThrow(/only through services\/projectTaskWrites/);
    await expect(TaskAssignment.bulkWrite([] as never)).rejects.toThrow(/only through services\/projectTaskWrites/);
  });
});

describe('one write module covers assignments too (Q13, R2)', () => {
  const importers = listFiles(src)
    .map((file) => path.relative(src, file).split(path.sep).join('/'))
    .filter((file) => importsOf(path.join(src, file)).some((target) => /TaskAssignment\.model$/.test(target)));

  it('only the assignment reader and the write module import the TaskAssignment model', () => {
    expect(importers.sort()).toEqual(['services/projectAssignmentReads.ts', 'services/projectTaskWrites.ts']);
  });

  it('no file but services/projectTaskWrites.ts creates, updates or removes a TaskAssignment', () => {
    const write = /\b(TaskAssignment\s*\.\s*(create|insertMany|bulkWrite|updateOne|updateMany|replaceOne|findOneAndUpdate|findOneAndReplace|findOneAndDelete|deleteOne|deleteMany|bulkSave)|new\s+TaskAssignment)\b|\.save\s*\(/;
    for (const file of importers.filter((f) => f !== 'services/projectTaskWrites.ts')) expect([file, write.test(code(file))]).toEqual([file, false]);
    expect(write.test(code('services/projectTaskWrites.ts'))).toBe(true);
  });

  it('the write module has exactly one assignment update call and it carries `$inc: { rev: 1 }`; every update in the module does', () => {
    const text = code('services/projectTaskWrites.ts');
    expect(text.match(/TaskAssignment\s*\.\s*findOneAndUpdate/g)).toHaveLength(1);
    expect(text.match(/\$inc:\s*\{\s*rev:\s*1\s*\}/g)).toHaveLength(2); // one per model: every findOneAndUpdate has its own
    const assignmentUpdate = callText(text, text.indexOf('TaskAssignment.findOneAndUpdate') + 'TaskAssignment.findOneAndUpdate'.length);
    expect(assignmentUpdate).toMatch(/\$inc:\s*\{\s*rev:\s*1\s*\}/);
    expect(assignmentUpdate).toMatch(/projectId,\s*taskId,\s*userId/); // the filter always names the project, the task and the user
  });

  it('an assignment write never touches the task document: the assignment service imports no write function for tasks', () => {
    const text = code('services/projectAssignments.ts');
    expect(text).not.toMatch(/writeProjectTask|insertProjectTask/);
    expect(text).toMatch(/writeAssignment/);
  });

  it('the assignment files hold no notification, Growth or completion code, except the one named, detached trigger in the assignment service (P8b)', () => {
    for (const file of PROJECT_FILES.filter((f) => /Assignment/.test(f) && f !== 'services/projectAssignments.ts')) {
      expect([file, /notif|award|growth|CompletionRecord|DayHistory/i.test(code(file))]).toEqual([file, false]);
    }
    const service = code('services/projectAssignments.ts');
    expect(/award|growth|CompletionRecord|DayHistory/i.test(service)).toBe(false);
    // exactly: the import, and one call after each of the two successful writes (insert, revive); nothing else mentions notifications
    expect(service.split('\n').filter((line) => /notif/i.test(line)).map((line) => line.trim())).toEqual([
      "import { scheduleAssignmentNotification } from './projectNotifications';",
      'scheduleAssignmentNotification({ projectId: ctx.projectId, taskId, targetUserId: target });',
      'scheduleAssignmentNotification({ projectId: ctx.projectId, taskId, targetUserId: target });',
    ]);
    expect(service).not.toMatch(/await\s+scheduleAssignmentNotification/);
  });

  it('the assignment routes ask for the right actions: task.assign to add or remove, assignment.update-own to change a status', () => {
    const routes = code('routes/project.routes.ts');
    expect(routes).toMatch(/router\.put\('\/:projectId\/tasks\/:taskId\/assignees\/:userId', requireProjectAccess\('task\.assign'\)/);
    expect(routes).toMatch(/router\.delete\('\/:projectId\/tasks\/:taskId\/assignees\/:userId', requireProjectAccess\('task\.assign'\)/);
    expect(routes).toMatch(/router\.patch\('\/:projectId\/tasks\/:taskId\/assignees\/:userId', requireProjectAccess\('assignment\.update-own'\)/);
  });

  it('the assignment controller takes the actor from the token and the assignee only from the URL, never from a body or query', () => {
    const text = code('controllers/projectAssignment.controller.ts');
    expect(text).not.toMatch(/req\.(body|query)\.userId/);
    expect(text).toMatch(/req\.user\.id/);
    expect(text).toMatch(/req\.params\.userId/);
  });
});

// The version token (R2) relies on Project.membershipRevision moving with every membership change, because a member who leaves
// removes their assignee entries from every task without any assignment being written. Every membership write runs in the
// transaction that holds the project lock (the first operation of which bumps the revision), so the writes must carry the session.
describe('membership writes run under the project lock (R2)', () => {
  const memberWrite = /ProjectMember\s*\.\s*(create|insertMany|bulkWrite|updateOne|updateMany|replaceOne|findOneAndUpdate|findOneAndReplace|findOneAndDelete|deleteOne|deleteMany)\s*\(/g;
  const sitesIn = (file: string) => {
    const text = code(file);
    return [...text.matchAll(memberWrite)].map((m) => ({ name: m[1], call: callText(text, (m.index as number) + m[0].length - 1) }));
  };
  const files = listFiles(src).map((file) => path.relative(src, file).split(path.sep).join('/')).filter((f) => !f.startsWith('models/'));

  it('only services/projectMembership.ts (inside withProjectLock, with the session) and createProject (a project nobody else can see yet) write ProjectMember', () => {
    const writers = files.filter((file) => sitesIn(file).length > 0).sort();
    expect(writers).toEqual(['services/projectMembership.ts', 'services/projects.ts']);
    const created = sitesIn('services/projects.ts');
    expect(created.map((site) => site.name)).toEqual(['create']);
    expect(code('services/projects.ts')).toMatch(/export async function createProject[\s\S]*ProjectMember\.create/);
  });

  it('every ProjectMember write in projectMembership.ts passes the transaction session, and the file starts its work in withProjectLock', () => {
    const sites = sitesIn('services/projectMembership.ts');
    expect(sites.length).toBeGreaterThanOrEqual(4);
    for (const site of sites) expect([site.name, /\bsession\b/.test(site.call)]).toEqual([site.name, true]);
    expect(code('services/projectMembership.ts').match(/withProjectLock\(/g)!.length).toBeGreaterThanOrEqual(4);
  });
});


// -- P6a: the activity outbox ---------------------------------------------------------------------------------------------

describe('activity outbox (P6, D10)', () => {
  const hosts = [
    ['ProjectTask', ProjectTask],
    ['TaskAssignment', TaskAssignment],
  ] as const;

  it.each(hosts)('%s: the outbox is never selected by default and the sweeper index is partial on a non-empty outbox', (_name, Model) => {
    const paths = Model.schema.paths as Record<string, { options: Record<string, unknown> }>;
    expect(paths.outbox.options.select).toBe(false);
    expect(Model.schema.indexes()).toContainEqual([{ projectId: 1 }, expect.objectContaining({ partialFilterExpression: { 'outbox.0': { $exists: true } } })]);
  });

  it('ProjectActivity: exactly these fields, unique eventId, the feed index, no timestamps, closed type list', () => {
    expect(Object.keys(ProjectActivity.schema.paths).sort()).toEqual(['__v', '_id', 'actorId', 'actorName', 'at', 'data', 'eventId', 'projectId', 'targetName', 'targetUserId', 'taskId', 'type']);
    const declared = ProjectActivity.schema.indexes();
    expect(declared).toContainEqual([{ eventId: 1 }, expect.objectContaining({ unique: true })]);
    expect(declared).toContainEqual([{ projectId: 1, at: -1, eventId: -1 }, expect.any(Object)]);
    expect(declared.filter(([, options]) => options?.unique)).toHaveLength(1);
    const paths = ProjectActivity.schema.paths as Record<string, { options: Record<string, unknown> }>;
    for (const field of ['eventId', 'projectId', 'type', 'at', 'actorId']) expect(paths[field].options.immutable).toBe(true);
    expect(ProjectActivity.schema.options.timestamps).toBeFalsy();
  });

  it('ProjectActivity refuses every write path but create', async () => {
    for (const run of [
      () => ProjectActivity.updateOne({}, { $set: { actorName: 'x' } }).exec(),
      () => ProjectActivity.findOneAndUpdate({}, { $set: { actorName: 'x' } }).exec(),
      () => ProjectActivity.deleteMany({}).exec(),
      () => ProjectActivity.insertMany([]),
    ]) await expect(run()).rejects.toThrow(/only created/);
  });

  it('only the write module appends to or removes from an outbox; the projector reaches the models only through it', () => {
    for (const file of PROJECT_FILES) {
      const text = code(file);
      const mutates = /\$push:\s*\{[^}]*outbox|\$pull:\s*\{\s*outbox|outbox:\s*\[/.test(text);
      expect([file, mutates]).toEqual([file, file === 'services/projectTaskWrites.ts']);
    }
    const projector = code('services/projectActivityOutbox.ts');
    expect(projector).not.toMatch(/ProjectTask\.model|TaskAssignment\.model/);
    expect(projector).toMatch(/readOutbox/);
    expect(projector).toMatch(/pullOutbox/);
  });

  it('every write function of the write module appends its event, checks room, and triggers the drain', () => {
    const text = code('services/projectTaskWrites.ts');
    for (const name of ['insertProjectTask', 'insertAssignment']) {
      const body = text.slice(text.indexOf(`export const ${name}`)).split('\nexport ')[0];
      expect([name, /outbox:\s*\[(buildEvent\(activity\)|event)\]/.test(body), /drainQuietly/.test(body)]).toEqual([name, true, true]);
    }
    for (const name of ['writeProjectTask', 'writeAssignment']) {
      const body = text.slice(text.indexOf(`export const ${name}`)).split('\nexport ')[0];
      expect([name, /ROOM_FILTER/.test(body), /outbox:\s*event/.test(body) || /\$push:\s*\{\s*outbox:\s*event/.test(body), /withRoom/.test(body), /drainQuietly/.test(body)]).toEqual([name, true, true, true, true]);
    }
    // the projector's removal is not a visible change
    expect(text).toMatch(/timestamps:\s*false/);
    const pull = text.slice(text.indexOf('export const pullOutbox')).split('\nconst ')[0];
    expect(pull).not.toMatch(/\$inc|rev/);
  });

  it('Project: the outbox is never selected by default and the sweeper index is partial on a non-empty outbox', () => {
    const paths = Project.schema.paths as Record<string, { options: Record<string, unknown> }>;
    expect(paths.outbox.options.select).toBe(false);
    expect(Project.schema.indexes()).toContainEqual([{ status: 1 }, expect.objectContaining({ partialFilterExpression: { 'outbox.0': { $exists: true } } })]);
  });

  it('every membership and invitation transaction appends its event; every project write goes through the write module (P6b)', () => {
    const count = (text: string, needle: RegExp) => (text.match(needle) ?? []).length;
    const membership = code('services/projectMembership.ts');
    const invites = code('services/projectInvites.ts');
    // 4 transactions; appends: joined, left, removed, transferred, and the shared recordRevocations helper (invite.revoked).
    expect([count(membership, /withProjectLock\(/g), count(membership, /appendProjectEvent\(/g)]).toEqual([4, 5]);
    expect([count(invites, /withProjectLock\(/g), count(invites, /appendProjectEvent\(/g)]).toEqual([2, 2]);
    const projects = code('services/projects.ts');
    expect(projects).not.toMatch(/Project\.(create|findOneAndUpdate|updateOne)/);
    expect([count(projects, /writeProjectDocument\(/g), count(projects, /insertProject\(/g)]).toEqual([2, 1]);
    // the commit is followed by the inline drain, and a full outbox is made room for once
    expect(code('services/membershipTransaction.ts')).toMatch(/drainQuietly\(\{ kind: 'project'/);
    expect(membership).toMatch(/ActivityBacklogError/);
  });
});

describe('activity sweeper and retention (P6c)', () => {
  it('ProjectActivity: the TTL index keeps entries ACTIVITY_RETENTION_DAYS, on `at`, and is the only expiring index', () => {
    const ttl = ProjectActivity.schema.indexes().filter(([, options]) => options?.expireAfterSeconds !== undefined);
    expect(ttl).toEqual([[{ at: 1 }, expect.objectContaining({ expireAfterSeconds: 180 * 24 * 60 * 60 })]]);
    expect(code('models/ProjectActivity.model.ts')).toMatch(/ACTIVITY_RETENTION_DAYS \* 24 \* 60 \* 60/);
  });

  it('only the projector module deletes activity entries (the cap); no other project file deletes anything of the feed', () => {
    for (const file of PROJECT_FILES) {
      const text = code(file);
      const deletes = /\bProjectActivity\.(collection\.)?(deleteMany|deleteOne|findOneAndDelete)\(/.test(text);
      expect([file, deletes]).toEqual([file, file === 'services/projectActivityOutbox.ts']);
    }
  });

  it('the sweeper writes nothing itself: it only drains through the projector and trims through its store', () => {
    const text = code('services/projectActivitySweeper.ts');
    expect(text).not.toMatch(/findOneAndUpdate|updateOne|updateMany|deleteMany|\$pull|\$push|\.create\(|\.model'/);
    expect(text).toMatch(/drainHost\(/);
    expect(text).toMatch(/activityStore\.trim\(/);
    expect(text).toMatch(/activityStore\.overLimit\(/);
  });

  it('every host is tried at most once per run (the attempted set guards the loop)', () => {
    const text = code('services/projectActivitySweeper.ts');
    expect(text).toMatch(/attempted\.has\(id\)/);
    expect(text).toMatch(/attempted\.add\(id\)/);
    expect(text).toMatch(/MAX_HOSTS_PER_KIND/);
  });

  it('the trigger exists only with PROJECTS_ENABLED, loads the sweeper lazily, and the process starts one sweep after connecting', () => {
    const routes = fs.readFileSync(path.join(src, 'routes/internal.routes.ts'), 'utf8');
    expect(routes).toMatch(/if \(isProjectsEnabled\(\)\) router\.post\('\/activity\/sweep'/);
    const controller = fs.readFileSync(path.join(src, 'controllers/activitySweep.controller.ts'), 'utf8');
    expect(controller).not.toMatch(/^import .*projectActivitySweeper/m);
    expect(controller).toMatch(/await import\('\.\.\/services\/projectActivitySweeper\.js'\)/);
    const server = fs.readFileSync(path.join(src, 'server.ts'), 'utf8');
    expect(server).toMatch(/if \(isProjectsEnabled\(\)\) \{\s*void import\('\.\/services\/projectActivitySweeper\.js'\)\.then\(\(\{ runStartupSweep \}\) => runStartupSweep\(\)\)/);
    // P8b: the notification pass follows the startup drain in the same chain, and is loaded lazily like the sweeper
    expect(server).toMatch(/runStartupSweep\(\)\)[\s\S]*?import\('\.\/services\/projectNotifications\.js'\)[\s\S]*?runStartupNotificationPass\(\)/);
    expect(controller).not.toMatch(/^import .*projectNotifications/m);
    expect(controller).toMatch(/await import\('\.\.\/services\/projectNotifications\.js'\)/);
  });

  it('startup refuses equal scheduler secrets, and the sweeper reads one more project than it trims to know whether it finished', () => {
    expect(fs.readFileSync(path.join(src, 'server.ts'), 'utf8')).toMatch(/assertDistinctCronSecrets\(\);/);
    const text = code('services/projectActivitySweeper.ts');
    expect(text).toMatch(/overLimit\(ACTIVITY_MAX_PER_PROJECT, TRIM_PROJECTS_PER_RUN \+ 1\)/);
    expect(text).toMatch(/over\.length > TRIM_PROJECTS_PER_RUN\) summary\.complete = false/);
  });

  it('the trigger has its own secret and never reads the email-reminder one', () => {
    const controller = code('controllers/activitySweep.controller.ts');
    expect(controller).toMatch(/getActivitySweepCronSecret/);
    expect(controller).not.toMatch(/EmailReminder|EMAIL_REMINDER/);
  });
});

describe('activity feed (P6d)', () => {
  it('the feed service only reads: no write, no drain, no outbox, no other model', () => {
    const text = code('services/projectActivityFeed.ts');
    expect(text).not.toMatch(/\.(create|insertMany|updateOne|updateMany|findOneAndUpdate|findOneAndDelete|deleteOne|deleteMany|bulkWrite|save)\(|drainHost|drainQuietly|pullOutbox|appendProjectEvent|projectTaskWrites|activityStore|\$push|\$pull|\$set/);
    expect([...text.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]).sort()).toEqual(['../models/ProjectActivity.model', '../utils/projectActivityFeed']);
    expect(text).toMatch(/\.find\(filter\)\.sort\(\{ at: -1, eventId: -1 \}\)\.limit\(limit \+ 1\)\.lean\(\)/);
  });

  it('the feed route asks for activity.read, and its controller reaches nothing but the feed service', () => {
    const routes = fs.readFileSync(path.join(src, 'routes/project.routes.ts'), 'utf8');
    expect(routes).toMatch(/router\.get\('\/:projectId\/activity', requireProjectAccess\('activity\.read'\), withProject\(getProjectActivity\)\);/);
    const controller = code('controllers/projectActivity.controller.ts');
    expect([...controller.matchAll(/^import .* from '(.*)';$/gm)].map((m) => m[1]).sort()).toEqual(['../middleware/projectAccess.middleware', '../services/projectActivityFeed', '../utils/projectActivityFeed', 'express']);
  });

  it('the pure feed helpers import nothing', () => {
    expect(code('utils/projectActivityFeed.ts')).not.toMatch(/^import /m);
  });
});

// -- P7a: My Work -----------------------------------------------------------------------------------------------------------

describe('My Work (P7a, D8): a projection, read only', () => {
  it('TaskAssignment declares the userWork index My Work reads by: (userId, status, removedAt, projectId, _id): equalities first, then the sort key', () => {
    const found = TaskAssignment.schema.indexes().find(([, options]) => (options as { name?: string }).name === 'userWork');
    // key ORDER is the point of an index and toEqual ignores it: compare the ordered entries
    expect(Object.entries(found?.[0] ?? {})).toEqual([['userId', 1], ['status', 1], ['removedAt', 1], ['projectId', 1], ['_id', 1]]);
  });

  it('the route is GET /work only, behind requireAuth, and the viewer is the token user', () => {
    const routes = code('routes/me.routes.ts');
    expect(routes).toMatch(/meRouter\.use\(requireAuth\)/);
    // /work is the only My Work route; the project notification preference (P8b) is the only other route and has its own tests
    expect(routes.match(/meRouter\.(get|post|put|patch|delete)\(/g)).toEqual(['meRouter.get(', 'meRouter.get(', 'meRouter.put(']);
    expect(routes).toMatch(/meRouter\.get\('\/work', authenticated\(getMyWork\)\)/);
    expect(routes).toMatch(/meRouter\.get\('\/notifications', notificationPrefsLimiter, authenticated\(getNotificationPrefs\)\)/);
    expect(routes).toMatch(/meRouter\.put\('\/notifications', notificationPrefsLimiter, authenticated\(putNotificationPrefs\)\)/);
    const controller = code('controllers/myWork.controller.ts');
    expect(controller).not.toMatch(/req\.(body|params)|req\.query\.\w/);
    expect(controller).toMatch(/req\.user\.id/);
  });

  it('the My Work files write nothing: no create, update, delete, save, aggregation output or outbox', () => {
    const write = /\.(create|insertMany|bulkWrite|updateOne|updateMany|replaceOne|findOneAndUpdate|findOneAndReplace|findOneAndDelete|deleteOne|deleteMany|save)\s*\(|\$out|\$merge|outbox|writeProjectTask|insertProjectTask|writeAssignment|withTransaction|startSession/;
    for (const file of ['controllers/myWork.controller.ts', 'routes/me.routes.ts', 'services/myWork.ts', 'utils/myWork.ts']) expect([file, write.test(code(file))]).toEqual([file, false]);
  });

  it('the readers it adds are reads: one find each, sorted and bounded, never a write', () => {
    const assignments = code('services/projectAssignmentReads.ts');
    const mine = assignments.slice(assignments.indexOf('export const MY_OPEN_STATUSES'));
    // one find, an EQUALITY on status (never $in: that would put two equalities ahead of the sort key), sorted and limited
    expect(mine).toMatch(/TaskAssignment\.find\(\{ userId, status, removedAt: null, projectId: \{ \$in: projectIds \} \}\)\s*\.sort\(\{ projectId: 1, _id: 1 \}\)\s*\.limit\(limit\)/);
    expect(mine).toMatch(/MY_OPEN_STATUSES = \['todo', 'doing'\] as const/);
    expect(mine).not.toMatch(/status: \{ \$in/);
    expect((assignments.match(/TaskAssignment\.find\(\{ userId, status, removedAt: null/g) ?? []).length).toBe(1);
    const tasks = code('services/projectTasks.ts');
    expect(tasks.slice(tasks.indexOf('export const loadOpenTasksByIds'))).toMatch(/ProjectTask\.find\(\{ _id: \{ \$in: taskIds \}, status: 'open', deletedAt: null \}\)/);
    // only the fields the response is built from are read (no description, tags or versions)
    expect(tasks.slice(tasks.indexOf('export const loadOpenTasksByIds'))).toMatch(/\.select\('projectId title priority dueDate dueTime createdAt'\)/);
  });

  it('the service searches only the viewer\'s active, non-archived projects and holds no personal, Growth or notification code', () => {
    const text = code('services/myWork.ts');
    expect(text).toMatch(/listProjects\(userId, false\)/);
    expect(text).toMatch(/MY_WORK_ASSIGNMENT_READ_CAP \+ 1/);
    for (const file of ['controllers/myWork.controller.ts', 'services/myWork.ts', 'utils/myWork.ts']) {
      expect([file, /notif|award|growth|CompletionRecord|DayHistory/i.test(code(file))]).toEqual([file, false]);
    }
    // the router mounts the P8b preference routes beside /work: only its imports and those two routes may mention notifications
    const router = code('routes/me.routes.ts');
    expect(/award|growth|CompletionRecord|DayHistory/i.test(router)).toBe(false);
    expect(router.split('\n').filter((line) => /notif/i.test(line) && !line.trim().startsWith('//')).map((line) => line.trim().split(' ')[0])).toEqual(['import', 'import', 'meRouter.get(\'/notifications\',', 'meRouter.put(\'/notifications\',']);
  });

  it('the response carries no instant built from a day and a time: the My Work files never construct a Date from them', () => {
    for (const file of ['services/myWork.ts', 'utils/myWork.ts']) expect([file, /new Date\(|Date\.parse|Date\.UTC|zonedTime|timeZone/.test(code(file))]).toEqual([file, false]);
  });
});
