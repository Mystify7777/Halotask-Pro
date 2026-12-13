import { describe, expect, it } from 'vitest';
import { ACTIVITY_TYPES, asActivityEntry, asActivityPage, DATA_KEYS } from './projectActivityReads';
import { feedAnswer, makeEntry, PERSON_A, run } from './testActivity';

const page = (data: unknown, status = 200, limit = 30) => asActivityPage({ status, data }, limit);
const body = (activity: unknown[], nextCursor: unknown = null) => ({ activity, nextCursor });

describe('a page is believed only in its exact shape', () => {
  it('every type with its own data is accepted', () => {
    for (const type of ACTIVITY_TYPES) expect(asActivityEntry(makeEntry(1, type))).toEqual(makeEntry(1, type));
    expect(Object.keys(DATA_KEYS).sort()).toEqual([...ACTIVITY_TYPES].sort());
  });
  it('an empty page and a page with a cursor', () => {
    expect(page(body([]))).toEqual({ entries: [], nextCursor: null });
    expect(page(feedAnswer(run(5, 3), 'abc_-9').data)?.nextCursor).toBe('abc_-9');
  });
  it('a target and a former member (empty name) are accepted', () => {
    const entry = makeEntry(1, 'task.assigned', { target: { id: 'b'.repeat(24), name: '' }, actor: { ...PERSON_A, name: '' } });
    expect(page(body([entry]))?.entries[0]).toEqual(entry);
  });

  it.each<[string, () => unknown]>([
    ['not 200', () => page(body([]), 201)],
    ['not an object', () => page([])],
    ['an extra key on the page', () => page({ ...body([]), more: true })],
    ['a missing key', () => page({ activity: [] })],
    ['activity not an array', () => page(body({} as never))],
    ['more entries than asked for', () => page(body(run(4, 1)), 200, 3)],
    ['an extra key on an entry', () => page(body([{ ...makeEntry(1), email: 'x@y.z' }]))],
    ['a missing key on an entry', () => page(body([{ ...makeEntry(1), actor: undefined }]))],
    ['an unknown type', () => page(body([{ ...makeEntry(1), type: 'task.exploded' }]))],
    ['a bad id', () => page(body([{ ...makeEntry(1), id: 'nope' }]))],
    ['a date that is not an ISO instant', () => page(body([{ ...makeEntry(1), at: '2026-12-01' }]))],
    ['an impossible date', () => page(body([{ ...makeEntry(1), at: '2026-02-30T00:00:00.000Z' }]))],
    ['an actor with an extra key', () => page(body([{ ...makeEntry(1), actor: { ...PERSON_A, email: 'a@b.c' } }]))],
    ['an actor with a bad id', () => page(body([{ ...makeEntry(1), actor: { id: 'x', name: 'A' } }]))],
    ['a target that is not a person', () => page(body([{ ...makeEntry(1), target: 'bob' }]))],
    ['a task entry without a taskId', () => page(body([{ ...makeEntry(1, 'task.closed'), taskId: undefined }].map((e) => { delete (e as Record<string, unknown>).taskId; return e; })))],
    ['a project entry with a taskId', () => page(body([{ ...makeEntry(1, 'project.archived'), taskId: 'c'.repeat(24) }]))],
    ['data with an extra key', () => page(body([{ ...makeEntry(1, 'task.created'), data: { title: 'x', description: 'secret' } }]))],
    ['data with a missing key', () => page(body([{ ...makeEntry(1, 'task.created'), data: {} }]))],
    ['data that is not an object', () => page(body([{ ...makeEntry(1, 'project.archived'), data: null }]))],
    ['fields that are not strings', () => page(body([{ ...makeEntry(1, 'task.edited'), data: { title: 't', fields: [1] } }]))],
    ['an unknown status', () => page(body([{ ...makeEntry(1, 'assignment.status'), data: { title: 't', status: 'blocked' } }]))],
    ['the same id twice', () => page(body([makeEntry(2), { ...makeEntry(1), id: makeEntry(2).id }]))],
    ['entries oldest first', () => page(body([makeEntry(1), makeEntry(2)]))],
    ['a cursor that is not text', () => page(body(run(2, 1), 7))],
    ['a cursor with other characters', () => page(body(run(2, 1), 'a b'))],
    ['an empty cursor', () => page(body(run(2, 1), ''))],
    ['a cursor on an empty page', () => page(body([], 'abc'))],
  ])('not believed: %s', (_name, make) => {
    expect(make()).toBeNull();
  });

  it('the same time is ordered by id, larger first', () => {
    const at = '2026-12-01T00:00:00.000Z';
    const hi = makeEntry(2, 'task.created', { at });
    const lo = makeEntry(1, 'task.created', { at });
    expect(page(body([hi, lo]))).not.toBeNull();
    expect(page(body([lo, hi]))).toBeNull();
  });
});
