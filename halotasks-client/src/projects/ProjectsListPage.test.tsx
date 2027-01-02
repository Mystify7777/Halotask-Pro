import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { AxiosError } from 'axios';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Projects list page as a person sees it (Issue #84, step 2): the collapsed New project form, the cards and the empty state.
// The form's create/lost-answer rules are in NewProjectForm.test.tsx; this file is about what the collapse must never hide.
const svc = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), members: vi.fn(), create: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectsListPage from './ProjectsListPage';
import { clearProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { makeProject, networkError, resetAuth, setOnline, settle, signIn } from './testSupport';
import { setPreferredTimeZone } from '../utils/timeZone';

const reply = (status: number, data: unknown) =>
  new AxiosError('failed', 'ERR_BAD_RESPONSE', undefined, undefined, { status, data, statusText: '', headers: {}, config: {} as never });
const apollo = makeProject({ id: 'a'.repeat(24), name: 'Apollo', description: 'Moon things', role: 'owner', updatedAt: '2026-11-02T08:00:00.000Z' });

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route path="/projects" element={<ProjectsListPage />} />
        <Route path="/projects/:projectId" element={<div>detail</div>} />
      </Routes>
    </MemoryRouter>,
  );
const toggle = () => screen.getByRole('button', { name: 'New project' });
const fieldsShown = () => screen.queryByRole('textbox', { name: 'Name' }) !== null;
const fill = (name: string) => fireEvent.change(screen.getByLabelText('Name'), { target: { value: name } });
const submit = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create project|Creating/ })); }); await settle(); };

beforeEach(async () => {
  for (const fn of Object.values(svc)) fn.mockReset();
  setOnline(true);
  setPreferredTimeZone('UTC');
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('the New project button and its fields', () => {
  it('start closed when there are projects, and the button says so', async () => {
    svc.list.mockResolvedValue([apollo]);
    renderPage();
    await screen.findByText('Apollo');
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-controls')).toBe('new-project-panel');
    expect(fieldsShown()).toBe(false);
  });

  it('open and close on the button, and the controlled panel is the one that opens', async () => {
    svc.list.mockResolvedValue([apollo]);
    renderPage();
    await screen.findByText('Apollo');
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(fieldsShown()).toBe(true);
    expect(document.getElementById('new-project-panel')!.contains(screen.getByLabelText('Name'))).toBe(true);
    fireEvent.click(toggle());
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(fieldsShown()).toBe(false);
  });

  it('start open when there are no projects yet, next to the empty-state message', async () => {
    svc.list.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("You aren't in any projects yet.")).toBeTruthy();
    expect(screen.getByText(/shared space for tasks, members and activity/)).toBeTruthy();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(fieldsShown()).toBe(true);
  });

  it('keep what the person chose: closing an empty page stays closed', async () => {
    svc.list.mockResolvedValue([]);
    renderPage();
    await screen.findByText("You aren't in any projects yet.");
    fireEvent.click(toggle());
    expect(fieldsShown()).toBe(false);
  });

  it('are not offered at all on a saved copy', async () => {
    svc.list.mockRejectedValue(networkError());
    renderPage();
    await settle();
    expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
  });
});

describe('what the collapse must never hide', () => {
  it('after a create the fields close, and the "Created" notice with its link stays on screen', async () => {
    svc.list.mockResolvedValueOnce([apollo]).mockResolvedValue([apollo, makeProject({ id: 'c'.repeat(24), name: 'Gemini', role: 'owner' })]);
    svc.create.mockResolvedValue({ status: 201, data: { project: makeProject({ id: 'c'.repeat(24), name: 'Gemini', role: 'owner' }) } });
    renderPage();
    await screen.findByText('Apollo');
    fireEvent.click(toggle());
    fill('Gemini');
    await submit();
    expect(fieldsShown()).toBe(false);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText(/Created “Gemini”/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open it' }).getAttribute('href')).toBe(`/projects/${'c'.repeat(24)}`);
    expect(await screen.findByRole('link', { name: /Gemini/ })).toBeTruthy();
  });

  it('a lost answer locks the form, and closing the fields neither clears that lock nor hides its warning', async () => {
    svc.list.mockResolvedValue([apollo]);
    svc.create.mockRejectedValue(networkError());
    renderPage();
    await screen.findByText('Apollo');
    fireEvent.click(toggle());
    fill('Gemini');
    await submit();
    const warning = screen.getByRole('alert');
    expect(warning.textContent).toMatch(/Creating it again could make a duplicate, so this form stays closed/);
    fireEvent.click(toggle()); // close, then open again: the form must still be locked
    expect(screen.getByRole('alert')).toBe(warning);
    fireEvent.click(toggle());
    expect((screen.getByLabelText('Name') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Create project|Creating/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(svc.create).toHaveBeenCalledTimes(1);
  });

  it('a refusal is shown to the person who is still looking at the open form', async () => {
    svc.list.mockResolvedValue([apollo]);
    svc.create.mockRejectedValue(reply(429, { message: 'Too many requests' }));
    renderPage();
    await screen.findByText('Apollo');
    fireEvent.click(toggle());
    fill('Gemini');
    await submit();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(fieldsShown()).toBe(true);
  });

  it('offline, the open panel says creating needs a connection', async () => {
    svc.list.mockResolvedValue([apollo]);
    renderPage();
    await screen.findByText('Apollo');
    act(() => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    fireEvent.click(toggle());
    // The offline flag reaches the component a moment after the event, so wait for the message instead of reading it at once.
    expect(await screen.findByText(/You're offline. Creating a project needs a connection/)).toBeTruthy();
    expect(fieldsShown()).toBe(false);
  });
});

describe('project cards', () => {
  it('show the name, your role, the description and when it was last updated', async () => {
    // The year is shown only when it is not the current one, so the clock is pinned to the year of the fixture.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-30T00:00:00Z'));
    svc.list.mockResolvedValue([apollo]);
    renderPage();
    const card = await screen.findByRole('link', { name: /Apollo/ });
    now.mockRestore();
    expect(card.getAttribute('href')).toBe(`/projects/${'a'.repeat(24)}`);
    expect(within(card).getByText('Apollo')).toBeTruthy();
    expect(within(card).getByText('owner')).toBeTruthy();
    expect(within(card).getByText('Moon things')).toBeTruthy();
    expect(within(card).getByText('2 Nov').getAttribute('datetime')).toBe('2026-11-02T08:00:00.000Z');
    expect(card.textContent).toContain('Updated 2 Nov');
  });

  it('leave out the description line when there is none, and the date when it is unreadable', async () => {
    svc.list.mockResolvedValue([makeProject({ id: 'b'.repeat(24), name: 'Bare', description: null, updatedAt: 'garbage' })]);
    renderPage();
    const card = await screen.findByRole('link', { name: /Bare/ });
    expect(card.textContent).not.toMatch(/Updated|Invalid/);
    expect(card.textContent).not.toContain('null');
  });

  it('put archived projects in their own muted list with an archived badge and no description', async () => {
    svc.list.mockResolvedValue([apollo, makeProject({ id: 'd'.repeat(24), name: 'Old one', description: 'Hidden words', status: 'archived', archivedAt: '2026-10-01T00:00:00.000Z', updatedAt: '2025-10-01T00:00:00.000Z' })]);
    renderPage();
    await screen.findByText('Apollo');
    expect(screen.getByRole('heading', { name: 'Archived' })).toBeTruthy();
    const archived = within(screen.getByRole('list', { name: 'Archived projects' }));
    const card = archived.getByRole('link', { name: /Old one/ });
    expect(within(card).getByText('archived')).toBeTruthy();
    expect(card.textContent).not.toContain('Hidden words');
    expect(card.textContent).toContain('Updated 1 Oct 2025');
    expect(within(screen.getByRole('list', { name: 'Projects' })).queryByText('Old one')).toBeNull();
  });
});
