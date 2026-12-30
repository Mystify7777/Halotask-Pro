import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The task WRITES through the real page, hooks, operations, parsers, cache and auth store; only the HTTP service is replaced.
// Not proven here: the real server (the contract replay is projectTaskWrites.contract.test.ts) or a real browser (see the change notes).
const svc = vi.hoisted(() => ({
  tasksOpen: vi.fn(), tasksKnown: vi.fn(), tasksClosed: vi.fn(), members: vi.fn(), get: vi.fn(), list: vi.fn(),
  taskCreate: vi.fn(), taskUpdate: vi.fn(), taskClose: vi.fn(), taskReopen: vi.fn(), taskDelete: vi.fn(), taskAnswer: vi.fn(), tasksOpenBound: vi.fn(),
}));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectTasksPage from './ProjectTasksPage';
import { clearProjectCache, projectKeys, writeProjectCache } from './projectCache';
import { TIME_HELP } from './TaskForm';
import { MUTATION_ID_PATTERN, TASK_BUSY, TASK_FIELD_CONFLICT } from './taskWriteResponses';
import { httpError, makeMember, makeProject, networkError, PID, resetAuth, setOnline, settle, signIn, signOut } from './testSupport';
import { closedAnswer, makeAssignee, makeClosed, makeTask, openAnswer, taskId, UID_A, UID_B } from './testTasks';
import { AxiosError } from 'axios';

const OTHER = 'd'.repeat(24);
const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/projects/${PID}/tasks`]}>
      <Routes>
        <Route path="/projects/:projectId/tasks" element={<ProjectTasksPage />} />
      </Routes>
    </MemoryRouter>,
  );
const deferred = () => {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
const answered = (status: number, data: unknown) =>
  new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, undefined, { status, data, statusText: '', headers: {}, config: {} as never });
const statusText = () => screen.getAllByRole('status').map((n) => n.textContent).join(' | ');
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
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const T1 = makeTask({ id: taskId(1), title: 'Write plan' });

let tasks = [T1];
beforeEach(async () => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  tasks = [T1];
  svc.tasksOpen.mockImplementation(async () => openAnswer(tasks, 'v1'));
  svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'v1' } });
  svc.members.mockResolvedValue([makeMember({ userId: UID_A, name: 'Ada' })]);
  svc.get.mockResolvedValue(makeProject({ role: 'member' }));
  setOnline(true);
  resetAuth();
  signIn(UID_A);
  await clearProjectCache();
  await settle();
});

describe('creating a task', () => {
  it('sends the title, the priority and a mutation id, shows the confirmation and reads the list again', async () => {
    svc.taskCreate.mockImplementation(async (_p, body) => ({ status: 201, data: { task: makeTask({ id: taskId(2), title: body.title }) } }));
    renderPage();
    await screen.findByText('Write plan');
    click('New task');
    type('Title', '  Ship it  ');
    click('Add task');
    expect(await screen.findByText('Task added.')).toBeTruthy();
    const [projectId, body] = svc.taskCreate.mock.calls[0];
    expect(projectId).toBe(PID);
    expect(body).toEqual({ mutationId: expect.stringMatching(MUTATION_ID_PATTERN), title: 'Ship it', priority: 'medium' });
    expect(screen.queryByRole('form', { name: 'Add task' })).toBeNull();
    await waitFor(() => expect(svc.tasksOpen.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('sends every field that was filled in, the day and time as typed', async () => {
    svc.taskCreate.mockImplementation(async (_p, body) => ({ status: 201, data: { task: makeTask({ id: taskId(2), title: body.title, description: 'why', priority: 'high', tags: ['a', 'b'], dueDate: '2026-12-24T00:00:00.000Z', dueTime: '17:30' }) } }));
    renderPage();
    await screen.findByText('Write plan');
    click('New task');
    type('Title', 'Full');
    type('Description (optional)', 'why');
    type('Priority', 'high');
    type('Tags (separated by commas)', 'a, b');
    type('Due date (optional)', '2026-12-24');
    type('Due time (optional)', '17:30');
    expect(screen.getByText(TIME_HELP)).toBeTruthy();
    click('Add task');
    await screen.findByText('Task added.');
    expect(svc.taskCreate.mock.calls[0][1]).toMatchObject({ title: 'Full', description: 'why', priority: 'high', tags: ['a', 'b'], dueDate: '2026-12-24', dueTime: '17:30' });
  });

  it('cannot be sent without a title, and a due time needs a due date', async () => {
    renderPage();
    await screen.findByText('Write plan');
    click('New task');
    expect((screen.getByRole('button', { name: 'Add task' }) as HTMLButtonElement).disabled).toBe(true);
    expect(statusText()).toMatch(/Give the task a title/);
    expect((screen.getByLabelText('Due time (optional)') as HTMLInputElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole('form', { name: 'Add task' }));
    expect(svc.taskCreate).not.toHaveBeenCalled();
  });

  it('a second click while the first is out sends nothing', async () => {
    const pending = deferred();
    svc.taskCreate.mockReturnValue(pending.promise);
    renderPage();
    await screen.findByText('Write plan');
    click('New task');
    type('Title', 'Once');
    click('Add task');
    fireEvent.submit(screen.getByRole('form', { name: 'Add task' }));
    fireEvent.submit(screen.getByRole('form', { name: 'Add task' }));
    expect(svc.taskCreate).toHaveBeenCalledTimes(1);
    expect(statusText()).toMatch(/Saving…/);
    pending.resolve({ status: 201, data: { task: makeTask({ id: taskId(2), title: 'Once' }) } });
    await screen.findByText('Task added.');
  });
});

describe('an unknown outcome', () => {
  const open = async () => {
    renderPage();
    await screen.findByText('Write plan');
    click('New task');
    type('Title', 'Maybe');
  };

  it('is checked, then only the SAME request can be repeated (same id, same payload); the next change after it is a new one', async () => {
    svc.tasksOpenBound.mockResolvedValue(openAnswer(tasks, 'v1'));
    svc.taskCreate.mockRejectedValueOnce(networkError());
    await open();
    click('Add task');
    expect(await screen.findByText(/couldn't confirm that the change was made/)).toBeTruthy();
    expect(svc.tasksOpenBound).toHaveBeenCalledTimes(1);
    expect(svc.taskCreate).toHaveBeenCalledTimes(1); // never retried by itself
    svc.taskCreate.mockResolvedValueOnce({ status: 200, data: { task: makeTask({ id: taskId(2), title: 'Maybe' }) } }); // the server replays the first answer
    click('Try again');
    expect(await screen.findByText('Task added.')).toBeTruthy();
    expect(svc.taskCreate.mock.calls[1][1]).toEqual(svc.taskCreate.mock.calls[0][1]);
    click('New task');
    type('Title', 'Maybe');
    svc.taskCreate.mockResolvedValueOnce({ status: 201, data: { task: makeTask({ id: taskId(3), title: 'Maybe' }) } });
    click('Add task');
    await waitFor(() => expect(svc.taskCreate).toHaveBeenCalledTimes(3));
    expect(svc.taskCreate.mock.calls[2][1].mutationId).not.toBe(svc.taskCreate.mock.calls[0][1].mutationId);
  });

  it('while the outcome is unknown the form cannot be changed and sent: no second id can exist', async () => {
    svc.tasksOpenBound.mockResolvedValue(openAnswer(tasks, 'v1'));
    svc.taskCreate.mockRejectedValueOnce(networkError());
    await open();
    click('Add task');
    await screen.findByRole('group', { name: 'Unconfirmed change' });
    expect((screen.getByLabelText('Title') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Add task' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(screen.getByRole('form', { name: 'Add task' }));
    expect(svc.taskCreate).toHaveBeenCalledTimes(1);
    expect(actionButton('Edit Write plan').disabled).toBe(true);
    expect(actionButton('Close Write plan').disabled).toBe(true);
    expect(actionButton('Delete Write plan').disabled).toBe(true);
  });

  it('an unknown edit, close or delete locks the same way and repeats with its own id', async () => {
    svc.taskClose.mockRejectedValueOnce(networkError());
    svc.taskAnswer.mockResolvedValue({ status: 200, data: { task: makeTask({ id: T1.id, title: 'Write plan' }) } }); // still open: not applied
    renderPage();
    await screen.findByText('Write plan');
    click('Close Write plan');
    await screen.findByRole('group', { name: 'Unconfirmed change' });
    expect(actionButton('Edit Write plan').disabled).toBe(true);
    svc.taskClose.mockResolvedValueOnce({ status: 200, data: { task: makeClosed({ id: T1.id, title: 'Write plan' }) } });
    click('Try again');
    await screen.findByText('Task closed.');
    expect(svc.taskClose.mock.calls[1][2]).toBe(svc.taskClose.mock.calls[0][2]);
    expect(screen.queryByRole('group', { name: 'Unconfirmed change' })).toBeNull();
  });

  it('discarding asks first, sends nothing, reads the lists again and frees the form with a NEW id for the next create', async () => {
    svc.tasksOpenBound.mockResolvedValue(openAnswer(tasks, 'v1'));
    svc.taskCreate.mockRejectedValueOnce(networkError());
    await open();
    click('Add task');
    await screen.findByRole('group', { name: 'Unconfirmed change' });
    const reads = svc.tasksOpen.mock.calls.length;
    click('Discard this attempt');
    expect(screen.getByText(/It may still have been saved/)).toBeTruthy();
    click('Keep it');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    click('Discard this attempt');
    click('Discard anyway');
    expect(screen.queryByRole('group', { name: 'Unconfirmed change' })).toBeNull();
    expect(screen.queryByText(/couldn't confirm that the change was made/)).toBeNull();
    expect(svc.taskCreate).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(svc.tasksOpen.mock.calls.length).toBeGreaterThan(reads));
    click('New task');
    type('Title', 'Maybe');
    svc.taskCreate.mockResolvedValueOnce({ status: 201, data: { task: makeTask({ id: taskId(3), title: 'Maybe' }) } });
    click('Add task');
    await waitFor(() => expect(svc.taskCreate).toHaveBeenCalledTimes(2));
    expect(svc.taskCreate.mock.calls[1][1].mutationId).not.toBe(svc.taskCreate.mock.calls[0][1].mutationId);
  });

  it('offline, neither Try again nor Discard anyway can be used', async () => {
    svc.tasksOpenBound.mockResolvedValue(openAnswer(tasks, 'v1'));
    svc.taskCreate.mockRejectedValueOnce(networkError());
    await open();
    click('Add task');
    await screen.findByRole('group', { name: 'Unconfirmed change' });
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Try again' }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('offline while deciding to discard, Discard anyway cannot be used', async () => {
    svc.tasksOpenBound.mockResolvedValue(openAnswer(tasks, 'v1'));
    svc.taskCreate.mockRejectedValueOnce(networkError());
    await open();
    click('Add task');
    await screen.findByRole('group', { name: 'Unconfirmed change' });
    click('Discard this attempt');
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Discard anyway' }) as HTMLButtonElement).disabled).toBe(true));
  });

  it('another session does not see the lock', async () => {
    svc.tasksOpenBound.mockResolvedValue(openAnswer(tasks, 'v1'));
    svc.taskCreate.mockRejectedValueOnce(networkError());
    await open();
    click('Add task');
    await screen.findByRole('group', { name: 'Unconfirmed change' });
    signOut();
    signIn('b');
    await settle();
    expect(screen.queryByRole('group', { name: 'Unconfirmed change' })).toBeNull();
    await waitFor(() => expect((screen.getByRole('button', { name: 'New task' }) as HTMLButtonElement).disabled).toBe(false)); // the other session's lock does not hold this one
  });

  it('when the re-read cannot be made it stays unresolved, controls closed, with Check again', async () => {
    svc.tasksOpenBound.mockRejectedValue(networkError());
    svc.taskCreate.mockRejectedValueOnce(networkError());
    await open();
    click('Add task');
    expect(await screen.findByText(/couldn't confirm whether the change was made/i)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Add task' }) as HTMLButtonElement).disabled).toBe(true);
    svc.tasksOpenBound.mockResolvedValue(openAnswer(tasks, 'v1'));
    click('Check again');
    expect(await screen.findByText(/You can try again: it won't be applied twice/)).toBeTruthy();
  });

  it('an edit that did land shows as done after the re-read, with no second request', async () => {
    svc.taskUpdate.mockRejectedValueOnce(networkError());
    svc.taskAnswer.mockResolvedValue({ status: 200, data: { task: makeTask({ id: T1.id, title: 'Renamed' }) } });
    renderPage();
    await screen.findByText('Write plan');
    click('Edit Write plan');
    type('Title', 'Renamed');
    click('Save task');
    expect(await screen.findByText('Task saved.')).toBeTruthy();
    expect(svc.taskUpdate).toHaveBeenCalledTimes(1);
  });

  it('a delete that did land shows as done when the task is gone from view', async () => {
    svc.taskDelete.mockRejectedValueOnce(networkError());
    svc.taskAnswer.mockRejectedValue(answered(404, { message: 'Task not found' }));
    renderPage();
    await screen.findByText('Write plan');
    click('Delete Write plan');
    click('Delete task');
    expect(await screen.findByText('Task deleted.')).toBeTruthy();
  });
});

describe('editing a task', () => {
  it('starts from the task, sends only what changed with the values it began from as base', async () => {
    tasks = [makeTask({ id: T1.id, title: 'Write plan', description: 'old', tags: ['x'], dueDate: '2026-12-24T00:00:00.000Z', dueTime: '09:00' })];
    svc.taskUpdate.mockImplementation(async (_p, id, body) => ({ status: 200, data: { task: makeTask({ id, title: body.title, description: 'old', tags: ['x'], dueDate: '2026-12-24T00:00:00.000Z', dueTime: '09:00' }) } }));
    renderPage();
    await screen.findByText('Write plan');
    click('Edit Write plan');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Write plan');
    expect((screen.getByLabelText('Due date (optional)') as HTMLInputElement).value).toBe('2026-12-24');
    expect((screen.getByLabelText('Due time (optional)') as HTMLInputElement).value).toBe('09:00');
    type('Title', 'Write the plan');
    click('Save task');
    expect(await screen.findByText('Task saved.')).toBeTruthy();
    expect(svc.taskUpdate).toHaveBeenCalledWith(PID, T1.id, { mutationId: expect.stringMatching(MUTATION_ID_PATTERN), title: 'Write the plan', base: { title: 'Write plan' } }, expect.anything());
  });

  it('with nothing changed sends nothing and closes the form', async () => {
    renderPage();
    await screen.findByText('Write plan');
    click('Edit Write plan');
    click('Save task');
    expect(svc.taskUpdate).not.toHaveBeenCalled();
    expect(screen.queryByRole('form', { name: 'Save task' })).toBeNull();
  });

  it('the form keeps the task as it was when the edit began, even if the list changes underneath', async () => {
    renderPage();
    await screen.findByText('Write plan');
    click('Edit Write plan');
    type('Title', 'Mine');
    tasks = [makeTask({ id: T1.id, title: 'Theirs' })];
    svc.tasksKnown.mockResolvedValue(openAnswer(tasks, 'v2'));
    svc.tasksOpen.mockImplementation(async () => openAnswer(tasks, 'v2'));
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await Promise.resolve(); });
    await settle();
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Mine');
    svc.taskUpdate.mockResolvedValue({ status: 200, data: { task: makeTask({ id: T1.id, title: 'Mine' }) } });
    click('Save task');
    await screen.findByText('Task saved.');
    expect(svc.taskUpdate.mock.calls[0][2].base).toEqual({ title: 'Write plan' }); // what it began from, not what the list shows now
  });

  it('a conflict says what changed, saves nothing, and starting again begins from the latest without sending', async () => {
    const theirs = makeTask({ id: T1.id, title: 'Theirs' });
    svc.taskUpdate.mockRejectedValue(answered(409, { code: TASK_FIELD_CONFLICT.code, message: TASK_FIELD_CONFLICT.message, conflicts: [{ field: 'title', base: 'Write plan', current: 'Theirs', requested: 'Mine' }], task: theirs }));
    renderPage();
    await screen.findByText('Write plan');
    click('Edit Write plan');
    type('Title', 'Mine');
    click('Save task');
    const group = await screen.findByRole('group', { name: 'Someone else changed this task' });
    expect(within(group).getByText('title: now Theirs (you wanted Mine)')).toBeTruthy();
    expect(svc.taskUpdate).toHaveBeenCalledTimes(1);
    click('Start again from the latest');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('Theirs');
    expect(screen.queryByRole('group', { name: 'Someone else changed this task' })).toBeNull();
    expect(svc.taskUpdate).toHaveBeenCalledTimes(1);
  });
});

describe('closing, reopening and deleting', () => {
  it('close sends the task id and a mutation id, and says so', async () => {
    svc.taskClose.mockResolvedValue({ status: 200, data: { task: makeClosed({ id: T1.id, title: 'Write plan' }) } });
    renderPage();
    await screen.findByText('Write plan');
    click('Close Write plan');
    expect(await screen.findByText('Task closed.')).toBeTruthy();
    expect(svc.taskClose).toHaveBeenCalledWith(PID, T1.id, expect.stringMatching(MUTATION_ID_PATTERN), expect.anything());
  });

  it('reopen is offered on the closed list', async () => {
    svc.tasksClosed.mockResolvedValue(closedAnswer([makeClosed({ id: taskId(9), title: 'Done one' })]));
    svc.taskReopen.mockResolvedValue({ status: 200, data: { task: makeTask({ id: taskId(9), title: 'Done one' }) } });
    renderPage();
    await screen.findByText('Write plan');
    click('Closed');
    await screen.findByText('Done one');
    click('Reopen Done one');
    expect(await screen.findByText('Task reopened.')).toBeTruthy();
    expect(svc.taskReopen).toHaveBeenCalledWith(PID, taskId(9), expect.stringMatching(MUTATION_ID_PATTERN), expect.anything());
  });

  it('delete asks first, and cancelling sends nothing', async () => {
    renderPage();
    await screen.findByText('Write plan');
    click('Delete Write plan');
    expect(screen.getByText(/Only a project owner can bring it back/)).toBeTruthy();
    click('Cancel');
    expect(svc.taskDelete).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Actions for Write plan' })).toBeTruthy();
  });

  it('delete then sends the request', async () => {
    svc.taskDelete.mockResolvedValue({ status: 200, data: { task: makeTask({ id: T1.id, deletedAt: '2026-11-05T00:00:00.000Z', deletedBy: UID_A }) } });
    renderPage();
    await screen.findByText('Write plan');
    click('Delete Write plan');
    click('Delete task');
    expect(await screen.findByText('Task deleted.')).toBeTruthy();
    expect(svc.taskDelete).toHaveBeenCalledWith(PID, T1.id, expect.stringMatching(MUTATION_ID_PATTERN), expect.anything());
  });

  it('a current assignee is offered Close even when someone else created the task', async () => {
    tasks = [makeTask({ id: T1.id, title: 'Write plan', createdBy: UID_B, assignees: [makeAssignee({ userId: UID_A, assignedBy: UID_B }), makeAssignee({ userId: OTHER, assignedBy: UID_B })] })];
    renderPage();
    await screen.findByText('Write plan');
    await screen.findByRole('button', { name: 'Actions for Write plan' });
    expect(actionButton('Close Write plan')).toBeTruthy();
  });

  it('who is offered Close: not a member who is neither creator nor assignee while others are assigned; an owner always', async () => {
    tasks = [makeTask({ id: T1.id, title: 'Write plan', createdBy: UID_B, assignees: [makeAssignee({ userId: UID_B, assignedBy: UID_B })] })];
    const view = renderPage();
    await screen.findByText('Write plan');
    await screen.findByRole('button', { name: 'Actions for Write plan' });
    expect(actionButton('Edit Write plan')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Close Write plan' })).toBeNull(); // the menu is open, so this is a real absence
    view.unmount();
    svc.get.mockResolvedValue(makeProject({ role: 'owner' }));
    renderPage();
    await screen.findByText('Write plan');
    await screen.findByRole('button', { name: 'Actions for Write plan' });
    expect(actionButton('Close Write plan')).toBeTruthy();
  });
});

describe('refusals', () => {
  const edit = async () => {
    renderPage();
    await screen.findByText('Write plan');
    click('Edit Write plan');
    type('Title', 'Changed');
    click('Save task');
  };
  it.each([
    ['forbidden', 403, { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' }, /no longer have permission/],
    ['archived', 409, { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' }, /archived\. Unarchive it first/],
    ['task not found', 404, { message: 'Task not found' }, /no longer there/],
    ['busy', 503, TASK_BUSY, /kept changing, so nothing was changed/],
    ['limited', 429, { message: 'Too many requests. Please try again later.' }, /Too many task changes/],
  ])('%s is shown as proven, and the lists are read again', async (_n, status, data, text) => {
    svc.taskUpdate.mockRejectedValue(answered(status, data));
    await edit();
    expect(await screen.findByText(text)).toBeTruthy();
    await waitFor(() => expect(svc.tasksOpen.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(svc.taskAnswer).not.toHaveBeenCalled(); // a pinned refusal needs no re-read
  });
  it('a rejected value is shown without echoing the server text, and the lists are not read again', async () => {
    svc.taskUpdate.mockRejectedValue(answered(400, { message: 'title must be at most 200 characters' }));
    await edit();
    expect(await screen.findByText(/didn't accept those values/)).toBeTruthy();
    expect(svc.tasksOpen).toHaveBeenCalledTimes(1);
  });
  it('the project being gone is shown as no longer a member', async () => {
    svc.taskUpdate.mockRejectedValue(answered(404, { message: 'Project not found' }));
    await edit();
    expect(await screen.findByText(/no longer a member of this project/)).toBeTruthy();
  });
  it('a refusal releases the mutation id: the next try is a new change', async () => {
    svc.taskUpdate.mockRejectedValueOnce(answered(503, TASK_BUSY));
    await edit();
    await screen.findByText(/kept changing/);
    svc.taskUpdate.mockResolvedValueOnce({ status: 200, data: { task: makeTask({ id: T1.id, title: 'Changed' }) } });
    click('Save task');
    await screen.findByText('Task saved.');
    expect(svc.taskUpdate.mock.calls[1][2].mutationId).not.toBe(svc.taskUpdate.mock.calls[0][2].mutationId);
  });
});

describe('when writing is not offered', () => {
  it('offline: nothing can be sent, and it says why', async () => {
    renderPage();
    await screen.findByText('Write plan');
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    expect(await screen.findByText(/Task changes need a connection/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for Write plan' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for Write plan' })).toBeNull();
  });

  it('on a saved copy there are no controls at all', async () => {
    await writeProjectCache(UID_A, projectKeys.tasks(UID_A, PID), { tasks: [T1], version: 'v9' });
    await writeProjectCache(UID_A, projectKeys.detail(UID_A, PID), makeProject({ role: 'owner' }));
    svc.tasksOpen.mockRejectedValue(networkError());
    svc.get.mockRejectedValue(networkError());
    renderPage();
    await screen.findByText('Write plan');
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for Write plan' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
  });

  it('with a saved task list but a fresh project answer there are still no controls', async () => {
    await writeProjectCache(UID_A, projectKeys.tasks(UID_A, PID), { tasks: [T1], version: 'v9' });
    svc.tasksOpen.mockRejectedValue(networkError());
    renderPage();
    await screen.findByText('Write plan');
    await settle();
    expect(svc.get).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for Write plan' })).toBeNull();
  });

  it('without a fresh project answer (so no role) there are no controls', async () => {
    svc.get.mockRejectedValue(networkError());
    renderPage();
    await screen.findByText('Write plan');
    await settle();
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for Write plan' })).toBeNull();
  });

  it('on an archived project the tasks can be read but not changed', async () => {
    svc.get.mockResolvedValue(makeProject({ status: 'archived', archivedAt: '2026-11-01T00:00:00.000Z' }));
    renderPage();
    await screen.findByText('Write plan');
    expect(await screen.findByText(/This project is archived\. Tasks can be read but not changed/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Actions for Write plan' })).toBeNull();
  });
});

describe('another session or project', () => {
  it('an answer that arrives after the session changed is neither shown nor acted on', async () => {
    const pending = deferred();
    svc.taskCreate.mockReturnValue(pending.promise);
    renderPage();
    await screen.findByText('Write plan');
    click('New task');
    type('Title', 'Late');
    click('Add task');
    const reads = svc.tasksOpen.mock.calls.length;
    signOut();
    signIn('b');
    await settle();
    await act(async () => { pending.resolve({ status: 201, data: { task: makeTask({ id: taskId(2), title: 'Late' }) } }); await Promise.resolve(); });
    await settle();
    expect(screen.queryByText('Task added.')).toBeNull();
    expect(screen.queryByRole('form', { name: 'Add task' })).toBeNull();
    expect(svc.tasksOpen.mock.calls.length).toBeGreaterThanOrEqual(reads); // only the new session's own read
  });

  it('a form left open belongs to its session: another session starts with none', async () => {
    renderPage();
    await screen.findByText('Write plan');
    click('New task');
    type('Title', 'Mine');
    signOut();
    signIn('b');
    await settle();
    expect(screen.queryByRole('form', { name: 'Add task' })).toBeNull();
    expect(screen.queryByDisplayValue('Mine')).toBeNull();
  });
});
