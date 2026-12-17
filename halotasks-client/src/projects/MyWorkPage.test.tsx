import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const svc = vi.hoisted(() => ({ myWork: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import MyWorkPage, { DAY_CHECK_MS } from './MyWorkPage';
import { ME_WORK_URL } from './projectUrls';
import { httpError, networkError, resetAuth, routeMissingError, setOnline, settle, signIn } from './testSupport';
import { formatDayKey } from '../utils/deadline';
import { setPreferredTimeZone } from '../utils/timeZone';
import { day, makeWork, PROJECT_X, workAnswer } from './testWork';

// Pinned "now" for the page: 2026-12-15 10:00 UTC, and the viewer's zone pinned to UTC (the machine's own zone must not matter).
const NOW = Date.UTC(2026, 11, 15, 10, 0);

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/projects/work']}>
      <Routes>
        <Route path="/projects/work" element={<MyWorkPage />} />
        <Route path="/projects/:projectId/tasks" element={<p>the project tasks page</p>} />
      </Routes>
    </MemoryRouter>,
  );

beforeEach(async () => {
  svc.myWork.mockReset();
  setOnline(true);
  resetAuth();
  signIn('a');
  await settle();
  setPreferredTimeZone('UTC'); // after sign-in: a session sets the zone from the account
});
afterEach(() => {
  setPreferredTimeZone(null);
  vi.useRealTimers();
  setOnline(true);
});

const list = (name: string) => within(screen.getByRole('list', { name }));

describe('the page', () => {
  it('groups work into Overdue, Today, Upcoming and No date, by day, in the server order', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    svc.myWork.mockResolvedValue(workAnswer([
      makeWork(1, { title: 'Old thing', dueDate: day('2026-12-10') }),
      makeWork(2, { title: 'Morning thing', dueDate: day('2026-12-15'), dueTime: '00:30' }),
      makeWork(3, { title: 'All-day thing', dueDate: day('2026-12-15') }),
      makeWork(4, { title: 'Later thing', dueDate: day('2026-12-24'), dueTime: '17:30', priority: 'high', myStatus: 'doing' }),
      makeWork(5, { title: 'Someday thing' }),
    ]));
    renderPage();
    await settle();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Overdue', 'Today', 'Upcoming', 'No date']);
    expect(list('Overdue').getAllByRole('listitem').map((li) => li.textContent)).toEqual([expect.stringContaining('Old thing')]);
    expect(list('Today').getAllByRole('listitem').map((li) => li.textContent?.match(/Morning thing|All-day thing/)?.[0])).toEqual(['Morning thing', 'All-day thing']);
    // a timed task whose time (00:30) has passed is still in Today: the day has not ended
    const later = list('Upcoming').getByRole('listitem');
    expect(later.textContent).toContain('Later thing');
    expect(later.textContent).toContain('doing');
    expect(later.textContent).toContain('high');
    expect(later.textContent).toContain('Apollo');
    expect(list('No date').getByRole('listitem').textContent).toContain('No due date');
  });

  it('shows a day and a time as entered: the time is the stored text, the day is not shifted', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { title: 'Ship', dueDate: day('2026-12-24'), dueTime: '17:30' })]));
    renderPage();
    await settle();
    const text = screen.getByText(/Ship/).closest('li')?.textContent ?? '';
    // The day text follows the device's locale ("Dec 24" or "24 Dec"), so it is compared with the shared formatter, not a literal.
    expect(text).toContain(`${formatDayKey('2026-12-24')}, 17:30`);
    expect(formatDayKey('2026-12-24')).toMatch(/24/);
    expect(text).not.toMatch(/PM|AM/);
  });

  it('says how times are read, once, when there is work', async () => {
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1)]));
    renderPage();
    await settle();
    expect(screen.getAllByText('Times are shown as entered, not converted. A task due today stays in Today until the day ends.')).toHaveLength(1);
  });

  it('each task links to its project\'s tasks page, and the page itself changes nothing', async () => {
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { title: 'Open me' })]));
    renderPage();
    await settle();
    const link = screen.getByRole('link', { name: /Open me/ });
    expect(link.getAttribute('href')).toBe(`/projects/${PROJECT_X}/tasks`);
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    fireEvent.click(link);
    expect(await screen.findByText('the project tasks page')).toBeTruthy();
  });

  it('nothing assigned: says so, with no groups', async () => {
    svc.myWork.mockResolvedValue(workAnswer([]));
    renderPage();
    await settle();
    expect(screen.getByText('Nothing is assigned to you.')).toBeTruthy();
    expect(screen.queryAllByRole('heading', { level: 2 })).toEqual([]);
    expect(screen.queryByText(/Times are shown/)).toBeNull();
  });
});

describe('the viewer\'s zone decides what today is, the stored day never moves', () => {
  it.each([
    ['Pacific/Kiritimati', 'Overdue'], // 12-16 there
    ['UTC', 'Today'],
    ['Pacific/Pago_Pago', 'Upcoming'], // 12-14 there
  ])('at 2026-12-15 10:00 UTC, in %s a task due 2026-12-15 is in %s', async (zone, group) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    setPreferredTimeZone(zone);
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { title: 'The 15th', dueDate: day('2026-12-15') })]));
    renderPage();
    await settle();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([group]);
    expect(within(screen.getByRole('list', { name: group })).getByText(/The 15th/).closest('li')?.textContent).toContain(formatDayKey('2026-12-15'));
  });
});

describe('the partial-list notice', () => {
  it('only when the server said the list is a subset', async () => {
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1)], true));
    const first = renderPage();
    await settle();
    expect(screen.getByText(/only part of your work/)).toBeTruthy();
    first.unmount();
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1)], false));
    renderPage();
    await settle();
    expect(screen.queryByText(/only part of your work/)).toBeNull();
    expect(screen.queryByText(/\b(total|of 200|200)\b/)).toBeNull();
  });

  it('is shown even when nothing is listed (the first rows may all be gone)', async () => {
    svc.myWork.mockResolvedValue(workAnswer([], true));
    renderPage();
    await settle();
    expect(screen.getByText(/only part of your work/)).toBeTruthy();
  });
});

describe('when it cannot be read', () => {
  it('offline: needs a connection, nothing requested, not saved', async () => {
    setOnline(false);
    renderPage();
    await settle();
    expect(screen.getByText("My Work needs a connection. It isn't saved on this device.")).toBeTruthy();
    expect(svc.myWork).not.toHaveBeenCalled();
  });

  it('projects off: says so', async () => {
    svc.myWork.mockRejectedValue(routeMissingError(ME_WORK_URL));
    renderPage();
    await settle();
    expect(screen.getByText("Projects aren't available on this server.")).toBeTruthy();
  });

  it.each([['a network failure', () => networkError()], ['a 500', () => httpError(500)]])('%s: an error with a way to try again', async (_name, make) => {
    svc.myWork.mockRejectedValueOnce(make());
    renderPage();
    await settle();
    expect(screen.getByText("Couldn't load your work.")).toBeTruthy();
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { title: 'Back again' })]));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Back again/)).toBeTruthy();
  });

  it('an answer that is not believed shows the error, none of it', async () => {
    svc.myWork.mockResolvedValue({ status: 200, data: { work: [{ ...makeWork(1, { title: 'Sneaky' }), myStatus: 'done' }], truncated: false } });
    renderPage();
    await settle();
    expect(screen.getByText("Couldn't load your work.")).toBeTruthy();
    expect(screen.queryByText(/Sneaky/)).toBeNull();
  });
});

describe('the day turns while the page is open', () => {
  it('a task due today is Today until the viewer\'s midnight, then Overdue', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(Date.UTC(2026, 11, 15, 23, 59, 40));
    svc.myWork.mockResolvedValue(workAnswer([makeWork(1, { title: 'Due on the 15th', dueDate: day('2026-12-15'), dueTime: '09:00' })]));
    renderPage();
    await settle();
    expect(within(screen.getByRole('list', { name: 'Today' })).getByText(/Due on the 15th/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Overdue' })).toBeNull();
    await act(async () => { vi.setSystemTime(Date.UTC(2026, 11, 16, 0, 0, 5)); await vi.advanceTimersByTimeAsync(DAY_CHECK_MS); });
    expect(within(screen.getByRole('list', { name: 'Overdue' })).getByText(/Due on the 15th/)).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Today' })).toBeNull();
  });
});
