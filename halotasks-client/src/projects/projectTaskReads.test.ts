import { describe, expect, it } from 'vitest';
import { asClosedPage, asOpenTaskList, asTask, isUnchanged, isVersion } from './projectTaskReads';
import { closedAnswer, makeAssignee, makeClosed, makeTask, openAnswer, taskId, UID_A, UID_B } from './testTasks';
import { PID } from './testSupport';

const open = (task: unknown) => asTask(task, PID, 'open');
const bad = (over: Record<string, unknown>) => ({ ...makeTask(), ...over });

describe('one task', () => {
  it('a valid open task, with and without a due day, time and assignees', () => {
    expect(open(makeTask())).toEqual(makeTask());
    const full = makeTask({ dueDate: '2026-12-24T00:00:00.000Z', dueTime: '17:30', tags: ['a'], assignees: [makeAssignee({ status: 'done', doneAt: '2026-11-05T00:00:00.000Z' }), makeAssignee({ userId: UID_B })] });
    expect(open(full)).toEqual(full);
  });
  it('a valid closed task is closed-only', () => {
    expect(asTask(makeClosed(), PID, 'closed')).toEqual(makeClosed());
    expect(asTask(makeClosed(), PID, 'open')).toBeNull();
    expect(asTask(makeTask(), PID, 'closed')).toBeNull();
  });
  it.each([
    ['an extra key', { extra: 1 }],
    ['a task of another project', { projectId: 'c'.repeat(24) }],
    ['a bad id', { id: 'xyz' }],
    ['an empty title', { title: '' }],
    ['a title that is too long', { title: 'x'.repeat(201) }],
    ['an unknown priority', { priority: 'urgent' }],
    ['tags that are not strings', { tags: [1] }],
    ['too many tags', { tags: Array.from({ length: 21 }, (_, i) => `t${i}`) }],
    ['a due date with a time in it', { dueDate: '2026-12-24T10:00:00.000Z' }],
    ['a plain due date', { dueDate: '2026-12-24' }],
    ['an impossible due date', { dueDate: '2026-02-30T00:00:00.000Z' }],
    ['a due time without a due day', { dueTime: '17:30' }],
    ['a due time with seconds', { dueDate: '2026-12-24T00:00:00.000Z', dueTime: '17:30:00' }],
    ['a due time of 24:00', { dueDate: '2026-12-24T00:00:00.000Z', dueTime: '24:00' }],
    ['a deleted task in a live list', { deletedAt: '2026-11-04T00:00:00.000Z', deletedBy: UID_A }],
    ['an open task that says it was closed', { closedAt: '2026-11-04T00:00:00.000Z', closedBy: UID_A }],
    ['an unknown status', { status: 'archived' }],
    ['assignees that are not a list', { assignees: null }],
    ['an assignee with an extra key', { assignees: [{ ...makeAssignee(), x: 1 }] }],
    ['an assignee with an unknown status', { assignees: [{ ...makeAssignee(), status: 'blocked' }] }],
    ['a done assignee without doneAt', { assignees: [makeAssignee({ status: 'done' })] }],
    ['a todo assignee with doneAt', { assignees: [makeAssignee({ doneAt: '2026-11-05T00:00:00.000Z' })] }],
    ['the same assignee twice', { assignees: [makeAssignee(), makeAssignee()] }],
    ['more than 20 assignees', { assignees: Array.from({ length: 21 }, (_, i) => makeAssignee({ userId: taskId(i + 1) })) }],
  ])('is not believed: %s', (_name, over) => {
    expect(open(bad(over))).toBeNull();
  });
  it('is not believed with a key missing, or when it is not an object', () => {
    const { tags: _tags, ...rest } = makeTask();
    expect(open(rest)).toBeNull();
    expect(open(null)).toBeNull();
    expect(open([])).toBeNull();
    expect(open('task')).toBeNull();
  });
});

describe('the open list', () => {
  it('is believed in its exact shape', () => {
    expect(asOpenTaskList(openAnswer([makeTask(), makeTask({ id: taskId(2) })], '2.3.2.0.0.0'), PID)).toEqual({ tasks: [makeTask(), makeTask({ id: taskId(2) })], version: '2.3.2.0.0.0' });
    expect(asOpenTaskList(openAnswer([]), PID)).toEqual({ tasks: [], version: '2.1.1.0.0.0' });
  });
  it.each([
    ['another status', { status: 201, data: openAnswer([]).data }],
    ['no version', { status: 200, data: { tasks: [] } }],
    ['a version that is not text', { status: 200, data: { tasks: [], version: 5 } }],
    ['a version with spaces', { status: 200, data: { tasks: [], version: 'a b' } }],
    ['a version that is too long', { status: 200, data: { tasks: [], version: 'a'.repeat(65) } }],
    ['an extra key', { status: 200, data: { tasks: [], version: 'v', page: 1 } }],
    ['the unchanged answer', { status: 200, data: { unchanged: true, version: 'v' } }],
    ['tasks that are not a list', { status: 200, data: { tasks: {}, version: 'v' } }],
    ['one bad task', { status: 200, data: { tasks: [makeTask(), { nope: 1 }], version: 'v' } }],
    ['a closed task', { status: 200, data: { tasks: [makeClosed()], version: 'v' } }],
    ['a task id twice', { status: 200, data: { tasks: [makeTask(), makeTask()], version: 'v' } }],
    ['more than 500 tasks', { status: 200, data: { tasks: Array.from({ length: 501 }, (_, i) => makeTask({ id: taskId(i + 1) })), version: 'v' } }],
    ['a string', { status: 200, data: 'tasks' }],
    ['nothing', { status: 200, data: undefined }],
  ])('is not believed: %s', (_name, answer) => {
    expect(asOpenTaskList(answer, PID)).toBeNull();
  });
  it('accepts exactly 500 tasks', () => {
    const tasks = Array.from({ length: 500 }, (_, i) => makeTask({ id: taskId(i + 1) }));
    expect(asOpenTaskList(openAnswer(tasks), PID)?.tasks).toHaveLength(500);
  });
  it('a version is opaque: any token of the pinned character set is kept as it is', () => {
    expect(isVersion('2.1.1.0.0.0')).toBe(true);
    expect(isVersion('abc')).toBe(true);
    expect(isVersion('')).toBe(false);
    expect(asOpenTaskList(openAnswer([], 'zzz.999'), PID)?.version).toBe('zzz.999');
  });
});

describe('"unchanged"', () => {
  it('only exactly {unchanged: true, version} with the version that was sent', () => {
    expect(isUnchanged({ status: 200, data: { unchanged: true, version: 'v1' } }, 'v1')).toBe(true);
    expect(isUnchanged({ status: 200, data: { unchanged: true, version: 'v2' } }, 'v1')).toBe(false);
    expect(isUnchanged({ status: 200, data: { unchanged: true } }, 'v1')).toBe(false);
    expect(isUnchanged({ status: 200, data: { unchanged: 'true', version: 'v1' } }, 'v1')).toBe(false);
    expect(isUnchanged({ status: 200, data: { unchanged: true, version: 'v1', tasks: [] } }, 'v1')).toBe(false);
    expect(isUnchanged({ status: 204, data: { unchanged: true, version: 'v1' } }, 'v1')).toBe(false);
  });
});

describe('a closed page', () => {
  it('is believed in its exact shape', () => {
    expect(asClosedPage(closedAnswer([makeClosed()], 1, 3, true), PID, 1)).toEqual({ tasks: [makeClosed()], page: 1, limit: 200, total: 3, hasMore: true });
    expect(asClosedPage(closedAnswer([], 1, 0), PID, 1)?.tasks).toEqual([]);
  });
  it.each([
    ['another page than asked', closedAnswer([makeClosed()], 2)],
    ['an extra key', { status: 200, data: { ...closedAnswer([]).data, version: 'v' } }],
    ['an open task', closedAnswer([makeTask()])],
    ['a limit over the cap', closedAnswer([], 1, 0, false, 201)],
    ['a limit of 0', closedAnswer([], 1, 0, false, 0)],
    ['more tasks than the limit', closedAnswer([makeClosed(), makeClosed({ id: taskId(2) })], 1, 2, false, 1)],
    ['a negative total', closedAnswer([], 1, -1)],
    ['a hasMore that is not a boolean', { status: 200, data: { ...closedAnswer([]).data, hasMore: 'no' } }],
    ['a task twice', closedAnswer([makeClosed(), makeClosed()])],
    ['an open list answer', openAnswer([])],
  ])('is not believed: %s', (_name, answer) => {
    expect(asClosedPage(answer as { status: number; data: unknown }, PID, 1)).toBeNull();
  });
});
