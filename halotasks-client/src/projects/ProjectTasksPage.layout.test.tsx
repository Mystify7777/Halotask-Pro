import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The look-and-feel structure of the tasks page (Issue #84, step 4): the "…" actions, the Manage toggle for assignees, the New task button
// in the heading, the filter. The behaviour behind them (writes, locks, refusals) is proven in the write and assign test files.
const svc = vi.hoisted(() => ({
  tasksOpen: vi.fn(), tasksKnown: vi.fn(), tasksClosed: vi.fn(), members: vi.fn(), get: vi.fn(), list: vi.fn(),
  taskCreate: vi.fn(), taskUpdate: vi.fn(), taskClose: vi.fn(), taskReopen: vi.fn(), taskDelete: vi.fn(), taskAnswer: vi.fn(),
  assignmentPut: vi.fn(), assignmentDelete: vi.fn(), assignmentStatus: vi.fn(),
}));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectTasksPage from './ProjectTasksPage';
import { clearProjectCache } from './projectCache';
import { makeMember, makeProject, PID, resetAuth, setOnline, settle, signIn } from './testSupport';
import { closedAnswer, makeAssignee, makeClosed, makeTask, openAnswer, taskId, UID_A, UID_B } from './testTasks';

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/projects/${PID}/tasks`]}>
      <Routes>
        <Route path="/projects/:projectId/tasks" element={<ProjectTasksPage />} />
      </Routes>
    </MemoryRouter>,
  );
const trigger = (title = 'Write plan') => screen.getByRole('button', { name: `Actions for ${title}` });
const items = (title = 'Write plan') => within(screen.getByRole('list', { name: `Actions for ${title}` })).getAllByRole('button').map((b) => b.textContent);
const T1 = makeTask({ id: taskId(1), title: 'Write plan' });
let tasks = [T1];

beforeEach(async () => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  tasks = [T1];
  svc.tasksOpen.mockImplementation(async () => openAnswer(tasks, 'v1'));
  svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'v1' } });
  svc.tasksClosed.mockResolvedValue(closedAnswer([]));
  svc.members.mockResolvedValue([makeMember({ userId: UID_A, name: 'Ada' }), makeMember({ userId: UID_B, name: 'Bob', role: 'member' })]);
  svc.get.mockResolvedValue(makeProject({ role: 'member' }));
  setOnline(true);
  resetAuth();
  signIn(UID_A);
  await clearProjectCache();
  await settle();
});

describe('the "…" actions of a card', () => {
  it('start closed, name the task, and open to Edit, Close and Delete (Delete last)', async () => {
    renderPage();
    await screen.findByText('Write plan');
    expect(screen.queryByRole('button', { name: 'Edit Write plan' })).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(trigger().getAttribute('aria-controls')).toBe(screen.getByRole('list', { name: 'Actions for Write plan' }).id);
    expect(items()).toEqual(['Edit', 'Close', 'Delete']);
  });

  it('a closed task offers Reopen in place of Close', async () => {
    tasks = [];
    svc.tasksClosed.mockResolvedValue(closedAnswer([makeClosed({ id: taskId(2), title: 'Done one' })]));
    renderPage();
    await screen.findByRole('button', { name: 'Closed' });
    fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
    await screen.findByText('Done one');
    fireEvent.click(trigger('Done one'));
    expect(items('Done one')).toEqual(['Edit', 'Reopen', 'Delete']);
  });

  it('Escape closes it and gives the focus back to the button', async () => {
    renderPage();
    await screen.findByText('Write plan');
    fireEvent.click(trigger());
    const edit = screen.getByRole('button', { name: 'Edit Write plan' });
    edit.focus();
    fireEvent.keyDown(edit, { key: 'Escape' });
    expect(screen.queryByRole('list', { name: 'Actions for Write plan' })).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
  });

  it('a click elsewhere closes it; a click on the button again toggles it', async () => {
    renderPage();
    await screen.findByText('Write plan');
    fireEvent.click(trigger());
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('list', { name: 'Actions for Write plan' })).toBeNull();
    fireEvent.click(trigger());
    fireEvent.click(trigger());
    expect(screen.queryByRole('list', { name: 'Actions for Write plan' })).toBeNull();
  });

  it('choosing an action closes the menu and runs it once', async () => {
    renderPage();
    await screen.findByText('Write plan');
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('button', { name: 'Edit Write plan' }));
    expect(screen.queryByRole('list', { name: 'Actions for Write plan' })).toBeNull();
    expect(screen.getByRole('form', { name: 'Save task' })).toBeTruthy();
  });

  it('Delete in the menu asks first: the menu gives way to the confirmation, which keeps the old wording', async () => {
    renderPage();
    await screen.findByText('Write plan');
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('button', { name: 'Delete Write plan' }));
    expect(screen.queryByRole('button', { name: 'Actions for Write plan' })).toBeNull();
    const group = screen.getByRole('group', { name: 'Confirm delete Write plan' });
    expect(within(group).getByText(/Only a project owner can bring it back/)).toBeTruthy();
    expect(svc.taskDelete).not.toHaveBeenCalled();
  });

  it('every action is disabled while a write is out', async () => {
    let release: (value: unknown) => void = () => undefined;
    svc.taskClose.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    renderPage();
    await screen.findByText('Write plan');
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole('button', { name: 'Close Write plan' }));
    await screen.findByText('Saving…');
    fireEvent.click(trigger());
    for (const name of ['Edit Write plan', 'Close Write plan', 'Delete Write plan']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { release({ status: 200, data: { task: makeClosed({ id: T1.id, title: 'Write plan' }) } }); });
  });

  it('a task with no actions on offer (saved copy) has no button at all', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'member', status: 'archived', archivedAt: '2026-11-03T00:00:00.000Z' }));
    renderPage();
    await screen.findByText('Write plan');
    await settle();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
  });
});

describe('assignees on a card', () => {
  it('show as chips with their status and no controls until Manage is chosen', async () => {
    tasks = [makeTask({ id: T1.id, title: 'Write plan', assignees: [makeAssignee({ userId: UID_A, status: 'doing' }), makeAssignee({ userId: UID_B })] })];
    renderPage();
    const chips = await screen.findByRole('list', { name: 'Assigned to Write plan' });
    expect(within(chips).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Ada (Doing)', 'Bob (To do)']);
    expect(screen.queryByLabelText('Assign someone to Write plan')).toBeNull();
    expect(chips.parentElement?.querySelector('select')).toBeNull(); // closed: plain chips, no panel
    expect(screen.queryByRole('button', { name: /^Unassign/ })).toBeNull();
    expect(screen.queryByLabelText(/^Status of/)).toBeNull();
    const toggle = screen.getByRole('button', { name: 'Manage assignees of Write plan' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toBe('Manage');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('Assign someone to Write plan')).toBeTruthy();
    // Open, the rows and the picker sit together in one panel (rows first, the picker last).
    const rows = screen.getByRole('list', { name: 'Assigned to Write plan' });
    expect(rows.parentElement?.contains(screen.getByLabelText('Assign someone to Write plan'))).toBe(true);
    expect(rows.nextElementSibling?.contains(screen.getByLabelText('Assign someone to Write plan'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Unassign Bob from Write plan' })).toBeTruthy();
    expect(screen.getByLabelText('Status of Ada on Write plan')).toBeTruthy();
    fireEvent.click(toggle);
    expect(screen.queryByLabelText('Assign someone to Write plan')).toBeNull();
  });

  it('a task nobody is on says "Assign…" instead of "Manage"', async () => {
    renderPage();
    await screen.findByText('Write plan');
    expect((await screen.findByRole('button', { name: 'Manage assignees of Write plan' })).textContent).toBe('Assign…');
  });

  it('a closed task shows who is on it and offers no Manage', async () => {
    tasks = [];
    svc.tasksClosed.mockResolvedValue(closedAnswer([makeClosed({ id: taskId(2), title: 'Done one', assignees: [makeAssignee({ userId: UID_B })] })]));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Closed' }));
    await screen.findByText('Done one');
    expect(screen.getByText(/Assigned: Bob/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Manage assignees/ })).toBeNull();
  });
});

describe('the heading and the filter', () => {
  it('New task is in the heading row, opens the form, and goes away while the form is open', async () => {
    renderPage();
    await screen.findByText('Write plan');
    const heading = screen.getByRole('heading', { level: 1, name: 'Tasks' });
    const button = await screen.findByRole('button', { name: /New task/ });
    expect(heading.parentElement).toBe(button.parentElement);
    fireEvent.click(button);
    expect(screen.getByRole('form', { name: 'Add task' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /New task/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: /New task/ })).toBeTruthy();
  });

  it('the filter says which list is shown (aria-pressed) and switches', async () => {
    renderPage();
    await screen.findByText('Write plan');
    const group = screen.getByRole('group', { name: 'Which tasks' });
    expect(within(group).getByRole('button', { name: 'Open' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(group).getByRole('button', { name: 'Closed' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(within(group).getByRole('button', { name: 'Closed' }));
    expect(within(group).getByRole('button', { name: 'Closed' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(group).getByRole('button', { name: 'Open' }).getAttribute('aria-pressed')).toBe('false');
  });
});

describe('priority is a word first', () => {
  it('shows low, medium and high as text on the card, so colour is never the only cue', async () => {
    tasks = [makeTask({ id: taskId(1), title: 'A', priority: 'high' }), makeTask({ id: taskId(2), title: 'B', priority: 'medium' }), makeTask({ id: taskId(3), title: 'C', priority: 'low' })];
    renderPage();
    await screen.findByText('A');
    expect(screen.getByText('high')).toBeTruthy();
    expect(screen.getByText('medium')).toBeTruthy();
    expect(screen.getByText('low')).toBeTruthy();
  });

  it('only high has its own tone in the stylesheet, and it uses theme tokens', async () => {
    const nodeFs = 'node:fs';
    const fs = (await import(/* @vite-ignore */ nodeFs)) as { readFileSync: (path: string, encoding: string) => string };
    const css = fs.readFileSync('src/projects/projects.module.css', 'utf8');
    expect(css).toMatch(/\.priorityHigh\s*\{[^}]*var\(--color-warning-bg\)/);
    expect(css).not.toMatch(/\.priority(Low|Medium)\b/);
    const block = css.slice(css.indexOf('Project tasks page (Issue #84, step 4)'));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
