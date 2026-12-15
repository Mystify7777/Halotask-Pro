import { describe, expect, it } from 'vitest';
import { asMyWork, asWorkItem, isCanonicalDay, WORK_RESULT_CAP } from './myWorkReads';
import { day, makeWork, workAnswer, workId } from './testWork';

const ok = (work: unknown[], truncated: unknown = false, status = 200) => asMyWork({ status, data: { work, truncated } });

describe('a canonical day', () => {
  it.each(['2026-12-24T00:00:00.000Z', '2024-02-29T00:00:00.000Z', '2026-01-01T00:00:00.000Z'])('%s is one', (value) => {
    expect(isCanonicalDay(value)).toBe(true);
  });
  it.each([
    ['an instant that is not midnight', '2026-12-24T10:00:00.000Z'],
    ['a zone offset', '2026-12-24T00:00:00.000+05:30'],
    ['a local midnight in another zone', '2026-12-23T18:30:00.000Z'],
    ['a date with no time', '2026-12-24'],
    ['no milliseconds', '2026-12-24T00:00:00Z'],
    ['lower-case z', '2026-12-24T00:00:00.000z'],
    ['February 30', '2026-02-30T00:00:00.000Z'],
    ['February 29 of a common year', '2026-02-29T00:00:00.000Z'],
    ['month 13', '2026-13-01T00:00:00.000Z'],
    ['day 00', '2026-12-00T00:00:00.000Z'],
    ['padding', ' 2026-12-24T00:00:00.000Z'],
    ['a number', 1798070400000],
    ['an empty string', ''],
    ['null', null],
  ])('%s is not', (_name, value) => {
    expect(isCanonicalDay(value)).toBe(false);
  });
});

describe('one item', () => {
  it('is believed in exactly its shape, and nothing is added or kept beyond it', () => {
    const item = makeWork(1, { dueDate: day('2026-12-24'), dueTime: '17:30', priority: 'high', myStatus: 'doing' });
    expect(asWorkItem(item)).toEqual(item);
    expect(asWorkItem({ ...item, extra: 1 })).toBeNull();
    const { title: _title, ...without } = item;
    expect(asWorkItem(without)).toBeNull();
  });

  it.each([
    ['done', { myStatus: 'done' }],
    ['an unknown status', { myStatus: 'blocked' }],
    ['an unknown priority', { priority: 'urgent' }],
    ['a non-string title', { title: 5 }],
    ['a non-string project name', { projectName: null }],
    ['a short task id', { taskId: 'abc' }],
    ['a non-hex project id', { projectId: 'z'.repeat(24) }],
    ['a non-canonical day', { dueDate: '2026-12-24T10:00:00.000Z' }],
    ['a time that is not HH:mm', { dueDate: day('2026-12-24'), dueTime: '9:30' }],
    ['a time of 24:00', { dueDate: day('2026-12-24'), dueTime: '24:00' }],
    ['a numeric time', { dueDate: day('2026-12-24'), dueTime: 1730 }],
    ['a time with no day', { dueDate: null, dueTime: '09:00' }],
    ['an undefined day', { dueDate: undefined }],
    ['an undefined time', { dueTime: undefined }],
  ])('%s is not believed', (_name, change) => {
    expect(asWorkItem({ ...makeWork(1), ...change })).toBeNull();
  });

  it('a body that is not an object is not an item', () => {
    for (const value of [null, undefined, 'x', 3, [], [makeWork(1)]]) expect(asWorkItem(value)).toBeNull();
  });
});

describe('the answer', () => {
  it('an empty answer, a full one and a truncated one', () => {
    expect(ok([])).toEqual({ work: [], truncated: false });
    expect(ok([makeWork(1)], true)?.truncated).toBe(true);
    const full = Array.from({ length: WORK_RESULT_CAP }, (_v, i) => makeWork(i + 1));
    expect(ok(full)?.work).toHaveLength(WORK_RESULT_CAP);
    expect(ok([...full, makeWork(999)])).toBeNull();
  });

  it('only a 200 is believed, with exactly work and truncated', () => {
    expect(ok([], false, 201)).toBeNull();
    expect(asMyWork({ status: 200, data: { work: [] } })).toBeNull();
    expect(asMyWork({ status: 200, data: { work: [], truncated: false, total: 3 } })).toBeNull();
    expect(asMyWork({ status: 200, data: [] })).toBeNull();
    expect(asMyWork({ status: 200, data: null })).toBeNull();
    expect(asMyWork({ status: 200, data: { work: {}, truncated: false } })).toBeNull();
    expect(ok([], 'false')).toBeNull();
    expect(ok([], 0)).toBeNull();
  });

  it('one bad item makes the whole answer unbelieved', () => {
    expect(ok([makeWork(1), { ...makeWork(2), myStatus: 'done' }])).toBeNull();
  });

  it('a task twice is not believed', () => {
    expect(ok([makeWork(1), makeWork(1)])).toBeNull();
  });

  it('the order the server promises: dated before undated, the day, timed before date-only, the time', () => {
    const d1 = makeWork(1, { dueDate: day('2026-12-10') });
    const d2 = makeWork(2, { dueDate: day('2026-12-11'), dueTime: '08:00' });
    const d3 = makeWork(3, { dueDate: day('2026-12-11'), dueTime: '09:30' });
    const d4 = makeWork(4, { dueDate: day('2026-12-11') });
    const u = makeWork(5);
    expect(ok([d1, d2, d3, d4, u])?.work.map((i) => i.taskId)).toEqual([1, 2, 3, 4, 5].map(workId));
    expect(ok([u, d1])).toBeNull(); // undated first
    expect(ok([d2, d1])).toBeNull(); // a later day first
    expect(ok([d4, d2])).toBeNull(); // date-only before timed
    expect(ok([d3, d2])).toBeNull(); // a later time first
    // the same day and time (or both date-only, both undated) may come in any order the server's tiebreak gives
    expect(ok([makeWork(1, { dueDate: day('2026-12-11') }), makeWork(2, { dueDate: day('2026-12-11') })])).not.toBeNull();
    expect(ok([makeWork(2), makeWork(1)])).not.toBeNull();
  });

  it('the fixture answer helper is the contract shape', () => {
    expect(asMyWork(workAnswer([makeWork(1)]))).toEqual({ work: [makeWork(1)], truncated: false });
  });
});
