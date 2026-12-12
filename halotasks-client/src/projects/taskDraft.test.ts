import 'fake-indexeddb/auto';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { newMutationId, useIntentId } from './mutationId';
import { MUTATION_ID_PATTERN } from './taskWriteResponses';
import { createBody, draftOf, draftProblem, EMPTY_DRAFT, parseTags, showValue, updateBody, type TaskDraft } from './taskDraft';
import { resetAuth, signIn, signOut } from './testSupport';
import { makeTask, UID_A } from './testTasks';

const draft = (over: Partial<TaskDraft> = {}): TaskDraft => ({ ...EMPTY_DRAFT, title: 'Plan', ...over });

describe('tags', () => {
  it('are split on commas, trimmed, deduplicated and kept in order', () => {
    expect(parseTags(' a, b ,,c , a')).toEqual(['a', 'b', 'c']);
    expect(parseTags('')).toEqual([]);
    expect(parseTags(' , ,')).toEqual([]);
  });
});

describe('what is wrong with a draft', () => {
  it('is nothing for a valid one', () => {
    expect(draftProblem(draft())).toBeNull();
    expect(draftProblem(draft({ dueDate: '2028-02-29', dueTime: '23:59', tags: 'a, b' }))).toBeNull();
  });
  it.each([
    ['no title', { title: '   ' }],
    ['a title over 200', { title: 'x'.repeat(201) }],
    ['a description over 2000', { description: 'x'.repeat(2001) }],
    ['more than 20 tags', { tags: Array.from({ length: 21 }, (_, i) => `t${i}`).join(',') }],
    ['a tag over 50', { tags: 'x'.repeat(51) }],
    ['a day that does not exist', { dueDate: '2026-02-30' }],
    ['a day in the wrong form', { dueDate: '24/12/2026' }],
    ['a time that does not exist', { dueDate: '2026-12-24', dueTime: '24:00' }],
    ['a time without a day', { dueTime: '10:00' }],
  ])('says so for %s', (_name, over) => {
    expect(draftProblem(draft(over))).not.toBeNull();
  });
  it('counts the trimmed title, so 200 characters plus spaces is fine', () => {
    expect(draftProblem(draft({ title: ` ${'x'.repeat(200)} ` }))).toBeNull();
  });
});

describe('the create request', () => {
  it('carries the title and priority, and only the other fields that were set', () => {
    expect(createBody(draft(), 'id1')).toEqual({ mutationId: 'id1', title: 'Plan', priority: 'medium' });
    expect(createBody(draft({ description: ' why ', tags: 'a, b', dueDate: '2026-12-24', dueTime: '17:30', priority: 'high' }), 'id1')).toEqual({
      mutationId: 'id1', title: 'Plan', description: 'why', priority: 'high', tags: ['a', 'b'], dueDate: '2026-12-24', dueTime: '17:30',
    });
  });
  it('never sends a time without a day', () => {
    expect(createBody(draft({ dueTime: '17:30' }), 'id1')).not.toHaveProperty('dueTime');
  });
  it('only the keys the server accepts', () => {
    const keys = Object.keys(createBody(draft({ description: 'd', tags: 'a', dueDate: '2026-12-24', dueTime: '17:30' }), 'i'));
    expect(keys.every((k) => ['mutationId', 'title', 'description', 'priority', 'tags', 'dueDate', 'dueTime'].includes(k))).toBe(true);
  });
});

describe('the edit request', () => {
  const task = makeTask({ title: 'Old', description: 'was', priority: 'low', tags: ['x'], dueDate: '2026-12-24T00:00:00.000Z', dueTime: '09:00' });
  it('is null when nothing changed', () => {
    expect(updateBody(task, draftOf(task), 'id1')).toBeNull();
    expect(updateBody(task, { ...draftOf(task), title: '  Old  ' }, 'id1')).toBeNull();
  });
  it('carries only the changed fields, each with the value it began from as `base`', () => {
    expect(updateBody(task, { ...draftOf(task), title: 'New', tags: 'x, y' }, 'id1')).toEqual({
      mutationId: 'id1', title: 'New', tags: ['x', 'y'], base: { title: 'Old', tags: ['x'] },
    });
  });
  it('a changed day and time are sent as days and clock strings, with the old ones as base', () => {
    expect(updateBody(task, { ...draftOf(task), dueDate: '2026-12-25', dueTime: '10:30' }, 'i')).toEqual({
      mutationId: 'i', dueDate: '2026-12-25', dueTime: '10:30', base: { dueDate: '2026-12-24', dueTime: '09:00' },
    });
  });
  it('clearing the day clears the time too (null), and the base says what they were', () => {
    expect(updateBody(task, { ...draftOf(task), dueDate: '', dueTime: '09:00' }, 'i')).toEqual({
      mutationId: 'i', dueDate: null, dueTime: null, base: { dueDate: '2026-12-24', dueTime: '09:00' },
    });
  });
  it('a task with no day or time has null as its base', () => {
    const bare = makeTask();
    expect(updateBody(bare, { ...draftOf(bare), dueDate: '2026-12-24', dueTime: '08:00' }, 'i')).toEqual({
      mutationId: 'i', dueDate: '2026-12-24', dueTime: '08:00', base: { dueDate: null, dueTime: null },
    });
  });
  it('clearing the tags sends an empty list with the old list as base', () => {
    expect(updateBody(task, { ...draftOf(task), tags: '' }, 'i')).toEqual({ mutationId: 'i', tags: [], base: { tags: ['x'] } });
  });
  it('every base key is also a changed field (the server refuses a base for a field that is not sent)', () => {
    const body = updateBody(task, { ...draftOf(task), title: 'N', description: 'd', priority: 'high', tags: 'q', dueDate: '2027-01-01', dueTime: '' }, 'i')!;
    for (const key of Object.keys(body.base!)) expect(body).toHaveProperty(key);
  });
});

describe('showing a conflicting value', () => {
  it('as entered', () => {
    expect(showValue('dueDate', '2026-12-24T00:00:00.000Z')).toBe('2026-12-24');
    expect(showValue('dueTime', '17:30')).toBe('17:30');
    expect(showValue('tags', ['a', 'b'])).toBe('a, b');
    expect(showValue('tags', [])).toBe('(none)');
    expect(showValue('dueDate', null)).toBe('(none)');
    expect(showValue('title', 'T')).toBe('T');
  });
});

describe('mutation ids', () => {
  it('fit the server pattern and are not repeated', () => {
    const ids = new Set(Array.from({ length: 200 }, newMutationId));
    expect(ids.size).toBe(200);
    for (const id of ids) expect(MUTATION_ID_PATTERN.test(id)).toBe(true);
  });

  describe('of one intended change', () => {
    beforeEach(() => { resetAuth(); signIn('a'); });
    it('the same change keeps its id, another change gets a new one, and a settled one is forgotten', () => {
      const { result } = renderHook(() => useIntentId());
      const first = result.current.idFor('k1');
      expect(result.current.idFor('k1')).toBe(first);
      const other = result.current.idFor('k2');
      expect(other).not.toBe(first);
      expect(result.current.idFor('k1')).not.toBe(first); // k2 replaced it: only the latest change is held
      const again = result.current.idFor('k1');
      result.current.release();
      expect(result.current.idFor('k1')).not.toBe(again);
    });
    it('is never reused under another session', () => {
      const { result } = renderHook(() => useIntentId());
      const first = result.current.idFor('k1');
      signOut();
      signIn('b');
      expect(result.current.idFor('k1')).not.toBe(first);
    });
  });
  it('the author id used in fixtures is a valid task user id', () => {
    expect(UID_A).toMatch(/^[a-f0-9]{24}$/);
  });
});
