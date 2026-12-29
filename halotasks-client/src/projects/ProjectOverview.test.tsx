import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The project overview (Issue #84, step 3) through the real page and hooks; only the HTTP service is replaced. What it proves: the
// section tabs on every project page, the collapsed Settings (hidden, never unmounted), the Danger zone, and the activity time.
const svc = vi.hoisted(() => ({
  get: vi.fn(), getAnswer: vi.fn(), list: vi.fn(), members: vi.fn(), update: vi.fn(), archive: vi.fn(), unarchive: vi.fn(), leave: vi.fn(), activity: vi.fn(),
  tasksOpen: vi.fn(), tasksKnown: vi.fn(), tasksClosed: vi.fn(),
}));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectActivityPage from './ProjectActivityPage';
import ProjectDetailPage from './ProjectDetailPage';
import ProjectMembersPage from './ProjectMembersPage';
import ProjectTasksPage from './ProjectTasksPage';
import { clearProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { feedAnswer, makeEntry } from './testActivity';
import { makeMember, makeProject, networkError, PID, resetAuth, setOnline, settle, signIn } from './testSupport';
import { setPreferredTimeZone } from '../utils/timeZone';

const at = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectDetailPage />} />
        <Route path="/projects/:projectId/tasks" element={<ProjectTasksPage />} />
        <Route path="/projects/:projectId/members" element={<ProjectMembersPage />} />
        <Route path="/projects/:projectId/activity" element={<ProjectActivityPage />} />
      </Routes>
    </MemoryRouter>,
  );
const pending = () => new Promise(() => undefined);
const tabs = () => within(screen.getByRole('navigation', { name: 'Project sections' }));
const toggle = () => screen.getByRole('button', { name: 'Edit details' });
const fieldsShown = () => screen.queryByRole('textbox', { name: 'Name' }) !== null;

beforeEach(async () => {
  for (const fn of Object.values(svc)) fn.mockReset();
  svc.getAnswer.mockImplementation(async (...args: unknown[]) => ({ status: 200, data: { project: await svc.get(...args) } }));
  svc.get.mockResolvedValue(makeProject({ role: 'owner' }));
  svc.list.mockResolvedValue([]);
  svc.members.mockResolvedValue([makeMember()]);
  svc.activity.mockResolvedValue(feedAnswer([]));
  svc.tasksOpen.mockReturnValue(pending());
  svc.tasksKnown.mockReturnValue(pending());
  svc.tasksClosed.mockReturnValue(pending());
  setOnline(true);
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  setPreferredTimeZone('UTC'); // after sign-in: the machine's own zone must not matter
  await clearProjectCache();
  await settle();
});

describe('the section tabs', () => {
  it('are on every project page, link to the four sections, and mark only the page you are on', async () => {
    const pages: Array<[string, string]> = [
      [`/projects/${PID}`, 'Overview'],
      [`/projects/${PID}/tasks`, 'Tasks'],
      [`/projects/${PID}/members`, 'Members'],
      [`/projects/${PID}/activity`, 'Activity'],
    ];
    for (const [path, current] of pages) {
      const view = at(path);
      await screen.findByRole('navigation', { name: 'Project sections' });
      const links = tabs().getAllByRole('link');
      expect(links.map((link) => link.textContent)).toEqual(['Overview', 'Tasks', 'Members', 'Activity']);
      expect(links.map((link) => link.getAttribute('href'))).toEqual([`/projects/${PID}`, `/projects/${PID}/tasks`, `/projects/${PID}/members`, `/projects/${PID}/activity`]);
      expect(links.filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.textContent)).toEqual([current]);
      view.unmount();
    }
  });

  it('the overview has no separate back link: the Overview tab is the way back from the other pages', async () => {
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Apollo' });
    expect(screen.queryByText(/← /)).toBeNull();
  });
});

describe('the header', () => {
  it('shows the name, your role and the archived state as badges, and the description', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'owner', status: 'archived', archivedAt: '2026-11-03T00:00:00.000Z', description: 'Moon things' }));
    at(`/projects/${PID}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Apollo' })).toBeTruthy();
    expect(screen.getByText('Your role:').parentElement?.textContent).toBe('Your role: owner');
    expect(screen.getByText('archived')).toBeTruthy();
    expect(screen.getByText('Moon things', { selector: 'p' })).toBeTruthy();
  });
});

describe('Settings are behind Edit details, and closing them loses nothing', () => {
  it('start closed for an owner, and the button says so', async () => {
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Settings' });
    expect(fieldsShown()).toBe(false);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(toggle().getAttribute('aria-controls')).toBe('project-settings-panel');
    fireEvent.click(toggle());
    expect(fieldsShown()).toBe(true);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById('project-settings-panel')?.hidden).toBe(false);
  });

  it('what was typed survives closing and opening again', async () => {
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Settings' });
    fireEvent.click(toggle());
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Gemini' } });
    fireEvent.click(toggle());
    expect(fieldsShown()).toBe(false);
    fireEvent.click(toggle());
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Gemini');
  });

  it('the result of a save stays on screen when the fields are closed', async () => {
    svc.update.mockResolvedValue({ status: 200, data: { project: makeProject({ role: 'owner', name: 'Gemini' }) } });
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Settings' });
    fireEvent.click(toggle());
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Gemini' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    await settle();
    fireEvent.click(toggle());
    expect(fieldsShown()).toBe(false);
    expect(screen.getByText('Saved.')).toBeTruthy();
  });

  it('an unresolved write keeps "Check again" on screen with the fields closed, and nothing is sent twice', async () => {
    svc.update.mockRejectedValue(networkError());
    svc.get.mockResolvedValueOnce(makeProject({ role: 'owner' })).mockRejectedValue(networkError());
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Settings' });
    fireEvent.click(toggle());
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Gemini' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    await settle();
    fireEvent.click(toggle());
    expect(fieldsShown()).toBe(false);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect(svc.update).toHaveBeenCalledTimes(1);
  });

  it('a member has no Settings at all', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'member' }));
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Apollo' });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Settings' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit details' })).toBeNull();
  });
});

describe('the Danger zone', () => {
  const zone = () => within(screen.getByRole('region', { name: 'Danger zone' }));

  it('holds Archive for an owner (with the note that an owner cannot leave), never inside Settings', async () => {
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Danger zone' });
    expect(zone().getByRole('button', { name: 'Archive project…' })).toBeTruthy();
    expect(zone().getByText(/You own this project, so you can't leave it/)).toBeTruthy();
    const settings = screen.getByRole('region', { name: 'Settings' });
    expect(within(settings).queryByRole('button', { name: /Archive/ })).toBeNull();
  });

  it('holds Leave for a member, who gets no Settings', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'member' }));
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Danger zone' });
    expect(zone().getByRole('button', { name: 'Leave project…' })).toBeTruthy();
  });

  it('archiving still asks first, then archives once', async () => {
    svc.archive.mockResolvedValue({ status: 200, data: { project: makeProject({ role: 'owner', status: 'archived', archivedAt: '2026-11-03T00:00:00.000Z' }) } });
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { name: 'Danger zone' });
    await act(async () => { fireEvent.click(zone().getByRole('button', { name: 'Archive project…' })); });
    expect(svc.archive).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(zone().getByRole('button', { name: 'Archive project' })); });
    await settle();
    expect(svc.archive).toHaveBeenCalledTimes(1);
    expect(zone().getByRole('button', { name: 'Unarchive project' })).toBeTruthy();
  });

  it('is not offered on a saved copy', async () => {
    const { writeProjectCache, projectKeys } = await import('./projectCache');
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject({ role: 'owner' }));
    setOnline(false);
    at(`/projects/${PID}`);
    await screen.findByRole('heading', { level: 1, name: 'Apollo' });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Danger zone' })).toBeNull();
  });
});

describe('recent activity', () => {
  it('shows the sentence and a short time in the person\'s zone, with the full time as its tooltip, and links to all activity', async () => {
    svc.activity.mockResolvedValue(feedAnswer([makeEntry(1, 'project.created', { at: '2026-11-02T08:05:00.000Z' })]));
    at(`/projects/${PID}`);
    const list = await screen.findByRole('list', { name: 'Recent activity' });
    const time = list.querySelector('time') as HTMLTimeElement;
    expect(time.textContent).toMatch(/^2 Nov( 20\d\d)?, 08:05$/);
    expect(time.getAttribute('datetime')).toBe('2026-11-02T08:05:00.000Z');
    expect(time.getAttribute('title')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All activity' }).getAttribute('href')).toBe(`/projects/${PID}/activity`);
  });
});
