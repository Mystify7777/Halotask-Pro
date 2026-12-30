import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';

// Assignments (P5e) through the real page, hooks, operations, parsers, cache and auth store; only the HTTP service is replaced.
// Not proven here: the real server (the contract replay is projectAssignments.contract.test.ts) or a real browser (see the change notes).
const svc = vi.hoisted(() => ({
  tasksOpen: vi.fn(), tasksKnown: vi.fn(), tasksClosed: vi.fn(), members: vi.fn(), get: vi.fn(), list: vi.fn(),
  taskCreate: vi.fn(), taskUpdate: vi.fn(), taskClose: vi.fn(), taskReopen: vi.fn(), taskDelete: vi.fn(), taskAnswer: vi.fn(), tasksOpenBound: vi.fn(),
  assignmentPut: vi.fn(), assignmentDelete: vi.fn(), assignmentStatus: vi.fn(),
}));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectTasksPage, { everyoneDone } from './ProjectTasksPage';
import { clearProjectCache, projectKeys, writeProjectCache } from './projectCache';
import { ASSIGNEE_LIMIT_REACHED, ASSIGNEE_NOT_A_MEMBER, ASSIGNEE_NOT_FOUND } from './assignmentResponses';
import { makeMember, makeProject, networkError, PID, resetAuth, setOnline, settle, signIn } from './testSupport';
import { closedAnswer, makeAssignee, makeClosed, makeTask, openAnswer, taskId, UID_A, UID_B } from './testTasks';

const CY = 'c3'.repeat(12);
const DONE_AT = '2026-11-05T10:00:00.000Z';
const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/projects/${PID}/tasks`]}>
      <Routes>
        <Route path="/projects/:projectId/tasks" element={<ProjectTasksPage />} />
      </Routes>
    </MemoryRouter>,
  );
const answered = (status: number, data: unknown) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, undefined, { status, data, statusText: '', headers: {}, config: {} as never });
const deferred = () => {
  let resolve: (value: unknown) => void = () => undefined;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};
// The card actions are behind each card's "…" button, as a person would use them: choosing one opens that menu first.
const MENU_ITEM = /^(Edit|Close|Reopen|Delete) (.+)$/;
const openActions = (name: string) => {
  const match = MENU_ITEM.exec(name);
  if (!match || screen.queryByRole('button', { name })) return;
  const trigger = screen.queryByRole('button', { name: `Actions for ${match[2]}` });
  if (trigger && trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
};
const click = (name: string | RegExp) => {
  if (typeof name === 'string') openActions(name);
  fireEvent.click(screen.getByRole('button', { name }));
};
/** A card action as a button, with its menu opened first. */
const actionButton = (name: string) => { openActions(name); return screen.getByRole('button', { name }) as HTMLButtonElement; };
/** Assignment controls are behind each card's Manage / Assign… button. */
const manage = (title = 'Write plan') => {
  const toggle = screen.getByRole('button', { name: `Manage assignees of ${title}` });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
};
const noAssignControls = (title = 'Write plan') => {
  expect(screen.queryByRole('button', { name: `Manage assignees of ${title}` })).toBeNull();
  expect(screen.queryByLabelText(`Assign someone to ${title}`)).toBeNull();
  expect(screen.queryByRole('button', { name: /^Unassign/ })).toBeNull();
  expect(screen.queryByLabelText(/^Status of/)).toBeNull();
};
const choose = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const disabled = (name: string | RegExp) => {
  if (typeof name === 'string') openActions(name);
  return (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
};
const withTask = (over = {}) => makeTask({ id: taskId(1), title: 'Write plan', createdBy: UID_A, ...over });
const doneRow = (userId: string) => makeAssignee({ userId, status: 'done', doneAt: DONE_AT });

let tasks = [withTask()];
beforeEach(async () => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  tasks = [withTask()];
  svc.tasksOpen.mockImplementation(async () => openAnswer(tasks, 'v1'));
  svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'v1' } });
  svc.members.mockResolvedValue([makeMember({ userId: UID_A, name: 'Ada' }), makeMember({ userId: UID_B, name: 'Bob', role: 'member' }), makeMember({ userId: CY, name: 'Cy', role: 'member' })]);
  svc.get.mockResolvedValue(makeProject({ role: 'member' }));
  svc.tasksClosed.mockResolvedValue(closedAnswer([]));
  setOnline(true);
  resetAuth();
  signIn(UID_A);
  await clearProjectCache();
  await settle();
});
const open = async (list = tasks) => {
  tasks = list;
  renderPage();
  await screen.findByText('Write plan');
  await screen.findByRole('button', { name: 'Manage assignees of Write plan' });
  manage();
  await screen.findByLabelText('Assign someone to Write plan');
};
const optionNames = (label: string) => Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((o) => o.text);

describe('assigning', () => {
  it('offers the members who are not assigned yet, sends PUT for the chosen one and says so', async () => {
    svc.assignmentPut.mockImplementation(async () => ({ status: 200, data: { task: withTask({ assignees: [makeAssignee({ userId: UID_B })] }) } }));
    await open([withTask({ assignees: [makeAssignee({ userId: CY })] })]);
    expect(optionNames('Assign someone to Write plan')).toEqual(['Assign someone…', 'Ada', 'Bob']);
    expect(disabled('Assign to Write plan')).toBe(true); // nobody chosen
    choose('Assign someone to Write plan', UID_B);
    click('Assign to Write plan');
    expect(await screen.findByText('Assigned.')).toBeTruthy();
    expect(svc.assignmentPut).toHaveBeenCalledTimes(1);
    expect(svc.assignmentPut.mock.calls[0].slice(0, 3)).toEqual([PID, taskId(1), UID_B]);
    await waitFor(() => expect(svc.tasksOpen.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('when everyone is assigned there is nobody left to choose', async () => {
    await open([withTask({ assignees: [makeAssignee({ userId: UID_A }), makeAssignee({ userId: UID_B }), makeAssignee({ userId: CY })] })]);
    expect((screen.getByLabelText('Assign someone to Write plan') as HTMLSelectElement).disabled).toBe(true);
    expect(optionNames('Assign someone to Write plan')).toEqual(['Everyone is assigned']);
  });

  it('a second click while the first is out sends nothing more', async () => {
    const pending = deferred();
    svc.assignmentPut.mockReturnValue(pending.promise);
    await open();
    choose('Assign someone to Write plan', UID_B);
    click('Assign to Write plan');
    expect(disabled('Assign to Write plan')).toBe(true);
    expect(svc.assignmentPut).toHaveBeenCalledTimes(1);
    pending.resolve({ status: 200, data: { task: withTask({ assignees: [makeAssignee({ userId: UID_B })] }) } });
    await screen.findByText('Assigned.');
  });
});

describe('a choice made in the picker', () => {
  it('cannot be sent while another write is out', async () => {
    const pending = deferred();
    svc.taskClose.mockReturnValue(pending.promise);
    await open();
    choose('Assign someone to Write plan', UID_B);
    expect(disabled('Assign to Write plan')).toBe(false);
    click('Close Write plan');
    expect(disabled('Assign to Write plan')).toBe(true);
    expect(svc.assignmentPut).not.toHaveBeenCalled();
    pending.resolve({ status: 200, data: { task: makeClosed({ id: taskId(1), title: 'Write plan' }) } });
    await screen.findByText('Task closed.');
  });

  it('is dropped when that person has become assigned in the meantime (another member did it)', async () => {
    await open();
    choose('Assign someone to Write plan', UID_B);
    expect(disabled('Assign to Write plan')).toBe(false);
    tasks = [withTask({ assignees: [makeAssignee({ userId: UID_B })] })];
    svc.tasksKnown.mockResolvedValue(openAnswer(tasks, 'v2'));
    svc.tasksOpen.mockImplementation(async () => openAnswer(tasks, 'v2'));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
    await screen.findByLabelText('Status of Ada on Write plan').catch(() => undefined);
    await waitFor(() => expect(screen.getByText(/Bob/)).toBeTruthy());
    expect(disabled('Assign to Write plan')).toBe(true);
    expect(optionNames('Assign someone to Write plan')).not.toContain('Bob');
  });
});

describe('unassigning', () => {
  it('sends DELETE for that person and says so', async () => {
    svc.assignmentDelete.mockResolvedValue({ status: 200, data: { task: withTask() } });
    await open([withTask({ assignees: [makeAssignee({ userId: UID_B })] })]);
    click('Unassign Bob from Write plan');
    expect(await screen.findByText('Unassigned.')).toBeTruthy();
    expect(svc.assignmentDelete.mock.calls[0].slice(0, 3)).toEqual([PID, taskId(1), UID_B]);
  });
  it('a former member (not in the members list) can still be unassigned', async () => {
    svc.assignmentDelete.mockResolvedValue({ status: 200, data: { task: withTask() } });
    await open([withTask({ assignees: [makeAssignee({ userId: 'f'.repeat(24) })] })]);
    expect(screen.getByText(/Former member/)).toBeTruthy();
    click('Unassign Former member from Write plan');
    await screen.findByText('Unassigned.');
    expect(svc.assignmentDelete.mock.calls[0][2]).toBe('f'.repeat(24));
  });
});

describe('the assignee status', () => {
  const rows = [makeAssignee({ userId: UID_A }), makeAssignee({ userId: UID_B })];
  it('a member changes only their own row; the other row is plain text', async () => {
    svc.assignmentStatus.mockResolvedValue({ status: 200, data: { task: withTask({ assignees: [makeAssignee({ userId: UID_A, status: 'doing' }), rows[1]] }) } });
    await open([withTask({ assignees: rows })]);
    expect(screen.queryByLabelText('Status of Bob on Write plan')).toBeNull();
    expect(screen.getByText(/\(To do\)/)).toBeTruthy();
    choose('Status of Ada on Write plan', 'doing');
    expect(await screen.findByText('Status updated.')).toBeTruthy();
    expect(svc.assignmentStatus.mock.calls[0].slice(0, 4)).toEqual([PID, taskId(1), UID_A, 'doing']);
  });
  it('an owner may change anyone’s row', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'owner' }));
    svc.assignmentStatus.mockResolvedValue({ status: 200, data: { task: withTask({ assignees: [rows[0], doneRow(UID_B)] }) } });
    await open([withTask({ assignees: rows })]);
    choose('Status of Bob on Write plan', 'done');
    await screen.findByText('Status updated.');
    expect(svc.assignmentStatus.mock.calls[0].slice(0, 4)).toEqual([PID, taskId(1), UID_B, 'done']);
  });
});

describe('everyone is done (a hint, D5.6)', () => {
  it('shows when every assignee is done on an open task, and says it can be closed to someone who may close it', async () => {
    await open([withTask({ assignees: [doneRow(UID_A), doneRow(UID_B)] })]);
    expect(screen.getByText(/Everyone assigned is done\. You can close this task\./)).toBeTruthy();
    expect(svc.taskClose).not.toHaveBeenCalled(); // a hint, nothing is closed by itself
  });
  it('does not tell someone who may not close it to close it', async () => {
    await open([withTask({ createdBy: UID_B, assignees: [doneRow(UID_B), makeAssignee({ userId: CY, status: 'done', doneAt: DONE_AT })] })]);
    expect(screen.getByText('Everyone assigned is done.')).toBeTruthy();
  });
  it('is the pure rule: needs assignees, all done, an open task', () => {
    expect(everyoneDone(withTask())).toBe(false);
    expect(everyoneDone(withTask({ assignees: [doneRow(UID_A), makeAssignee({ userId: UID_B })] }))).toBe(false);
    expect(everyoneDone(withTask({ assignees: [doneRow(UID_A)] }))).toBe(true);
    expect(everyoneDone(makeClosed({ id: taskId(2), assignees: [doneRow(UID_A)] }))).toBe(false);
  });
  it('is shown to a read-only view too', async () => {
    svc.get.mockRejectedValue(networkError());
    tasks = [withTask({ assignees: [doneRow(UID_A)] })];
    renderPage();
    expect(await screen.findByText(/Everyone assigned is done\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage assignees of Write plan' })).toBeNull();
    expect(screen.queryByLabelText('Assign someone to Write plan')).toBeNull();
  });
});

describe('when assignments are not offered', () => {
  it.each([
    ['members not fresh', () => svc.members.mockRejectedValue(networkError())],
    ['project not fresh', () => svc.get.mockRejectedValue(networkError())],
    ['archived project', () => svc.get.mockResolvedValue(makeProject({ status: 'archived', archivedAt: '2026-11-01T00:00:00.000Z' }))],
  ])('%s: no controls', async (_n, arrange) => {
    arrange();
    tasks = [withTask({ assignees: [makeAssignee({ userId: UID_A })] })];
    renderPage();
    await screen.findByText('Write plan');
    await settle();
    expect(screen.queryByRole('button', { name: 'Manage assignees of Write plan' })).toBeNull();
    expect(screen.queryByLabelText('Assign someone to Write plan')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Unassign/ })).toBeNull();
    expect(screen.queryByLabelText(/^Status of/)).toBeNull();
  });
  it('members from a saved copy only (the fresh read fails): no controls', async () => {
    await writeProjectCache(UID_A, projectKeys.members(UID_A, PID), [makeMember({ userId: UID_A, name: 'Ada' }), makeMember({ userId: UID_B, name: 'Bob', role: 'member' })]);
    svc.members.mockRejectedValue(networkError());
    tasks = [withTask({ assignees: [makeAssignee({ userId: UID_B })] })];
    renderPage();
    await screen.findByText('Write plan');
    await settle();
    expect(screen.queryByRole('button', { name: 'Manage assignees of Write plan' })).toBeNull();
    expect(screen.queryByLabelText('Assign someone to Write plan')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Unassign/ })).toBeNull();
  });
  it('offline: no controls', async () => {
    await open();
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    await waitFor(() => expect(screen.queryByLabelText('Assign someone to Write plan')).toBeNull());
  });
  it('a saved copy of the list: no controls', async () => {
    await writeProjectCache(UID_A, projectKeys.tasks(UID_A, PID), { tasks: [withTask()], version: 'v9' });
    svc.tasksOpen.mockRejectedValue(networkError());
    renderPage();
    await screen.findByText('Write plan');
    await settle();
    expect(screen.queryByRole('button', { name: 'Manage assignees of Write plan' })).toBeNull();
    expect(screen.queryByLabelText('Assign someone to Write plan')).toBeNull();
  });
  it('closed tasks show who is assigned but offer no assignment controls', async () => {
    svc.tasksClosed.mockResolvedValue(closedAnswer([makeClosed({ id: taskId(9), title: 'Done one', assignees: [makeAssignee({ userId: UID_B })] })]));
    await open();
    click('Closed');
    await screen.findByText('Done one');
    expect(screen.getByText(/Assigned: Bob/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Manage assignees of Done one' })).toBeNull();
    expect(screen.queryByLabelText('Assign someone to Done one')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Unassign/ })).toBeNull();
  });
});

describe('refusals', () => {
  it.each([
    ['not a member', 400, ASSIGNEE_NOT_A_MEMBER, /Only a current member of this project can be assigned/],
    ['limit', 409, ASSIGNEE_LIMIT_REACHED, /at most 20 assignees/],
    ['assignee not found', 404, ASSIGNEE_NOT_FOUND, /isn't assigned to this task any more/],
    ['task not found', 404, { message: 'Task not found' }, /no longer there/],
    ['forbidden', 403, { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' }, /no longer have permission/],
  ])('%s is shown as proven, with the lists read again', async (_n, status, data, text) => {
    svc.assignmentPut.mockRejectedValue(answered(status, data));
    await open();
    choose('Assign someone to Write plan', UID_B);
    click('Assign to Write plan');
    expect(await screen.findByText(text)).toBeTruthy();
    await waitFor(() => expect(svc.tasksOpen.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(svc.taskAnswer).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Unconfirmed change' })).toBeNull();
  });
});

describe('an unknown outcome', () => {
  it('is settled by a re-read; one that did land is done, with no second request', async () => {
    svc.assignmentPut.mockRejectedValueOnce(networkError());
    svc.taskAnswer.mockResolvedValue({ status: 200, data: { task: withTask({ assignees: [makeAssignee({ userId: UID_B })] }) } });
    await open();
    choose('Assign someone to Write plan', UID_B);
    click('Assign to Write plan');
    expect(await screen.findByText('Assigned.')).toBeTruthy();
    expect(svc.assignmentPut).toHaveBeenCalledTimes(1);
  });

  it('one that did not land locks every other write, and only the SAME request can be repeated', async () => {
    svc.assignmentPut.mockRejectedValueOnce(networkError());
    svc.taskAnswer.mockResolvedValue({ status: 200, data: { task: withTask() } });
    await open([withTask({ assignees: [makeAssignee({ userId: CY }), makeAssignee({ userId: UID_A })] })]);
    choose('Assign someone to Write plan', UID_B);
    click('Assign to Write plan');
    await screen.findByRole('group', { name: 'Unconfirmed change' });
    expect((screen.getByLabelText('Status of Ada on Write plan') as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText('Assign someone to Write plan') as HTMLSelectElement).disabled).toBe(true);
    expect(disabled('Unassign Cy from Write plan')).toBe(true);
    expect(disabled('Close Write plan')).toBe(true);
    svc.assignmentPut.mockResolvedValueOnce({ status: 200, data: { task: withTask({ assignees: [makeAssignee({ userId: UID_B })] }) } });
    click('Try again');
    await screen.findByText('Assigned.');
    expect(svc.assignmentPut).toHaveBeenCalledTimes(2);
    expect(svc.assignmentPut.mock.calls[1].slice(0, 3)).toEqual(svc.assignmentPut.mock.calls[0].slice(0, 3));
    expect(screen.queryByRole('group', { name: 'Unconfirmed change' })).toBeNull();
  });
});
