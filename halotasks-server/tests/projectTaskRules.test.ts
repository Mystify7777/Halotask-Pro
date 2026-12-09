import { describe, expect, it } from 'vitest';
import { mayCloseTask, mayDeleteTask, mayEditTask, mayRestoreTask, maySeeDeletedTasks } from '../src/utils/projectTaskRules';
import { formatTaskVersion } from '../src/utils/projectTaskVersion';
import { parseCreateTask, parseMutationOnly, parseTaskListQuery, parseUpdateTask } from '../src/utils/projectTaskValidators';
import { can, PROJECT_ACTIONS } from '../src/utils/projectPermissions';

// P5a: the pure parts. Rules (Q6, D5.2, C1a), the version token (R2) and the strict validators.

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
  it('is an opaque dotted string of non-negative integers with a prefix', () => {
    expect(formatTaskVersion({ membershipRevision: 3, count: 4, revSum: 9 })).toBe('1.3.4.9');
    expect(formatTaskVersion({ membershipRevision: 0, count: 0, revSum: 0 })).toBe('1.0.0.0');
  });

  it('refuses anything that is not a non-negative safe integer', () => {
    for (const bad of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => formatTaskVersion({ membershipRevision: bad, count: 0, revSum: 0 })).toThrow();
      expect(() => formatTaskVersion({ membershipRevision: 0, count: bad, revSum: 0 })).toThrow();
      expect(() => formatTaskVersion({ membershipRevision: 0, count: 0, revSum: bad })).toThrow();
    }
  });

  it('(count, revSum) strictly grows with every committed write, so two different states never share a token', () => {
    // model: a create adds 1 to count; any other write adds 1 to exactly one rev
    let count = 0;
    let revSum = 0;
    const seen = new Set<string>();
    const ops = ['create', 'edit', 'edit', 'close', 'create', 'delete', 'restore', 'edit', 'create'];
    for (const op of ops) {
      if (op === 'create') count += 1;
      else revSum += 1;
      const token = formatTaskVersion({ membershipRevision: 0, count, revSum });
      expect(seen.has(token)).toBe(false);
      seen.add(token);
    }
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
