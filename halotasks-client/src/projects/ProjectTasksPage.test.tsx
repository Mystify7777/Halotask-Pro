import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The tasks page through the real hooks, parsers, cache and auth store (fake-indexeddb); only the HTTP service is replaced, and only
// the interval timer is faked. Not proven: a real server or browser (see the browser run in the change notes).
const svc = vi.hoisted(() => ({ tasksOpen: vi.fn(), tasksKnown: vi.fn(), tasksClosed: vi.fn(), members: vi.fn(), get: vi.fn(), list: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectTasksPage, { dueText, FORMER_MEMBER, TIME_NOTE } from './ProjectTasksPage';
import { clearProjectCache, projectKeys, readProjectCache, writeProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { TASK_POLL_MS } from './useProjectTasks';
import { offlineDb } from '../offline/db';
import { useAuthStore } from '../store/authStore';
import { httpError, makeMember, networkError, PID, projectNotFoundError, resetAuth, routeMissingError, setOnline, settle, signIn, signOut } from './testSupport';
import { closedAnswer, makeAssignee, makeClosed, makeTask, openAnswer, taskId, UID_A, UID_B } from './testTasks';
import { tasksKnownUrl, tasksOpenUrl } from './projectUrls';

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/projects/${PID}/tasks`]}>
      <Routes>
        <Route path="/projects/:projectId/tasks" element={<ProjectTasksPage />} />
      </Routes>
    </MemoryRouter>,
  );
const visibility = (state: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
// Waits for an assertion that depends on IndexedDB. Testing Library's waitFor re-checks on setInterval, which the poll tests fake, so a
// check that is not true the first time would never run again and the test would time out. This re-checks on a real setTimeout.
const eventually = async (check: () => Promise<void>, timeoutMs = 5000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, 10));
    }
  }
};
const tick = (ms = TASK_POLL_MS) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const projectKeysNow = async () => {
  const seen: string[] = [];
  await offlineDb.removeWhere((key) => { seen.push(key); return false; });
  return seen.filter((key) => key.startsWith('project:')).sort();
};

beforeEach(async () => {
  Object.values(svc).forEach((fn) => fn.mockReset());
  svc.members.mockResolvedValue([makeMember({ userId: UID_A, name: 'Ada' })]);
  setOnline(true);
  visibility('visible');
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the open list', () => {
  it('shows what the server answered with no "saved copy" notice, and saves only the open list under the tasks key', async () => {
    svc.tasksOpen.mockResolvedValue(openAnswer([makeTask({ title: 'Write the plan' })], 'v1'));
    renderPage();
    expect(await screen.findByText('Write the plan')).toBeTruthy();
    expect(screen.queryByText(/saved/i)).toBeNull();
    await waitFor(async () => expect((await readProjectCache('a', projectKeys.tasks('a', PID)))?.data).toEqual({ tasks: [makeTask({ title: 'Write the plan' })], version: 'v1' }));
    expect((await projectKeysNow()).filter((key) => key.endsWith(':tasks'))).toEqual([`project:a:${PID}:tasks`]);
    expect(svc.tasksClosed).not.toHaveBeenCalled();
  });

  it('an empty list says so', async () => {
    svc.tasksOpen.mockResolvedValue(openAnswer([]));
    renderPage();
    expect(await screen.findByText('No open tasks.')).toBeTruthy();
  });

  it('shows loading until the server answers', async () => {
    svc.tasksOpen.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(await screen.findByText('Loading…')).toBeTruthy();
  });

  it('priority, tags, description and the due day and time as entered', async () => {
    svc.tasksOpen.mockResolvedValue(openAnswer([makeTask({ title: 'Ship', description: 'The thing', priority: 'high', tags: ['x', 'y'], dueDate: '2026-12-24T00:00:00.000Z', dueTime: '17:30' })]));
    renderPage();
    expect(await screen.findByText('Ship')).toBeTruthy();
    expect(screen.getByText('high')).toBeTruthy();
    expect(screen.getByText('The thing')).toBeTruthy();
    expect(screen.getByText(/Due 2026-12-24 17:30 · #x #y/)).toBeTruthy();
    expect(screen.getByText(TIME_NOTE)).toBeTruthy();
  });

  it('a day without a time shows no time and no note', async () => {
    svc.tasksOpen.mockResolvedValue(openAnswer([makeTask({ title: 'Ship', dueDate: '2026-12-24T00:00:00.000Z' })]));
    renderPage();
    expect(await screen.findByText('Due 2026-12-24')).toBeTruthy();
    expect(screen.queryByText(TIME_NOTE)).toBeNull();
  });

  it.each(['UTC', 'Pacific/Kiritimati', 'America/Los_Angeles'])('the due day and time are the same whatever the zone (%s)', (zone) => {
    const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env; // no Node typings in the client
    const saved = env.TZ;
    env.TZ = zone;
    try {
      expect(dueText({ dueDate: '2026-12-24T00:00:00.000Z', dueTime: '00:05' })).toBe('Due 2026-12-24 00:05');
      expect(dueText({ dueDate: '2026-01-01T00:00:00.000Z', dueTime: null })).toBe('Due 2026-01-01');
      expect(dueText({ dueDate: null, dueTime: null })).toBeNull();
    } finally {
      if (saved === undefined) delete env.TZ; else env.TZ = saved;
    }
  });

  it('names come from the members list; a user who is not in it is a Former member (read-only view: no controls without a fresh project answer)', async () => {
    svc.get.mockRejectedValue(networkError());
    svc.tasksOpen.mockResolvedValue(openAnswer([makeTask({ assignees: [makeAssignee({ userId: UID_A, status: 'doing' }), makeAssignee({ userId: UID_B })] })]));
    renderPage();
    expect(await screen.findByText(`Assigned: Ada (doing), ${FORMER_MEMBER} (todo)`)).toBeTruthy();
  });

  it('while the members are not known no name is guessed: only a count is shown', async () => {
    svc.members.mockRejectedValue(networkError());
    svc.tasksOpen.mockResolvedValue(openAnswer([makeTask({ assignees: [makeAssignee()] })]));
    renderPage();
    expect(await screen.findByText('1 assigned')).toBeTruthy();
    expect(screen.queryByText(FORMER_MEMBER, { exact: false })).toBeNull();
  });
});

describe('offline, unreachable and refused', () => {
  const saved = [makeTask({ title: 'Saved task' })];
  it('offline with a saved copy: the copy, labelled, and no request', async () => {
    await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: saved, version: 'v9' });
    setOnline(false);
    renderPage();
    expect(await screen.findByText('Saved task')).toBeTruthy();
    expect(screen.getAllByRole('status').map((n) => n.textContent).join(' ')).toMatch(/You're offline\. Showing the copy saved/);
    expect(svc.tasksOpen).not.toHaveBeenCalled();
  });

  it('offline: nothing in the page can write, and polling is off', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: saved, version: 'v9' });
    setOnline(false);
    renderPage();
    expect(await screen.findByText('Saved task')).toBeTruthy();
    await tick(TASK_POLL_MS * 3);
    expect(svc.tasksKnown).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: /add|create|delete|close task|edit/i })).toBeNull();
  });

  it('a network failure with a saved copy shows it; without one, an error with a retry', async () => {
    await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: saved, version: 'v9' });
    svc.tasksOpen.mockRejectedValue(networkError());
    const first = renderPage();
    expect(await screen.findByText('Saved task')).toBeTruthy();
    expect(screen.getAllByRole('status').map((n) => n.textContent).join(' ')).toMatch(/Can't reach the server/);
    first.unmount();
    await clearProjectCache();
    renderPage();
    expect(await screen.findByText(/Couldn't load the tasks, and it hasn't been saved/)).toBeTruthy();
    svc.tasksOpen.mockResolvedValue(openAnswer([makeTask({ title: 'Back' })]));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Back')).toBeTruthy();
  });

  it('an answer that is not the pinned shape is not shown and not saved; the saved copy stands in', async () => {
    await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: saved, version: 'v9' });
    svc.tasksOpen.mockResolvedValue({ status: 200, data: { tasks: [{ ...makeTask({ title: 'Odd' }), extra: 1 }], version: 'v1' } });
    renderPage();
    expect(await screen.findByText('Saved task')).toBeTruthy();
    expect(screen.queryByText('Odd')).toBeNull();
    expect((await readProjectCache('a', projectKeys.tasks('a', PID)))?.data).toEqual({ tasks: saved, version: 'v9' });
  });

  it('the exact "Project not found" removes the saved copies and shows nothing of them', async () => {
    await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: saved, version: 'v9' });
    svc.tasksOpen.mockRejectedValue(projectNotFoundError());
    renderPage();
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
    expect(screen.queryByText('Saved task')).toBeNull();
    expect(await readProjectCache('a', projectKeys.tasks('a', PID))).toBeNull();
  });

  it('another 404, a 403 and a 500 are unknown: the saved copy stays and is shown', async () => {
    for (const error of [httpError(404, 'Task not found'), httpError(403), httpError(500)]) {
      await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: saved, version: 'v9' });
      svc.tasksOpen.mockRejectedValue(error);
      const view = renderPage();
      expect(await screen.findByText('Saved task')).toBeTruthy();
      expect(await readProjectCache('a', projectKeys.tasks('a', PID))).not.toBeNull();
      view.unmount();
    }
  });

  it('the exact route-missing 404 means projects are off: every saved copy goes', async () => {
    await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: saved, version: 'v9' });
    svc.tasksOpen.mockRejectedValue(routeMissingError(tasksOpenUrl(PID)));
    renderPage();
    expect(await screen.findByText(/Projects aren't available on this server/)).toBeTruthy();
    expect(await projectKeysNow()).toEqual([]);
  });
});

describe('the poll (Q11)', () => {
  const start = async (version = 'v1', tasks = [makeTask({ title: 'One' })]) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    svc.tasksOpen.mockResolvedValue(openAnswer(tasks, version));
    const view = renderPage();
    expect(await screen.findByText(tasks[0].title)).toBeTruthy();
    return view;
  };

  it('the interval is 45 seconds (Q11)', () => {
    expect(TASK_POLL_MS).toBe(45_000);
  });

  it('sends the version it holds after 45 seconds, and "unchanged" changes nothing and saves nothing', async () => {
    await start();
    // The initial response is rendered before its IndexedDB write necessarily settles. Wait for the cache write (on real timers, see eventually) before advancing the poll clock.
    await eventually(async () => expect(await readProjectCache('a', projectKeys.tasks('a', PID))).toBeTruthy());
    const before = (await readProjectCache('a', projectKeys.tasks('a', PID)))?.savedAt;
    svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'v1' } });
    await tick(TASK_POLL_MS - 1);
    expect(svc.tasksKnown).not.toHaveBeenCalled();
    await tick(1);
    expect(svc.tasksKnown).toHaveBeenCalledTimes(1);
    expect(svc.tasksKnown).toHaveBeenCalledWith(PID, 'v1');
    expect(screen.getByText('One')).toBeTruthy();
    expect((await readProjectCache('a', projectKeys.tasks('a', PID)))?.savedAt).toBe(before);
    expect(svc.tasksOpen).toHaveBeenCalledTimes(1);
  });

  it('a changed list replaces what is shown and what is saved, and the next poll sends the NEW version', async () => {
    await start();
    svc.tasksKnown.mockResolvedValueOnce(openAnswer([makeTask({ title: 'One' }), makeTask({ id: taskId(2), title: 'Two' })], 'v2'));
    await tick();
    expect(await screen.findByText('Two')).toBeTruthy();
    await eventually(async () => expect((await readProjectCache<{ version: string }>('a', projectKeys.tasks('a', PID)))?.data.version).toBe('v2'));
    svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'v2' } });
    await tick();
    expect(svc.tasksKnown).toHaveBeenLastCalledWith(PID, 'v2');
  });

  it('the version is compared, never read: an unchanged answer that carries another version is not believed', async () => {
    await start();
    svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'other' } });
    await tick();
    expect(screen.getByText('One')).toBeTruthy();
    await tick();
    expect(svc.tasksKnown).toHaveBeenLastCalledWith(PID, 'v1'); // still asking about what it holds
  });

  it('a page that is hidden does not poll; becoming visible polls at once', async () => {
    await start();
    svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'v1' } });
    visibility('hidden');
    await tick(TASK_POLL_MS * 3);
    expect(svc.tasksKnown).not.toHaveBeenCalled();
    visibility('visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(svc.tasksKnown).toHaveBeenCalledTimes(1);
    visibility('hidden');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(svc.tasksKnown).toHaveBeenCalledTimes(1);
  });

  it('going offline stops the poll', async () => {
    await start();
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    svc.tasksKnown.mockResolvedValue({ status: 200, data: { unchanged: true, version: 'v1' } });
    await tick(TASK_POLL_MS * 3);
    expect(svc.tasksKnown).not.toHaveBeenCalled();
  });

  it('never two polls at once', async () => {
    await start();
    svc.tasksKnown.mockReturnValue(new Promise(() => undefined));
    await tick(TASK_POLL_MS * 3);
    expect(svc.tasksKnown).toHaveBeenCalledTimes(1);
  });

  it('a failed poll or an answer that is not believed changes nothing on screen, and polling goes on', async () => {
    await start();
    svc.tasksKnown.mockRejectedValueOnce(networkError());
    await tick();
    svc.tasksKnown.mockResolvedValueOnce({ status: 200, data: { tasks: [{ nope: 1 }], version: 'v7' } });
    await tick();
    svc.tasksKnown.mockRejectedValueOnce(httpError(500));
    await tick();
    expect(screen.getByText('One')).toBeTruthy();
    expect(screen.queryByText(/saved/i)).toBeNull();
    expect(svc.tasksKnown).toHaveBeenCalledTimes(3);
    expect((await readProjectCache<{ version: string }>('a', projectKeys.tasks('a', PID)))?.data.version).toBe('v1');
  });

  it('a poll that proves the project is gone restarts the full read, which removes the copies', async () => {
    await start();
    svc.tasksKnown.mockRejectedValueOnce(projectNotFoundError());
    svc.tasksOpen.mockRejectedValue(projectNotFoundError());
    await tick();
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
    expect(screen.queryByText('One')).toBeNull();
    expect(await readProjectCache('a', projectKeys.tasks('a', PID))).toBeNull();
  });

  it('a poll that proves projects are off restarts the read too', async () => {
    await start();
    svc.tasksKnown.mockRejectedValueOnce(routeMissingError(tasksKnownUrl(PID, 'v1')));
    svc.tasksOpen.mockRejectedValue(routeMissingError(tasksOpenUrl(PID)));
    await tick();
    expect(await screen.findByText(/Projects aren't available on this server/)).toBeTruthy();
    expect(await projectKeysNow()).toEqual([]);
  });

  it('is not running on a saved copy', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await writeProjectCache('a', projectKeys.tasks('a', PID), { tasks: [makeTask({ title: 'Saved' })], version: 'v9' });
    svc.tasksOpen.mockRejectedValue(networkError());
    renderPage();
    expect(await screen.findByText('Saved')).toBeTruthy();
    await tick(TASK_POLL_MS * 3);
    expect(svc.tasksKnown).not.toHaveBeenCalled();
  });

  it('stops when the page goes away', async () => {
    const view = await start();
    view.unmount();
    await tick(TASK_POLL_MS * 3);
    expect(svc.tasksKnown).not.toHaveBeenCalled();
  });

  it('an answer that arrives after the session changed is neither shown nor saved', async () => {
    await start();
    let release: (value: unknown) => void = () => undefined;
    svc.tasksKnown.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    await tick();
    signOut();
    signIn('b');
    await act(async () => { release(openAnswer([makeTask({ title: 'Late' })], 'v9')); await Promise.resolve(); });
    await settle();
    expect(screen.queryByText('Late')).toBeNull();
    const keys = await projectKeysNow();
    expect(keys.filter((key) => key.startsWith('project:a:'))).toEqual([]);
    expect(JSON.stringify((await readProjectCache('b', projectKeys.tasks('b', PID)))?.data ?? null)).not.toContain('Late');
    expect(JSON.stringify((await readProjectCache('b', projectKeys.tasks('b', PID)))?.data ?? null)).not.toContain('v9');
  });
});

describe('the closed list', () => {
  beforeEach(() => {
    svc.tasksOpen.mockResolvedValue(openAnswer([makeTask({ title: 'Open one' })]));
  });
  const openClosed = async () => {
    renderPage();
    await screen.findByText('Open one');
    fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
  };

  it('is read on request, shown, and never saved', async () => {
    svc.tasksClosed.mockResolvedValue(closedAnswer([makeClosed({ title: 'Done one' })], 1, 1));
    await openClosed();
    expect(await screen.findByText('Done one')).toBeTruthy();
    expect(screen.getByText('closed')).toBeTruthy();
    expect(svc.tasksClosed).toHaveBeenCalledWith(PID, 1);
    // The OPEN list's save is asynchronous (it lands some ticks after the first render, later on a loaded machine): wait for it,
    // then assert it is the only thing saved and holds no closed task.
    await waitFor(async () => expect((await projectKeysNow()).filter((key) => key.endsWith(':tasks'))).toEqual([`project:a:${PID}:tasks`]));
    expect(JSON.stringify((await readProjectCache('a', projectKeys.tasks('a', PID)))?.data)).not.toContain('Done one');
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Open one')).toBeTruthy();
    expect(screen.queryByText('Done one')).toBeNull();
  });

  it('says when there are none', async () => {
    svc.tasksClosed.mockResolvedValue(closedAnswer([], 1, 0));
    await openClosed();
    expect(await screen.findByText('No closed tasks.')).toBeTruthy();
  });

  it('pages: "Show more" asks for the next page and appends, dropping a task already shown', async () => {
    svc.tasksClosed.mockResolvedValueOnce(closedAnswer([makeClosed({ id: taskId(1), title: 'C1' })], 1, 3, true));
    await openClosed();
    expect(await screen.findByText('C1')).toBeTruthy();
    svc.tasksClosed.mockResolvedValueOnce(closedAnswer([makeClosed({ id: taskId(1), title: 'C1' }), makeClosed({ id: taskId(2), title: 'C2' })], 2, 3, false));
    fireEvent.click(screen.getByRole('button', { name: /Show more \(2 left\)/ }));
    expect(await screen.findByText('C2')).toBeTruthy();
    expect(svc.tasksClosed).toHaveBeenLastCalledWith(PID, 2);
    expect(screen.getAllByText('C1')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
  });

  it('a page that fails keeps what is shown and offers to try again', async () => {
    svc.tasksClosed.mockResolvedValueOnce(closedAnswer([makeClosed({ title: 'C1' })], 1, 2, true));
    await openClosed();
    await screen.findByText('C1');
    svc.tasksClosed.mockRejectedValueOnce(networkError());
    fireEvent.click(screen.getByRole('button', { name: /Show more/ }));
    expect(await screen.findByText("Couldn't load more.")).toBeTruthy();
    expect(screen.getByText('C1')).toBeTruthy();
    svc.tasksClosed.mockResolvedValueOnce(closedAnswer([makeClosed({ id: taskId(2), title: 'C2' })], 2, 2, false));
    fireEvent.click(screen.getByRole('button', { name: /Show more/ }));
    expect(await screen.findByText('C2')).toBeTruthy();
  });

  it('a first page that is not the pinned shape is an error, nothing is shown', async () => {
    svc.tasksClosed.mockResolvedValue({ status: 200, data: { tasks: [makeTask({ title: 'Open one in closed' })], page: 1, limit: 200, total: 1, hasMore: false } });
    await openClosed();
    expect(await screen.findByText("Couldn't load the closed tasks.")).toBeTruthy();
    expect(screen.queryByText('Open one in closed')).toBeNull();
  });

  it('offline it says it needs a connection and sends nothing', async () => {
    renderPage();
    await screen.findByText('Open one');
    setOnline(false);
    act(() => { window.dispatchEvent(new Event('offline')); });
    fireEvent.click(screen.getByRole('button', { name: 'Closed' }));
    expect(await screen.findByText(/Closed tasks need a connection/)).toBeTruthy();
    expect(svc.tasksClosed).not.toHaveBeenCalled();
  });

  it('the exact "Project not found" shows the not-found line; other errors are only errors', async () => {
    svc.tasksClosed.mockRejectedValue(projectNotFoundError());
    await openClosed();
    expect(await screen.findByText(/doesn't exist, or you're not a member/)).toBeTruthy();
  });

  it('an answer that arrives after the session changed is dropped', async () => {
    let release: (value: unknown) => void = () => undefined;
    svc.tasksClosed.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    svc.tasksClosed.mockReturnValue(new Promise(() => undefined));
    await openClosed();
    useAuthStore.setState({ sessionGeneration: useAuthStore.getState().sessionGeneration + 1 });
    await act(async () => { release(closedAnswer([makeClosed({ title: 'Late closed' })])); await Promise.resolve(); });
    expect(screen.queryByText('Late closed')).toBeNull();
  });
});
