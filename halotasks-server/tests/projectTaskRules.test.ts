import { describe, expect, it } from 'vitest';
import { mayAssign, mayChangeAssignmentStatus, mayCloseTask, mayDeleteTask, mayEditTask, mayRestoreTask, maySeeDeletedTasks } from '../src/utils/projectTaskRules';
import { formatTaskVersion } from '../src/utils/projectTaskVersion';
import { parseCreateTask, parseMutationOnly, parseTaskListQuery, parseUpdateTask } from '../src/utils/projectTaskValidators';
import { NO_BODY_MESSAGE, parseAssignmentStatus, parseNoBody } from '../src/utils/projectAssignmentValidators';
import { can, PROJECT_ACTIONS } from '../src/utils/projectPermissions';

// P5a, P5b: the pure parts. Rules (Q6, D5.2, C1a), the version token (R2) and the strict validators.

const owner = { userId: 'o1', role: 'owner' } as const;
const member = { userId: 'm1', role: 'member' } as const;
const other = { userId: 'm2', role: 'member' } as const;

describe('per-task rules', () => {
  it('close/reopen: creator, current assignee, Owner; anyone when nobody is assigned', () => {
    const task = (createdBy: string, assigneeIds: string[]) => ({ createdBy, assigneeIds });
    const table: Array<[string, typeof owner | typeof member | typeof other, ReturnType<typeof task>, boolean]> = [
      ['owner, task assigned to someone else', owner, task('m2', ['m2']), true],
      ['creator, task assigned to someone else', member, task('m1', ['m2']), true],
      ['assignee who is not the creator', member, task('m2', ['m1']), true],
      ['member who is neither, task assigned', member, task('m2', ['m3']), false],
      ['member who is neither, nobody assigned', member, task('m2', []), true],
      ['another member, assigned to several incl. them', other, task('o1', ['m1', 'm2']), true],
      ['another member, assigned to several excl. them', other, task('o1', ['m1', 'm3']), false],
    ];
    for (const [label, actor, facts, expected] of table) expect([label, mayCloseTask(actor, facts)]).toEqual([label, expected]);
  });

  it('edit and delete: any member, whatever the task; restore and seeing deleted tasks: Owner only', () => {
    const facts = { createdBy: 'zz', assigneeIds: ['yy'] };
    for (const actor of [owner, member, other]) {
      expect(mayEditTask(actor, facts)).toBe(true);
      expect(mayDeleteTask(actor, facts)).toBe(true);
    }
    expect([mayRestoreTask(owner), mayRestoreTask(member)]).toEqual([true, false]);
    expect([maySeeDeletedTasks(owner), maySeeDeletedTasks(member)]).toEqual([true, false]);
  });

  it('restore adds an Owner rule on top of `task.delete` and there is no restore action (C1a)', () => {
    expect(PROJECT_ACTIONS.filter((action) => /restore/.test(action))).toEqual([]);
    expect(can({ role: 'member' }, 'task.delete', { status: 'active' })).toBe(true);
    expect(mayRestoreTask({ userId: 'm1', role: 'member' })).toBe(false);
  });
});

describe('version token', () => {
  const parts = (over: Partial<Parameters<typeof formatTaskVersion>[0]> = {}) => ({ membershipRevision: 0, taskCount: 0, taskRevSum: 0, assignmentCount: 0, assignmentRevSum: 0, ...over });

  it('is an opaque dotted string of five non-negative integers with a prefix', () => {
    expect(formatTaskVersion({ membershipRevision: 3, taskCount: 4, taskRevSum: 9, assignmentCount: 2, assignmentRevSum: 5 })).toBe('2.3.4.9.2.5');
    expect(formatTaskVersion(parts())).toBe('2.0.0.0.0.0');
  });

  it('refuses anything that is not a non-negative safe integer, in each of the five places', () => {
    for (const bad of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      for (const key of ['membershipRevision', 'taskCount', 'taskRevSum', 'assignmentCount', 'assignmentRevSum'] as const) {
        expect(() => formatTaskVersion(parts({ [key]: bad }))).toThrow();
      }
    }
  });

  it('strictly grows with every committed write (task or assignment), so two different states never share a token', () => {
    // model: a create adds 1 to a count; any other write adds 1 to exactly one rev of that collection
    const state = { taskCount: 0, taskRevSum: 0, assignmentCount: 0, assignmentRevSum: 0 };
    const seen = new Set<string>();
    const ops = ['create', 'edit', 'edit', 'close', 'create', 'assign', 'assign-again-after-unassign', 'status', 'delete', 'restore', 'edit', 'assign', 'create'];
    for (const op of ops) {
      if (op === 'create') state.taskCount += 1;
      else if (op === 'assign') state.assignmentCount += 1;
      else if (['assign-again-after-unassign', 'status'].includes(op)) state.assignmentRevSum += 1;
      else state.taskRevSum += 1;
      const token = formatTaskVersion(parts(state));
      expect(seen.has(token)).toBe(false);
      seen.add(token);
    }
  });
});

describe('assignment rules', () => {
  it('assign and unassign: any member; status: the assignee for their own row, an Owner for any row', () => {
    for (const actor of [owner, member, other]) expect(mayAssign(actor)).toBe(true);
    expect([mayChangeAssignmentStatus(member, 'm1'), mayChangeAssignmentStatus(member, 'm2'), mayChangeAssignmentStatus(other, 'm2')]).toEqual([true, false, true]);
    expect([mayChangeAssignmentStatus(owner, 'm1'), mayChangeAssignmentStatus(owner, 'zz')]).toEqual([true, true]);
  });

  it('there is no separate assignment action beyond task.assign and assignment.update-own (D4)', () => {
    expect(PROJECT_ACTIONS.filter((action) => /assign/.test(action)).sort()).toEqual(['assignment.update-own', 'task.assign']);
    for (const action of ['task.assign', 'assignment.update-own'] as const) expect(can({ role: 'member' }, action, { status: 'active' })).toBe(true);
    for (const action of ['task.assign', 'assignment.update-own'] as const) expect(can({ role: 'member' }, action, { status: 'archived' })).toBe(false);
  });
});

describe('validators', () => {
  const id = 'mutation-0001';
  it('create: exact keys, required id and title, strict', () => {
    expect(parseCreateTask({ mutationId: id, title: ' T ' })).toMatchObject({ ok: true, value: { mutationId: id, fields: { title: 'T' } } });
    expect(parseCreateTask({ mutationId: id, title: 'T', extra: 1 })).toEqual({ ok: false, message: 'Only mutationId, title, description, priority, tags, dueDate, dueTime can be sent' });
    expect(parseCreateTask(null)).toMatchObject({ ok: false });
    expect(parseCreateTask({ mutationId: id })).toEqual({ ok: false, message: 'title is required' });
  });

  it('create: null and "" for dueDate or dueTime mean none; a time still needs a date', () => {
    expect(parseCreateTask({ mutationId: id, title: 'T', dueDate: null, dueTime: null })).toMatchObject({ ok: true });
    expect(parseCreateTask({ mutationId: id, title: 'T', dueDate: '', dueTime: '' })).toMatchObject({ ok: true });
    expect(parseCreateTask({ mutationId: id, title: 'T', dueTime: '09:00' })).toEqual({ ok: false, message: 'dueTime requires a dueDate' });
  });

  it('update: at least one field; base only for changed, shared fields; clear flags', () => {
    expect(parseUpdateTask({ mutationId: id, dueDate: null })).toMatchObject({ ok: true, value: { fields: { clear: { dueDate: true } } } });
    expect(parseUpdateTask({ mutationId: id })).toMatchObject({ ok: false });
    const withBase = parseUpdateTask({ mutationId: id, title: 'N', tags: ['a'], base: { title: 'O', tags: ['b'] } });
    expect(withBase).toMatchObject({ ok: true, value: { base: { title: 'O', tags: ['b'] } } });
    expect(parseUpdateTask({ mutationId: id, title: 'N', base: { subtasks: [] } })).toMatchObject({ ok: false });
    expect(parseUpdateTask({ mutationId: id, title: 'N', base: { title: '   ' } })).toMatchObject({ ok: false });
    expect(parseUpdateTask({ mutationId: id, dueDate: null, base: { dueDate: null } })).toMatchObject({ ok: true, value: { base: { dueDate: null } } });
  });

  it('dueDate: only a real YYYY-MM-DD, stored at UTC midnight; base may also echo the canonical instant', () => {
    const day = (value: unknown) => parseCreateTask({ mutationId: id, title: 'T', dueDate: value });
    expect(day('2026-12-01')).toMatchObject({ ok: true, value: { fields: { dueDate: new Date('2026-12-01T00:00:00.000Z') } } });
    expect(day('2028-02-29')).toMatchObject({ ok: true });
    for (const bad of ['2027-02-29', '2026-00-10', '2026-12-32', '26-12-01', '2026-12-01T10:00:00Z', '2026-12-01T00:00:00.000Z', '2026-12-01 ', 20261201, true, []]) {
      expect([bad, day(bad)]).toEqual([bad, { ok: false, message: 'dueDate must be a calendar date in YYYY-MM-DD form' }]);
    }
    const base = (value: unknown) => parseUpdateTask({ mutationId: id, dueDate: '2026-12-09', base: { dueDate: value } });
    expect(base('2026-12-01T00:00:00.000Z')).toMatchObject({ ok: true, value: { base: { dueDate: new Date('2026-12-01T00:00:00.000Z') } } });
    expect(base('2026-12-01')).toMatchObject({ ok: true });
    expect(base('2026-12-01T05:00:00.000Z')).toMatchObject({ ok: false });
  });

  it('mutation-only bodies', () => {
    expect(parseMutationOnly({ mutationId: id })).toEqual({ ok: true, value: id });
    expect(parseMutationOnly({ mutationId: id, x: 1 })).toEqual({ ok: false, message: 'Only mutationId can be sent' });
    expect(parseMutationOnly([])).toMatchObject({ ok: false });
  });

  it('list query defaults to open and refuses combinations that make no sense', () => {
    expect(parseTaskListQuery({})).toMatchObject({ ok: true, value: { status: 'open' } });
    expect(parseTaskListQuery({ status: 'closed', limit: '500' })).toMatchObject({ ok: true, value: { pagination: { limit: 200 } } });
    expect(parseTaskListQuery({ status: ['open', 'closed'] })).toMatchObject({ ok: false });
    expect(parseTaskListQuery({ known: '1.0.0.0' })).toMatchObject({ ok: true, value: { known: '1.0.0.0' } });
  });
});

describe('assignment validators (P5b)', () => {
  it('PUT and DELETE take no body: nothing or {} is fine, anything else is 400', () => {
    for (const ok of [undefined, null, {}]) expect(parseNoBody(ok)).toEqual({ ok: true, value: null });
    for (const bad of [{ status: 'done' }, { userId: 'x' }, [], 'x', 0]) expect([bad, parseNoBody(bad)]).toEqual([bad, { ok: false, message: NO_BODY_MESSAGE }]);
  });

  it('PATCH takes exactly { status } with todo, doing or done', () => {
    for (const status of ['todo', 'doing', 'done']) expect(parseAssignmentStatus({ status })).toEqual({ ok: true, value: status });
    expect(parseAssignmentStatus({ status: 'done', userId: 'x' })).toEqual({ ok: false, message: 'Only status can be sent' });
    expect(parseAssignmentStatus({ status: 'doing', mutationId: 'abc12345' })).toEqual({ ok: false, message: 'Only status can be sent' });
    for (const bad of [{}, { status: 'finished' }, { status: 1 }, { status: null }]) expect(parseAssignmentStatus(bad)).toMatchObject({ ok: false });
    for (const bad of [undefined, null, [], 'done']) expect(parseAssignmentStatus(bad)).toEqual({ ok: false, message: 'Request body must be a JSON object.' });
  });
});
