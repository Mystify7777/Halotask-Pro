import 'fake-indexeddb/auto';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The three read-only project pages through the real hook, cache and auth store (fake-indexeddb); only the HTTP service is
// replaced. Not proven: a real server or browser (see the browser run in the change notes).
const svc = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), members: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectDetailPage from './ProjectDetailPage';
import ProjectMembersPage from './ProjectMembersPage';
import ProjectsListPage from './ProjectsListPage';
import { clearProjectCache, projectKeys, readProjectCache, writeProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { httpError, projectNotFoundError, routeMissingError, makeMember, makeProject, networkError, PID, resetAuth, setOnline, settle, signIn, signOut } from './testSupport';

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects" element={<ProjectsListPage />} />
        <Route path="/projects/:projectId" element={<ProjectDetailPage />} />
        <Route path="/projects/:projectId/members" element={<ProjectMembersPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(async () => {
  svc.list.mockReset();
  svc.get.mockReset();
  svc.members.mockReset();
  setOnline(true);
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('the project list', () => {
  it('online: shows what the server answered, with no "saved copy" notice, and saves it', async () => {
    svc.list.mockResolvedValue([makeProject(), makeProject({ id: 'b'.repeat(24), name: 'Gemini', status: 'archived', archivedAt: 'x' })]);
    renderAt('/projects');
    expect(await screen.findByText('Apollo')).toBeTruthy();
    expect(screen.getByText('Gemini')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Archived' })).toBeTruthy();
    expect(screen.queryByText(/saved/i)).toBeNull();
    expect((await readProjectCache('a', projectKeys.list('a')))?.data).toHaveLength(2);
  });

  it('an empty list says so', async () => {
    svc.list.mockResolvedValue([]);
    renderAt('/projects');
    expect(await screen.findByText(/aren't in any projects yet/i)).toBeTruthy();
  });

  it('shows loading until the server answers', async () => {
    svc.list.mockReturnValue(new Promise(() => undefined));
    renderAt('/projects');
    expect(await screen.findByText('Loading…')).toBeTruthy();
  });

  it('a network failure with a saved copy shows it, labelled', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject({ name: 'Saved one' })]);
    svc.list.mockRejectedValue(networkError());
    renderAt('/projects');
    expect(await screen.findByText('Saved one')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/Can't reach the server\. Showing the copy saved/);
  });

  it.each([[503], [429], [500]])('a %i answer is treated like an unreachable server, not like "projects are off"', async (status) => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject({ name: 'Saved one' })]);
    svc.list.mockRejectedValue(httpError(status));
    renderAt('/projects');
    expect(await screen.findByText('Saved one')).toBeTruthy();
    expect(useFeatureStore.getState().status).not.toBe('disabled');
  });

  it('a failure with nothing saved says so plainly and can retry', async () => {
    svc.list.mockRejectedValueOnce(networkError());
    renderAt('/projects');
    expect(await screen.findByText(/Couldn't load your projects, and it hasn't been saved on this device/)).toBeTruthy();
    svc.list.mockResolvedValue([makeProject()]);
    await act(async () => { screen.getByRole('button', { name: 'Try again' }).click(); });
    expect(await screen.findByText('Apollo')).toBeTruthy();
  });

  it('offline: shows the saved copy without asking the server', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject({ name: 'Saved one' })]);
    setOnline(false);
    renderAt('/projects');
    expect(await screen.findByText('Saved one')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toMatch(/You're offline/);
    expect(svc.list).not.toHaveBeenCalled();
  });

  it('offline with nothing saved says so', async () => {
    setOnline(false);
    renderAt('/projects');
    expect(await screen.findByText(/You're offline, and your projects hasn't been saved/)).toBeTruthy();
  });

  it('a 404 means projects are off: the page says so, the feature is disabled, nothing of it is kept', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject());
    svc.list.mockRejectedValue(routeMissingError('/api/projects?includeArchived=true'));
    renderAt('/projects');
    expect(await screen.findByText(/Projects aren't available on this server/)).toBeTruthy();
    expect(useFeatureStore.getState().status).toBe('disabled');
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).toBeNull();
  });
});

describe('one project and its members', () => {
  it('shows the project from the server, and the members page its members', async () => {
    svc.get.mockResolvedValue(makeProject());
    renderAt(`/projects/${PID}`);
    expect(await screen.findByRole('heading', { name: 'Apollo' })).toBeTruthy();
    expect(screen.getByText('Your role:').parentElement?.textContent).toBe('Your role: owner');
    expect(screen.getByRole('link', { name: 'Members' }).getAttribute('href')).toBe(`/projects/${PID}/members`);
  });

  it('members: a read-only list with roles (a member gets no controls)', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'member' }));
    svc.members.mockResolvedValue([makeMember(), makeMember({ userId: 'c', name: 'Cy', role: 'member' })]);
    renderAt(`/projects/${PID}/members`);
    expect(await screen.findByText('Cy')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('detail and members stay readable offline once saved', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject({ name: 'Saved detail' }));
    await writeProjectCache('a', projectKeys.members('a', PID), [makeMember({ name: 'Saved member' })]);
    setOnline(false);
    const first = renderAt(`/projects/${PID}`);
    expect(await screen.findByRole('heading', { name: 'Saved detail' })).toBeTruthy();
    first.unmount();
    renderAt(`/projects/${PID}/members`);
    expect(await screen.findByText('Saved member')).toBeTruthy();
  });

  it('the server beats the saved copy: a 404 removes it and it is never shown', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject({ name: 'Stale secret' }));
    await writeProjectCache('a', projectKeys.members('a', PID), [makeMember({ name: 'Stale member' })]);
    svc.get.mockRejectedValue(projectNotFoundError());
    renderAt(`/projects/${PID}`);
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
    expect(screen.queryByText('Stale secret')).toBeNull();
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).toBeNull();
    expect(await readProjectCache('a', projectKeys.members('a', PID))).toBeNull();
  });

  it.each([
    ['a 403', httpError(403)],
    ['a 403 with the pinned forbidden body', Object.assign(httpError(403), { response: { status: 403, data: { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' } } })],
    ['a 404 with another message', httpError(404, 'Not found')],
    ['a 404 that merely mentions the project', httpError(404, 'Project not found, sorry')],
    ['a 404 route-missing for another URL', routeMissingError('/api/projects/other')],
    ['a 404 with the pinned message and an extra key', Object.assign(httpError(404), { response: { status: 404, data: { message: 'Project not found', extra: 1 } } })],
    ['a 500', httpError(500)],
  ])('%s is UNKNOWN: the saved copy stays, is shown as saved, and nothing is removed (list entry included)', async (_label, error) => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject({ name: 'Saved' })]);
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject({ name: 'Saved' }));
    await writeProjectCache('a', projectKeys.members('a', PID), [makeMember({ name: 'Saved member' })]);
    svc.get.mockRejectedValue(error);
    renderAt(`/projects/${PID}`);
    expect(await screen.findByText(/Showing the copy saved/)).toBeTruthy();
    expect(screen.queryByText(/doesn't exist, or you're not a member/)).toBeNull();
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).not.toBeNull();
    expect(await readProjectCache('a', projectKeys.members('a', PID))).not.toBeNull();
    expect(((await readProjectCache('a', projectKeys.list('a'))) as { data: unknown[] }).data).toHaveLength(1);
    expect(useFeatureStore.getState().status).not.toBe('disabled');
  });

  it('the exact "Project not found" also removes the project from the saved LIST, and only that project', async () => {
    const other = makeProject({ id: 'b'.repeat(24), name: 'Other' });
    await writeProjectCache('a', projectKeys.list('a'), [makeProject(), other]);
    svc.get.mockRejectedValue(projectNotFoundError());
    renderAt(`/projects/${PID}`);
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
    expect(((await readProjectCache('a', projectKeys.list('a'))) as { data: Array<{ id: string }> }).data.map((p) => p.id)).toEqual([other.id]);
  });

  it('a saved copy is not shown while the server is still answering', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject({ name: 'Stale secret' }));
    svc.get.mockReturnValue(new Promise(() => undefined));
    renderAt(`/projects/${PID}`);
    await settle();
    expect(screen.queryByText('Stale secret')).toBeNull();
    expect(screen.getByText('Loading…')).toBeTruthy();
  });

  it('the route being missing on the server (projects off) is "unavailable", not "not found"', async () => {
    svc.get.mockRejectedValue(routeMissingError(`/api/projects/${PID}`));
    renderAt(`/projects/${PID}`);
    expect(await screen.findByText(/Projects aren't available/)).toBeTruthy();
  });
});

describe('account switching', () => {
  it('B is shown nothing of A\'s saved projects, offline', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject({ name: 'Secret of A' })]);
    await signOut();
    await signIn('b');
    await settle();
    setOnline(false);
    renderAt('/projects');
    expect(await screen.findByText(/You're offline, and your projects hasn't been saved/)).toBeTruthy();
    expect(screen.queryByText('Secret of A')).toBeNull();
  });

  it('an answer requested for A that arrives after B signed in is neither shown nor saved', async () => {
    let release!: (value: unknown) => void;
    svc.list.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    svc.list.mockResolvedValue([]); // B's own read of the (still mounted) page
    renderAt('/projects');
    await settle();
    await signOut();
    await signIn('b');
    await settle();
    await act(async () => { release([makeProject({ name: 'Late for A' })]); });
    await settle();
    expect(screen.queryByText('Late for A')).toBeNull();
    expect((await readProjectCache('b', projectKeys.list('b')))?.data).toEqual([]);
    expect(await readProjectCache('a', projectKeys.list('a'))).toBeNull();
  });

  it('the same holds for a project detail', async () => {
    let release!: (value: unknown) => void;
    svc.get.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    svc.get.mockRejectedValue(projectNotFoundError()); // B is not a member
    renderAt(`/projects/${PID}`);
    await settle();
    await signOut();
    await signIn('b');
    await settle();
    await act(async () => { release(makeProject({ name: 'Late for A' })); });
    await settle();
    expect(screen.queryByText('Late for A')).toBeNull();
    expect(await readProjectCache('b', projectKeys.detail('b', PID))).toBeNull();
  });

  it('the same account signing out and in again also drops an answer from the old session', async () => {
    let release!: (value: unknown) => void;
    svc.list.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    svc.list.mockResolvedValue([makeProject({ name: 'Second session' })]);
    renderAt('/projects');
    await settle();
    await signOut();
    await signIn('a');
    await settle();
    await act(async () => { release([makeProject({ name: 'First session' })]); });
    await settle();
    expect(screen.queryByText('First session')).toBeNull();
  });
});

describe('the way to the tasks (P5c)', () => {
  it('the project page links to its tasks', async () => {
    svc.get.mockResolvedValue(makeProject());
    renderAt(`/projects/${PID}`);
    expect((await screen.findByRole('link', { name: 'Tasks' })).getAttribute('href')).toBe(`/projects/${PID}/tasks`);
  });
});
