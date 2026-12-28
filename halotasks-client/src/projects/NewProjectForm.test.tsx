import 'fake-indexeddb/auto';
import { useEffect, useLayoutEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AxiosError } from 'axios';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// "New project" on /projects through the real hook, cache, auth store and outcome reader; only the HTTP service is replaced.
// Creating is not idempotent, so most of this file is about what happens when the answer is lost: never a second create.
const svc = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), members: vi.fn(), create: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectsListPage from './ProjectsListPage';
import { clearProjectCache, projectKeys, readProjectCache, writeProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { makeProject, networkError, resetAuth, setOnline, settle, signIn } from './testSupport';
import { ROUTE_MISSING_MESSAGE } from './createProjectOutcome';
import NewProjectForm from './NewProjectForm';
import { offlineDb } from '../offline/db';
import { useAuthStore } from '../store/authStore';

const reply = (status: number, data: unknown) =>
  new AxiosError('failed', 'ERR_BAD_RESPONSE', undefined, undefined, { status, data, statusText: '', headers: {}, config: {} as never });
const created = (name = 'Apollo', id = 'c'.repeat(24)) => ({ status: 201, data: { project: makeProject({ id, name, role: 'owner' }) } });

// The form on its own, given a baseline the way the page gives it: the list's ids with the session they belong to.
function LiveForm({ ids = [], onChanged }: { ids?: string[]; onChanged: () => void }) {
  const generation = useAuthStore((st) => st.sessionGeneration);
  return <NewProjectForm baseline={{ generation, ids }} onChanged={onChanged} />;
}

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/projects']}>
      <Routes>
        <Route path="/projects" element={<ProjectsListPage />} />
        <Route path="/projects/:projectId" element={<div>detail</div>} />
      </Routes>
    </MemoryRouter>,
  );

const nameInput = () => screen.getByLabelText('Name') as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submit = async () => { await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Create project|Creating/ })); }); await settle(); };
const fill = (name = 'Apollo', description = '') => { type('Name', name); if (description) type('Description (optional)', description); };
/** Once there are projects the fields start closed: open them the way a person would, with the New project button. */
const openForm = async () => {
  const toggle = await screen.findByRole('button', { name: 'New project' });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  return screen.findByRole('heading', { name: 'New project' });
};
/** The form is not offered at all: neither its fields nor the button that opens them (a closed form hides its heading, so the heading alone proves nothing). */
const expectNoForm = () => {
  expect(screen.queryByRole('heading', { name: 'New project' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'New project' })).toBeNull();
};

beforeEach(async () => {
  for (const fn of Object.values(svc)) fn.mockReset();
  svc.list.mockResolvedValue([]);
  setOnline(true);
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('where the form is offered', () => {
  it('on what the server answered, online', async () => {
    renderPage();
    expect(await screen.findByRole('heading', { name: 'New project' })).toBeTruthy();
  });

  it('not on a saved copy: the list could not be read, so creating is not offered', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject()]);
    svc.list.mockRejectedValue(networkError());
    renderPage();
    expect(await screen.findByText('Apollo')).toBeTruthy();
    expectNoForm();
  });

  it('not when the list failed or while it is first loading', async () => {
    svc.list.mockReturnValue(new Promise(() => undefined));
    renderPage();
    await settle();
    expectNoForm();
  });

  it('offline: the page falls back to its saved copy, so no form is offered and nothing is sent', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    await act(async () => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    await settle();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(svc.create).not.toHaveBeenCalled();
  });

  it('the form itself also refuses to be usable offline (defence behind the page): it says so and has no fields', async () => {
    setOnline(false);
    render(
      <MemoryRouter>
        <LiveForm onChanged={() => undefined} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/You're offline. Creating a project needs a connection/)).toBeTruthy();
    expect(screen.queryByLabelText('Name')).toBeNull();
    expect(svc.create).not.toHaveBeenCalled();
  });
});

describe('creating', () => {
  it('sends the trimmed name and description once, bound to the signed-in session, and shows the new project', async () => {
    svc.list.mockResolvedValueOnce([]).mockResolvedValue([makeProject({ id: 'c'.repeat(24), name: 'Apollo' })]);
    svc.create.mockResolvedValue(created());
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('  Apollo  ', '  Moon things  ');
    await submit();

    expect(svc.create).toHaveBeenCalledTimes(1);
    expect(svc.create).toHaveBeenCalledWith({ name: 'Apollo', description: 'Moon things' }, { userId: 'a', token: 't-a' });
    expect(screen.getByText(/Created “Apollo”/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open it' }).getAttribute('href')).toBe(`/projects/${'c'.repeat(24)}`);
    expect(svc.list).toHaveBeenCalledTimes(2); // the list re-read
    expect(await screen.findByRole('link', { name: /Apollo/ })).toBeTruthy();
    expect(nameInput().value).toBe(''); // the form is empty again and still on screen
  });

  it('omits a blank description', async () => {
    svc.create.mockResolvedValue(created());
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo', '');
    await submit();
    expect(svc.create.mock.calls[0][0]).toEqual({ name: 'Apollo' });
  });

  it('refuses a blank, over-long or over-described entry locally, without any request', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(true);
    fill('   ');
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(true);
    fill('a'.repeat(81));
    expect(screen.getByText(/at most 80 characters/)).toBeTruthy();
    fill('Ok', 'd'.repeat(1001));
    expect(screen.getByText(/at most 1000 characters/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(true);
    expect(svc.create).not.toHaveBeenCalled();
  });

  it('a double click sends one request', async () => {
    let finish!: (value: unknown) => void;
    svc.create.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill();
    const button = screen.getByRole('button', { name: 'Create project' });
    await act(async () => { fireEvent.click(button); fireEvent.click(button); });
    expect(svc.create).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Creating…' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => finish(created()));
    await settle();
  });

  it('creating writes nothing of its own to storage: only the list re-read saves the list', async () => {
    svc.list.mockResolvedValueOnce([]).mockResolvedValue([makeProject({ id: 'c'.repeat(24), name: 'Apollo' })]);
    svc.create.mockResolvedValue(created());
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Secret name');
    await submit();
    await settle();
    const seen: string[] = [];
    await offlineDb.removeWhere((key) => { seen.push(key); return false; });
    expect(seen.filter((key) => key.startsWith('project:'))).toEqual([projectKeys.list('a')]);
  });
});

describe('definite refusals: the server proved nothing was created', () => {
  it.each([
    ['a pinned 400', reply(400, { message: 'name must be 1 to 80 characters' }), /1 to 80 characters/],
    ['the ownership limit', reply(409, { code: 'PROJECT_LIMIT_REACHED', message: 'You can own at most 10 active projects. Archive one to create another.' }), /at most 10 active projects/],
    ['the rate limit', reply(429, { message: 'Too many requests. Please try again later.' }), /Try again later/],
    ['projects off on this server', reply(404, { message: ROUTE_MISSING_MESSAGE }), /aren't available on this server/],
  ])('%s: shows the reason, keeps what was typed, re-reads nothing, and a later try is a deliberate new one', async (_label, error, shown) => {
    svc.create.mockRejectedValueOnce(error);
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo', 'Moon');
    await submit();
    expect((await screen.findByRole('alert')).textContent).toMatch(shown);
    expect(nameInput().value).toBe('Apollo');
    expect(svc.list).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

const clickCreate = async () => { await act(async () => { fireEvent.submit(screen.getByRole('button', { name: 'Create project' }).closest('form')!); }); await settle(); };
const unresolvedText = /doesn't prove it wasn't created|couldn't confirm whether/;

describe('a lost or unreadable answer is never retried: the same session re-reads', () => {
  it('network failure, and the project is in the list: reported as created, with ONE create call', async () => {
    svc.create.mockRejectedValue(networkError());
    svc.list.mockResolvedValueOnce([]).mockResolvedValue([makeProject({ id: 'd'.repeat(24), name: 'Apollo' })]);
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    expect(screen.getByText(/Created “Apollo”/)).toBeTruthy();
    expect(svc.create).toHaveBeenCalledTimes(1);
    expect(svc.list.mock.calls[1][0]).toEqual({ userId: 'a', token: 't-a' }); // the re-read is bound to the same session
  });

  it('a project that already existed with the same name is NOT mistaken for the new one: the outcome is unresolved', async () => {
    const old = makeProject({ id: 'e'.repeat(24), name: 'Apollo' });
    svc.create.mockRejectedValue(networkError());
    svc.list.mockResolvedValue([old]);
    renderPage();
    await screen.findByText('Apollo');
    await openForm();
    fill('Apollo');
    await submit();
    expect(screen.queryByText(/Created “Apollo”/)).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(unresolvedText);
  });

  it('a 500 and the project is absent from the re-read list: UNRESOLVED, never "not created"; the form stays closed and cannot send again', async () => {
    svc.create.mockRejectedValue(reply(500, { message: 'Internal server error' }));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    const alert = screen.getByRole('alert').textContent!;
    expect(alert).toMatch(/isn't in your projects, but that doesn't prove it wasn't created/);
    expect(alert).not.toMatch(/was not created|not created\./i);
    expect(nameInput().disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(true);
    await clickCreate(); // even a forced submit event sends nothing
    expect(svc.create).toHaveBeenCalledTimes(1);
  });

  it('Check again while the project stays absent keeps it unresolved, and still never creates', async () => {
    svc.create.mockRejectedValue(reply(500, { message: 'Internal server error' }));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    for (let i = 0; i < 3; i += 1) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again' })); });
      await settle();
      expect(screen.getByRole('alert').textContent).toMatch(/doesn't prove it wasn't created/);
      expect(nameInput().disabled).toBe(true);
    }
    expect(svc.create).toHaveBeenCalledTimes(1);
    expect(svc.list).toHaveBeenCalledTimes(5); // the page's first read, the first check, three more checks
  });

  it('an unknown 404 is not "projects are off": it is unresolved, re-read, and nothing is removed from the saved copies', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID_X), makeProject({ id: PID_X }));
    await writeProjectCache('a', projectKeys.members('a', PID_X), []);
    svc.create.mockRejectedValue(reply(404, { message: 'Project not found' }));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    expect(screen.getByRole('alert').textContent).toMatch(unresolvedText);
    expect(screen.queryByText(/aren't available/)).toBeNull();
    expect(await readProjectCache('a', projectKeys.detail('a', PID_X))).not.toBeNull();
    expect(await readProjectCache('a', projectKeys.members('a', PID_X))).not.toBeNull();
    expect(useFeatureStore.getState().status).toBe('enabled');
  });

  it('a 201 that is not the full pinned shape is not believed: it is re-read like a lost answer, and absence is unresolved', async () => {
    svc.create.mockResolvedValue({ status: 201, data: { project: { id: 'x'.repeat(24), name: 'Apollo', role: 'owner', status: 'active' } } });
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    expect(screen.queryByText(/Created “Apollo”/)).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(unresolvedText);
    expect(svc.list).toHaveBeenCalledTimes(2); // the page's first read and the check; nothing else is told to re-read
  });

  it('the re-read fails too: an explicit unresolved state, the form closed, and Check again settles it without creating again', async () => {
    svc.create.mockRejectedValue(networkError());
    svc.list.mockResolvedValueOnce([]).mockRejectedValueOnce(networkError());
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();

    expect((await screen.findByRole('alert')).textContent).toMatch(/couldn't confirm whether “Apollo” was created/);
    expect(nameInput().disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(true);

    svc.list.mockResolvedValue([makeProject({ id: 'f'.repeat(24), name: 'Apollo' })]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again' })); });
    await settle();
    expect(screen.getByText(/Created “Apollo”/)).toBeTruthy();
    expect(svc.create).toHaveBeenCalledTimes(1);
  });

  it('the unresolved state stays unresolved while the re-read keeps failing', async () => {
    svc.create.mockRejectedValue(networkError());
    svc.list.mockResolvedValueOnce([]).mockRejectedValue(networkError());
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again' })); });
    await settle();
    expect(screen.getByText(/couldn't confirm whether “Apollo” was created/)).toBeTruthy();
    expect(nameInput().disabled).toBe(true);
    expect(svc.create).toHaveBeenCalledTimes(1);
  });

  it('only a confirmed refusal re-enables creating; an unresolved outcome never does', async () => {
    svc.create.mockRejectedValueOnce(reply(409, { code: 'PROJECT_LIMIT_REACHED', message: 'You can own at most 10 active projects. Archive one to create another.' }));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(false);
    svc.create.mockRejectedValueOnce(reply(502, { message: 'bad gateway' }));
    await submit();
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(true);
    expect(svc.create).toHaveBeenCalledTimes(2);
  });
});

describe('account safety: the page stays mounted while the signed-in account changes', () => {
  it("B signing in while A's create is pending sees an empty, enabled form; A's late answer shows nothing, re-reads nothing, and B can create", async () => {
    let finishA!: (value: unknown) => void;
    svc.create.mockImplementationOnce(() => new Promise((resolve) => (finishA = resolve)));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('A-project');
    await submit();
    expect(screen.getByRole('button', { name: 'Creating…' })).toBeTruthy();

    signIn('b');
    await settle();
    await screen.findByRole('heading', { name: 'New project' });
    expect(nameInput().value).toBe('');
    expect((screen.getByRole('button', { name: 'Create project' }) as HTMLButtonElement).disabled).toBe(true); // empty name, not stuck
    expect(nameInput().disabled).toBe(false);

    const listCalls = svc.list.mock.calls.length;
    await act(async () => finishA(created('A-project')));
    await settle();
    expect(screen.queryByText(/A-project/)).toBeNull();
    expect(svc.list.mock.calls.length).toBe(listCalls);

    svc.create.mockResolvedValue(created('B-project', 'b'.repeat(24)));
    fill('B-project');
    await submit();
    expect(svc.create).toHaveBeenLastCalledWith({ name: 'B-project' }, { userId: 'b', token: 't-b' });
    expect(screen.getByText(/Created “B-project”/)).toBeTruthy();
  });

  it("a lost answer for A is not reconciled under B: the re-read is for A's session and is ignored", async () => {
    let failA!: (error: unknown) => void;
    svc.create.mockImplementationOnce(() => new Promise((_resolve, reject) => (failA = reject)));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit();
    signIn('b');
    await settle();
    await screen.findByRole('heading', { name: 'New project' });
    const listCalls = svc.list.mock.calls.length;
    await act(async () => failA(networkError()));
    await settle();
    expect(svc.list.mock.calls.length).toBe(listCalls); // no reconciliation was even started for the old session
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it("A's re-read is already running when B signs in: its answer is ignored (nothing created is claimed under B, the page is not told to re-read)", async () => {
    let finishRead!: (value: unknown) => void;
    svc.create.mockRejectedValue(networkError());
    svc.list.mockResolvedValueOnce([]).mockImplementationOnce(() => new Promise((resolve) => (finishRead = resolve)));
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    fill('Apollo');
    await submit(); // create lost; A's re-read is now pending
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();

    signIn('b');
    await settle();
    const listCalls = svc.list.mock.calls.length;
    await act(async () => finishRead([makeProject({ id: '9'.repeat(24), name: 'Apollo' })]));
    await settle();
    expect(screen.queryByText(/Created “Apollo”/)).toBeNull();
    expect(svc.list.mock.calls.length).toBe(listCalls); // no onChanged for A's answer
    expect(svc.create).toHaveBeenCalledTimes(1);
  });

  it("another account signing in under the page does not inherit the previous account's list: no form while B's own list is still loading", async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'New project' }); // A's list answered
    svc.list.mockReturnValue(new Promise(() => undefined)); // B's list never answers
    signIn('b');
    await settle();
    expectNoForm();
    expect(screen.queryByLabelText('Name')).toBeNull();
  });

  it("the form on its own (not unmounted by its page): B signing in while A's create is pending gets an empty, usable form and A's answer is ignored", async () => {
    const changed = vi.fn();
    let finishA!: (value: unknown) => void;
    svc.create.mockImplementationOnce(() => new Promise((resolve) => (finishA = resolve)));
    render(
      <MemoryRouter>
        <LiveForm onChanged={changed} />
      </MemoryRouter>,
    );
    fill('A-project', 'a description');
    await submit();
    expect(screen.getByRole('button', { name: 'Creating…' })).toBeTruthy();

    signIn('b');
    await settle();
    expect(nameInput().value).toBe('');
    expect(nameInput().disabled).toBe(false);
    expect((screen.getByLabelText('Description (optional)') as HTMLTextAreaElement).value).toBe('');

    await act(async () => finishA(created('A-project')));
    await settle();
    expect(screen.queryByText(/A-project/)).toBeNull();
    expect(changed).not.toHaveBeenCalled();

    svc.create.mockResolvedValue(created('B-project', 'b'.repeat(24)));
    fill('B-project');
    await submit();
    expect(svc.create).toHaveBeenLastCalledWith({ name: 'B-project' }, { userId: 'b', token: 't-b' });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('no frame of the previous account: the form renders the new session at once, before any effect settles', () => {
  // Records what is in the DOM at every commit (a layout effect on a sibling runs after the DOM is updated and before passive effects).
  type Snap = { generation: number; name: string; description: string; alert: string; createDisabled: boolean; checkAgain: boolean; fieldsDisabled: boolean };
  const snaps: Snap[] = [];
  function Probe() {
    const generation = useAuthStore((st) => st.sessionGeneration);
    useLayoutEffect(() => {
      const input = document.querySelector('input') as HTMLInputElement | null;
      if (!input) return;
      snaps.push({
        generation,
        name: input.value,
        description: (document.querySelector('textarea') as HTMLTextAreaElement).value,
        alert: document.querySelector('[role="alert"]')?.textContent ?? '',
        createDisabled: (screen.getByRole('button', { name: /Create project|Creating/ }) as HTMLButtonElement).disabled,
        checkAgain: Boolean(screen.queryByRole('button', { name: /Check again|Checking/ })),
        fieldsDisabled: input.disabled,
      });
    });
    useEffect(() => undefined);
    return null;
  }
  const mountForm = async () => {
    snaps.length = 0;
    render(
      <MemoryRouter>
        <LiveForm onChanged={vi.fn()} />
        <Probe />
      </MemoryRouter>,
    );
  };
  const afterSwitch = (generation: number) => snaps.filter((snap) => snap.generation === generation);

  it.each([
    ['unresolved, the re-read failed', () => { svc.create.mockRejectedValue(networkError()); svc.list.mockRejectedValue(networkError()); }],
    ['unresolved, absent from the re-read', () => { svc.create.mockRejectedValue(reply(500, { message: 'x' })); svc.list.mockResolvedValue([]); }],
  ])('A is %s, B signs in: every committed frame of B shows an empty, usable form with no notice and no Check again', async (_label, arrange) => {
    arrange();
    await mountForm();
    fill('Apollo', 'a description');
    await submit();
    expect(screen.getByRole('alert').textContent).toMatch(unresolvedText);
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();

    const generationA = useAuthStore.getState().sessionGeneration;
    await act(async () => { signIn('b'); }); // the commit after the switch; the passive effects are not awaited by the assertions below
    const generationB = useAuthStore.getState().sessionGeneration;
    expect(generationB).not.toBe(generationA);
    const frames = afterSwitch(generationB);
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) {
      expect(frame).toMatchObject({ name: '', description: '', alert: '', checkAgain: false, fieldsDisabled: false });
    }
    expect(frames[0].createDisabled).toBe(true); // empty name: nothing to send yet, but it is B's own form
  });

  it('A is checking again (re-read pending) when B signs in: B sees an empty form at once, A\'s late re-read changes nothing, and B can create', async () => {
    svc.create.mockRejectedValue(networkError());
    let finishCheck!: (list: unknown) => void;
    svc.list.mockRejectedValueOnce(networkError()).mockImplementationOnce(() => new Promise((resolve) => (finishCheck = resolve)));
    await mountForm();
    fill('Apollo');
    await submit();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Check again' })); });
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeTruthy();

    const before = svc.list.mock.calls.length;
    await act(async () => { signIn('b'); });
    for (const frame of afterSwitch(useAuthStore.getState().sessionGeneration)) {
      expect(frame).toMatchObject({ name: '', alert: '', checkAgain: false, fieldsDisabled: false });
    }
    await act(async () => finishCheck([makeProject({ id: 'f'.repeat(24), name: 'Apollo' })])); // A's answer arrives late
    await settle();
    expect(screen.queryByText(/Created “Apollo”/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(svc.list.mock.calls.length).toBe(before);

    svc.create.mockReset();
    svc.create.mockResolvedValue(created('B-project', 'b'.repeat(24)));
    fill('B-project');
    await submit();
    expect(svc.create).toHaveBeenCalledWith({ name: 'B-project' }, { userId: 'b', token: 't-b' });
    expect(screen.getByText(/Created “B-project”/)).toBeTruthy();
  });

  it('the same account signing in again keeps nothing either: a new session is a new form', async () => {
    svc.create.mockRejectedValue(reply(500, { message: 'x' }));
    await mountForm();
    fill('Apollo');
    await submit();
    await act(async () => { signIn('a'); });
    for (const frame of afterSwitch(useAuthStore.getState().sessionGeneration)) expect(frame).toMatchObject({ name: '', alert: '', checkAgain: false });
  });
});

describe("the baseline and the session of a create are one snapshot (never another account's list)", () => {
  const SHARED = 'a1'.repeat(12);
  const mine = (id: string, name: string) => makeProject({ id, name, role: 'owner' });

  it("A's list has no Apollo, B's list has a shared, older Apollo: B's lost create is reconciled against B's own ids, so the old Apollo is NOT taken for the new one", async () => {
    // A: a list without the shared project. B (signs in under the same mounted page): a list that has it.
    svc.list.mockResolvedValue([mine('b1'.repeat(12), 'Zeta')]);
    renderPage();
    await screen.findByText('Zeta');
    svc.list.mockResolvedValue([makeProject({ id: SHARED, name: 'Apollo', role: 'member' })]);
    signIn('b');
    await screen.findByText('Apollo');
    await openForm();

    svc.create.mockRejectedValue(reply(500, { message: 'x' }));
    fill('Apollo');
    await submit(); // the re-read (B's session) shows only the shared Apollo that B already had
    expect(screen.queryByText(/Created “Apollo”/)).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(unresolvedText);
    expect(svc.create).toHaveBeenLastCalledWith({ name: 'Apollo' }, { userId: 'b', token: 't-b' });
    expect(svc.list.mock.calls[svc.list.mock.calls.length - 1][0]).toEqual({ userId: 'b', token: 't-b' });
  });

  it("the same, and B really did create it: a new id next to B's own Apollo is recognised", async () => {
    svc.list.mockResolvedValue([mine('b1'.repeat(12), 'Zeta')]);
    renderPage();
    await screen.findByText('Zeta');
    const old = makeProject({ id: SHARED, name: 'Apollo', role: 'member' });
    svc.list.mockResolvedValue([old]);
    signIn('b');
    await openForm();
    svc.create.mockRejectedValue(networkError());
    svc.list.mockResolvedValue([old, mine('c2'.repeat(12), 'Apollo')]);
    fill('Apollo');
    await submit();
    expect(screen.getByText(/Created “Apollo”/)).toBeTruthy();
  });

  it("B signs in under the mounted page: in the very first commit of B's session no form is offered (A's list is not B's baseline), until B's own list answers", async () => {
    const seen: boolean[] = [];
    function Probe() {
      const generation = useAuthStore((st) => st.sessionGeneration);
      // The New project button is shown exactly when the form is offered (its heading is hidden while the fields are closed).
      useLayoutEffect(() => { seen.push(Boolean(screen.queryByRole('button', { name: 'New project' }))); void generation; });
      return null;
    }
    svc.list.mockResolvedValue([mine('b1'.repeat(12), 'Zeta')]);
    render(
      <MemoryRouter initialEntries={['/projects']}>
        <Routes><Route path="/projects" element={<><ProjectsListPage /><Probe /></>} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('button', { name: 'New project' });
    svc.list.mockReturnValue(new Promise(() => undefined)); // B's list never answers
    seen.length = 0;
    await act(async () => { signIn('b'); });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((offered) => !offered)).toBe(true);
  });

  it('after a create, a failed reload leaves only a saved copy: the form is not offered again on the older snapshot', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'New project' });
    svc.create.mockResolvedValueOnce(created('Apollo', 'c4'.repeat(12)));
    svc.list.mockRejectedValue(networkError()); // the reload after the create cannot reach the server
    fill('Apollo');
    await submit();
    await settle();
    expectNoForm();
  });

  it('a baseline that belongs to another session is no baseline: nothing is sent', async () => {
    const stale = useAuthStore.getState().sessionGeneration;
    signIn('b'); // the session moved on; the form is still handed A's snapshot
    render(
      <MemoryRouter>
        <NewProjectForm baseline={{ generation: stale, ids: [] }} onChanged={vi.fn()} />
      </MemoryRouter>,
    );
    fill('Apollo');
    await submit();
    await clickCreate();
    expect(svc.create).not.toHaveBeenCalled();
    expect(svc.list).not.toHaveBeenCalled();
  });

  it('a project this form just made is never mistaken for the next one while the page list has not reloaded', async () => {
    svc.list.mockResolvedValueOnce([]).mockReturnValue(new Promise(() => undefined)); // the reload after the first create never answers
    renderPage();
    await openForm();
    svc.create.mockResolvedValueOnce(created('Apollo', 'c3'.repeat(12)));
    fill('Apollo');
    await submit();
    expect(screen.getByText(/Created “Apollo”/)).toBeTruthy();
    // the page still shows its confirmation on the old list; a second create is lost and the (re-read) list holds only the first Apollo
    svc.list.mockReset();
    svc.list.mockResolvedValue([mine('c3'.repeat(12), 'Apollo')]);
    svc.create.mockRejectedValueOnce(reply(500, { message: 'x' }));
    await openForm(); // a create closes the fields, so the person opens them again
    fill('Apollo');
    await submit();
    expect(screen.queryByText(/Created “Apollo”.*Open it/)).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(unresolvedText);
  });
});

const PID_X = 'f0'.repeat(12);
