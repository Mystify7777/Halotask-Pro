import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeTask } from '../test/taskFactory';
import { mountTasks } from '../test/dashboardTasksHarness';

vi.mock('../offline/history', () => ({ updateTodaySnapshot: vi.fn(async () => undefined) }));

// Issue #81 — the hook owns the tag text for the create and edit forms. Adding or removing a tag must not touch it; the text
// is cleared by the tag box itself when the typed tag is committed.

describe('tag text in the dashboard hook (#81)', () => {
  it('create form: adding and removing tags leaves the typed text alone', async () => {
    const m = await mountTasks([], true);
    act(() => m.result.current.hook.setCreateTagInput('half typed'));
    act(() => { m.result.current.hook.addCreateTag('work'); });
    expect(m.result.current.hook.createTagInput).toBe('half typed');
    act(() => m.result.current.hook.removeCreateTag('work'));
    expect(m.result.current.hook.createTagInput).toBe('half typed');
  });

  it('edit form: adding and removing tags leaves the typed text alone', async () => {
    const task = makeTask({ _id: 't1', tags: ['health'] });
    const m = await mountTasks([task], true);
    act(() => m.result.current.hook.handleStartEditing(task));
    act(() => m.result.current.hook.setEditState((s) => (s ? { ...s, tagInput: 'half typed' } : s)));
    act(() => { m.result.current.hook.addEditTag('work'); });
    expect(m.result.current.hook.editState?.tags).toEqual(['health', 'work']);
    expect(m.result.current.hook.editState?.tagInput).toBe('half typed');
    act(() => m.result.current.hook.removeEditTag('health'));
    expect(m.result.current.hook.editState?.tags).toEqual(['work']);
    expect(m.result.current.hook.editState?.tagInput).toBe('half typed');
  });
});
