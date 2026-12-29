import 'fake-indexeddb/auto';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The activity tab and the Overview's recent activity through the real hooks and auth store; only the HTTP service is replaced.
const svc = vi.hoisted(() => ({ get: vi.fn(), activity: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectActivityPage from './ProjectActivityPage';
import ProjectDetailPage from './ProjectDetailPage';
import { clearProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { feedAnswer, makeEntry, PERSON_B, run } from './testActivity';
import { makeProject, networkError, PID, projectNotFoundError, resetAuth, setOnline, settle, signIn } from './testSupport';

const at = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects/:projectId" element={<ProjectDetailPage />} />
        <Route path="/projects/:projectId/activity" element={<ProjectActivityPage />} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(async () => {
  svc.get.mockReset();
  svc.activity.mockReset();
  svc.get.mockResolvedValue(makeProject());
  setOnline(true);
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('the Activity tab', () => {
  it('lists the entries newest first with their sentences, and links back to the project', async () => {
    svc.activity.mockResolvedValue(feedAnswer([makeEntry(3, 'task.assigned', { target: PERSON_B }), makeEntry(2, 'task.closed'), makeEntry(1, 'project.created')]));
    at(`/projects/${PID}/activity`);
    const list = await screen.findByRole('list', { name: 'Activity' });
    expect(list.querySelector('li')?.textContent).toMatch(/^Ann assigned “Write” to Bob/);
    expect(list.querySelectorAll('li')).toHaveLength(3);
    expect(list.textContent).toMatch(/Ann closed “Write”[\s\S]*Ann created the project “Apollo”/);
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('href')).toBe(`/projects/${PID}`);
    expect(svc.activity).toHaveBeenCalledWith(PID, 30);
  });

  it('an empty feed says so', async () => {
    svc.activity.mockResolvedValue(feedAnswer([]));
    at(`/projects/${PID}/activity`);
    expect(await screen.findByText('No activity yet.')).toBeTruthy();
  });

  it('pages older entries on request and the button goes when there are no more', async () => {
    svc.activity.mockResolvedValueOnce(feedAnswer(run(6, 4), 'c1'));
    at(`/projects/${PID}/activity`);
    const older = await screen.findByRole('button', { name: 'Show older activity' });
    svc.activity.mockResolvedValueOnce(feedAnswer(run(3, 1)));
    fireEvent.click(older);
    await settle();
    expect(svc.activity).toHaveBeenLastCalledWith(PID, 30, 'c1');
    expect(screen.getByRole('list', { name: 'Activity' }).querySelectorAll('li')).toHaveLength(6);
    expect(screen.queryByRole('button', { name: 'Show older activity' })).toBeNull();
  });

  it('a former member is named as such', async () => {
    svc.activity.mockResolvedValue(feedAnswer([makeEntry(1, 'member.left', { actor: { id: 'c'.repeat(24), name: '' } })]));
    at(`/projects/${PID}/activity`);
    expect(await screen.findByText(/A former member left the project/)).toBeTruthy();
  });

  it('offline: says it needs a connection and asks for nothing', async () => {
    setOnline(false);
    at(`/projects/${PID}/activity`);
    expect(await screen.findByText(/Activity needs a connection/)).toBeTruthy();
    expect(svc.activity).not.toHaveBeenCalled();
  });

  it('not a member: the exact 404 says so', async () => {
    svc.activity.mockRejectedValue(projectNotFoundError());
    at(`/projects/${PID}/activity`);
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
  });

  it('access ended while reading older entries: the page says so instead of keeping the old list', async () => {
    svc.activity.mockResolvedValueOnce(feedAnswer(run(6, 4), 'c1'));
    at(`/projects/${PID}/activity`);
    const older = await screen.findByRole('button', { name: 'Show older activity' });
    svc.activity.mockRejectedValue(projectNotFoundError());
    fireEvent.click(older);
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Activity' })).toBeNull();
  });

  it('a failure can be tried again', async () => {
    svc.activity.mockRejectedValueOnce(networkError());
    at(`/projects/${PID}/activity`);
    svc.activity.mockResolvedValueOnce(feedAnswer([makeEntry(1)]));
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Ann created “Write”/)).toBeTruthy();
  });
});

describe('the Overview', () => {
  it('shows the newest few (5) with a link to all of it', async () => {
    svc.activity.mockResolvedValue(feedAnswer(run(5, 1), 'more'));
    at(`/projects/${PID}`);
    const list = await screen.findByRole('list', { name: 'Recent activity' });
    expect(list.querySelectorAll('li')).toHaveLength(5);
    expect(svc.activity).toHaveBeenCalledWith(PID, 5);
    expect(screen.queryByRole('button', { name: 'Show older activity' })).toBeNull();
    expect(screen.getAllByRole('link', { name: /Activity|All activity/ }).every((a) => a.getAttribute('href') === `/projects/${PID}/activity`)).toBe(true);
  });

  it('an archived project still shows its activity', async () => {
    svc.get.mockResolvedValue(makeProject({ status: 'archived', archivedAt: '2026-11-03T00:00:00.000Z' }));
    svc.activity.mockResolvedValue(feedAnswer([makeEntry(1, 'project.archived')]));
    at(`/projects/${PID}`);
    expect(await screen.findByText(/Ann archived the project/)).toBeTruthy();
  });

  it('a saved copy of the project shows no activity and asks for none', async () => {
    svc.get.mockRejectedValue(networkError());
    at(`/projects/${PID}`);
    await settle();
    expect(svc.activity).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Recent activity' })).toBeNull();
  });

  it('a feed that fails does not take the project page with it', async () => {
    svc.activity.mockRejectedValue(networkError());
    at(`/projects/${PID}`);
    expect(await screen.findByText(/Couldn't load the activity/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Apollo' })).toBeTruthy();
  });
});
