import 'fake-indexeddb/auto';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Leave (project page), remove a member and transfer ownership (members page) through the real pages, hooks, write infrastructure,
// cache and auth store (fake-indexeddb); only the HTTP service is replaced. The wire shapes are proven in
// projectMembership.contract.test.ts and, against the real server app, in halotasks-server/tests. Not proven: a real server, a real
// browser (see the browser run), real MongoDB.
const svc = vi.hoisted(() => ({
  list: vi.fn(), get: vi.fn(), getAnswer: vi.fn(), members: vi.fn(), membersAnswer: vi.fn(),
  update: vi.fn(), archive: vi.fn(), unarchive: vi.fn(), create: vi.fn(), leave: vi.fn(), removeMember: vi.fn(), transferOwnership: vi.fn(),
  invite: vi.fn(), invitationsAnswer: vi.fn(), revokeInvitation: vi.fn(),
}));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectDetailPage from './ProjectDetailPage';
import ProjectMembersPage from './ProjectMembersPage';
import { clearProjectCache, projectKeys, readProjectCache, writeProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { useAuthStore } from '../store/authStore';
import { offlineDb } from '../offline/db';
import { httpError, makeMember, makeProject, networkError, PID, projectNotFoundError, resetAuth, setOnline, settle, signIn } from './testSupport';

const OTHER = 'b'.repeat(24);
const SESSION_A = { userId: 'a', token: 't-a' };
const SESSION_B = { userId: 'b', token: 't-b' };
const withBody = (status: number, data: unknown) => Object.assign(httpError(status), { response: { status, data, statusText: '', headers: {}, config: {} } });
const FORBIDDEN = withBody(403, { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' });
const ARCHIVED = withBody(409, { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' });
const MEMBER_NOT_FOUND = withBody(404, { message: 'Member not found' });
const OWNER_CANNOT_LEAVE = withBody(409, { code: 'OWNER_CANNOT_LEAVE', message: 'Transfer ownership to another member before leaving' });
const UNAVAILABLE = withBody(503, { code: 'TRANSACTIONS_UNAVAILABLE', message: 'This change is not available on this server' });
const archivedOver = { status: 'archived', archivedAt: '2026-11-03T00:00:00.000Z' };

const me = (role: 'owner' | 'member') => makeMember({ userId: 'a', name: 'Me', role });
const bea = makeMember({ userId: 'b'.repeat(24), name: 'Bea', role: 'member' });
const cy = makeMember({ userId: 'c'.repeat(24), name: 'Cy', role: 'member' });
const ownerRows = () => [me('owner'), bea, cy];
const project = (over: Record<string, unknown> = {}) => makeProject(over);
const inList = (rows: unknown[]) => ({ status: 200, data: { members: rows } });

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/projects" element={<p>THE PROJECT LIST</p>} />
        <Route path="/projects/:projectId" element={<ProjectDetailPage />} />
        <Route path="/projects/:projectId/members" element={<ProjectMembersPage />} />
      </Routes>
    </MemoryRouter>,
  );
const membersPage = async (role: 'owner' | 'member' = 'owner', over: Record<string, unknown> = {}) => {
  svc.get.mockResolvedValue(project({ role, ...over }));
  svc.members.mockResolvedValue(role === 'owner' ? ownerRows() : [me('member'), makeMember({ userId: 'z'.repeat(24), name: 'Zed', role: 'owner' }), bea]);
  renderAt(`/projects/${PID}/members`);
  await screen.findByRole('list', { name: 'Members' });
  await settle();
};
const detailPage = async (role: 'owner' | 'member' = 'member', over: Record<string, unknown> = {}) => {
  svc.get.mockResolvedValue(project({ role, ...over }));
  renderAt(`/projects/${PID}`);
  await screen.findByRole('heading', { level: 1 });
  await settle();
};
const click = async (target: string | RegExp | HTMLElement) => { await act(async () => { fireEvent.click(typeof target === 'string' || target instanceof RegExp ? screen.getByRole('button', { name: target }) : target); }); await settle(); };
const openMenu = async (who: string) => { await click(within(rowOf(who)).getByRole('button', { name: `Actions for ${who}` })); };
const choose = async (who: string, name: string) => { await openMenu(who); await click(within(rowOf(who)).getByRole('button', { name })); };
const triggers = () => screen.queryAllByRole('button', { name: /^Actions for / }) as HTMLButtonElement[];
/** Opens every member's "..." menu and says whether every Remove / Make owner inside is disabled (and that there are some). */
const allOwnerActionsDisabled = async () => {
  for (const trigger of triggers()) await click(trigger);
  const items = screen.queryAllByRole('button').filter((b) => /^(Remove|Make owner…)$/.test(b.textContent ?? '')) as HTMLButtonElement[];
  return items.length > 0 && items.every((b) => b.disabled);
};
const queryButton = (name: string | RegExp) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const rowOf = (name: string) => screen.getByText(name).closest('li') as HTMLElement;
const storageKeys = async () => {
  const keys: string[] = [];
  await offlineDb.removeWhere((key) => { keys.push(key); return false; });
  return keys.sort();
};

beforeEach(async () => {
  for (const fn of Object.values(svc)) fn.mockReset();
  // By default the whole-response re-reads answer what the display reads would, wrapped in the pinned envelope.
  svc.getAnswer.mockImplementation(async (...args: unknown[]) => ({ status: 200, data: { project: await svc.get(...args) } }));
  svc.membersAnswer.mockImplementation(async (...args: unknown[]) => ({ status: 200, data: { members: await svc.members(...args) } }));
  svc.invitationsAnswer.mockResolvedValue({ status: 200, data: { invitations: [] } }); // the invitations section has its own tests (Invitations.test.tsx)
  svc.list.mockResolvedValue([]);
  setOnline(true);
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('members page: who is offered Remove and Make owner (only on the server\'s own answer, never a saved copy)', () => {
  it('a fresh owner on an active project: both actions for every other member, none on their own row', async () => {
    await membersPage('owner');
    expect(triggers().map((b) => b.getAttribute('aria-label'))).toEqual(['Actions for Bea', 'Actions for Cy']);
    await openMenu('Bea');
    expect(within(rowOf('Bea')).getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(within(rowOf('Bea')).getByRole('button', { name: 'Make owner…' })).toBeTruthy();
    await openMenu('Cy');
    expect(within(rowOf('Cy')).getByRole('button', { name: 'Remove' })).toBeTruthy();
    expect(within(rowOf('Me')).queryAllByRole('button')).toEqual([]);
  });

  it('each member is one row with a role tag and the join date; the owner row has no menu and a member row has one', async () => {
    await membersPage('owner');
    const rows = within(screen.getByRole('list', { name: 'Members' })).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rowOf('Me')).getByText('owner')).toBeTruthy();
    expect(within(rowOf('Bea')).getByText('member')).toBeTruthy();
    expect(within(rowOf('Bea')).getByText(/^Joined /)).toBeTruthy();
    expect(within(rowOf('Me')).queryByRole('button')).toBeNull();
  });

  it('the "..." menu starts closed, Escape closes it and returns the focus, and choosing an action closes it', async () => {
    await membersPage('owner');
    expect(within(rowOf('Bea')).queryByRole('button', { name: 'Remove' })).toBeNull();
    await openMenu('Bea');
    const trigger = within(rowOf('Bea')).getByRole('button', { name: 'Actions for Bea' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    await act(async () => { fireEvent.keyDown(within(rowOf('Bea')).getByRole('button', { name: 'Remove' }), { key: 'Escape' }); });
    expect(within(rowOf('Bea')).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await choose('Bea', 'Remove');
    expect(within(rowOf('Bea')).queryByRole('button', { name: 'Make owner…' })).toBeNull(); // the menu closed
    expect(within(rowOf('Bea')).getByRole('group', { name: 'Confirm removal' })).toBeTruthy(); // the confirmation opens under that row
    expect(within(rowOf('Cy')).queryByRole('group')).toBeNull();
    expect(svc.removeMember).not.toHaveBeenCalled(); // choosing from the menu only asks; nothing is sent
  });

  it('a member sees the list and no controls', async () => {
    await membersPage('member');
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('an owner on an archived project sees the actions disabled, with the reason and a way to unarchive', async () => {
    await membersPage('owner', archivedOver);
    expect(triggers()).toHaveLength(2); // one menu for Bea and one for Cy
    await openMenu('Bea');
    await openMenu('Cy');
    const actions = screen.getAllByRole('button').filter((b) => /^(Remove|Make owner…)$/.test(b.textContent ?? ''));
    expect(actions).toHaveLength(4); // Remove and Make owner for Bea and for Cy
    for (const action of actions) expect((action as HTMLButtonElement).disabled).toBe(true);
    // Two notices say it (the members one and the invitations one); both link back to the project page, where Unarchive is.
    const links = screen.getAllByText(/Unarchive it/).map((node) => node.closest('a')?.getAttribute('href'));
    expect(links).toEqual([`/projects/${PID}`, `/projects/${PID}`]);
  });

  it('a saved copy (offline) shows the list and never an enabled control, even when the copy says owner', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), project({ role: 'owner' }));
    await writeProjectCache('a', projectKeys.members('a', PID), ownerRows());
    setOnline(false);
    renderAt(`/projects/${PID}/members`);
    expect(await screen.findByText('Bea')).toBeTruthy();
    await settle();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(screen.getByText(/saved/i)).toBeTruthy();
  });

  it('going offline closes the controls (the page now shows its saved copy: read only); nothing is sent or stored', async () => {
    await membersPage('owner');
    const before = await storageKeys();
    await act(async () => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    await settle();
    expect(screen.queryAllByRole('button')).toEqual([]);
    expect(svc.removeMember).not.toHaveBeenCalled();
    expect(svc.transferOwnership).not.toHaveBeenCalled();
    expect((await storageKeys()).filter((key) => !before.includes(key))).toEqual([]);
  });
});

describe('remove a member', () => {
  it('asks first, naming the person; Cancel has the focus, sends nothing and Escape closes it', async () => {
    await membersPage('owner');
    await choose('Bea', 'Remove');
    const group = screen.getByRole('group', { name: 'Confirm removal' });
    expect(group.textContent).toMatch(/Remove Bea from “Apollo”/);
    expect(document.activeElement).toBe(within(group).getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Confirm removal' })).toBeNull();
    await choose('Bea', 'Remove');
    await click('Cancel');
    expect(svc.removeMember).not.toHaveBeenCalled();
  });

  it('confirming sends one request bound to the session, then the member list is read again', async () => {
    await membersPage('owner');
    svc.removeMember.mockResolvedValue({ status: 204, data: '' });
    svc.members.mockResolvedValue([me('owner'), cy]);
    await choose('Bea', 'Remove');
    await click('Remove Bea');
    expect(svc.removeMember).toHaveBeenCalledTimes(1);
    expect(svc.removeMember).toHaveBeenCalledWith(PID, bea.userId, SESSION_A);
    expect(screen.getByText('Bea was removed.')).toBeTruthy();
    expect(screen.queryByText('Bea')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Confirm removal' })).toBeNull();
  });

  it.each([
    ['Member not found', MEMBER_NOT_FOUND, /no longer a member of this project/, true],
    ['403', FORBIDDEN, /no longer have permission/, true],
    ['409 archived', ARCHIVED, /archived/, true],
    ['503 transactions unavailable', UNAVAILABLE, /isn't available on this server right now/, false],
  ])('%s: pinned refusal, the person is told, nothing is claimed removed', async (_label, error, text, reads) => {
    await membersPage('owner');
    svc.removeMember.mockRejectedValue(error);
    const before = { get: svc.get.mock.calls.length, members: svc.members.mock.calls.length };
    await choose('Bea', 'Remove');
    await click('Remove Bea');
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText('Bea was removed.')).toBeNull();
    expect(svc.removeMember).toHaveBeenCalledTimes(1);
    // A refusal that says the page may be out of date makes it read again; one that says nothing about that does not.
    expect(svc.get.mock.calls.length > before.get).toBe(reads);
    expect(svc.members.mock.calls.length > before.members).toBe(reads);
  });

  it('the exact "Project not found": the person is told and the project is read again (which cleans up)', async () => {
    await membersPage('owner');
    svc.removeMember.mockRejectedValue(projectNotFoundError());
    svc.get.mockRejectedValue(projectNotFoundError());
    await choose('Bea', 'Remove');
    await click('Remove Bea');
    expect(screen.getByText(/no longer a member of this project/)).toBeTruthy();
  });

  describe('an answer that is not a pinned success or refusal: the same session re-reads the member list', () => {
    const lost = (error: unknown = networkError()) => svc.removeMember.mockRejectedValue(error);
    const start = async () => {
      await membersPage('owner');
      await choose('Bea', 'Remove');
      svc.membersAnswer.mockReset();
    };

    it.each([['a lost answer', networkError()], ['a 500', httpError(500)], ['a 404 of another message', httpError(404, 'Not found')], ['a 429', httpError(429, 'Too many')]])(
      '%s, and the list no longer has the person: reported as done, with ONE write call',
      async (_label, error) => {
        await start();
        lost(error);
        svc.membersAnswer.mockResolvedValue(inList([me('owner'), cy]));
        await click('Remove Bea');
        expect(svc.removeMember).toHaveBeenCalledTimes(1);
        expect(svc.membersAnswer).toHaveBeenLastCalledWith(PID, SESSION_A);
        expect(screen.getByText('Bea was removed.')).toBeTruthy();
      },
    );

    it('a 200 with a body is not the pinned success: re-read decides', async () => {
      await start();
      svc.removeMember.mockResolvedValue({ status: 200, data: { removed: true } });
      svc.membersAnswer.mockResolvedValue(inList([me('owner'), cy]));
      await click('Remove Bea');
      expect(svc.membersAnswer).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Bea was removed.')).toBeTruthy();
    });

    it('the list still has the person: "not applied", trying again is offered (the server repeats a removal harmlessly)', async () => {
      await start();
      lost();
      svc.membersAnswer.mockResolvedValue(inList(ownerRows()));
      await click('Remove Bea');
      expect(screen.getByText(/doesn't appear to have been made/)).toBeTruthy();
      expect(screen.queryByText('Bea was removed.')).toBeNull();
      await choose('Bea', 'Remove');
      svc.removeMember.mockResolvedValue({ status: 204, data: '' });
      await click('Remove Bea');
      expect(svc.removeMember).toHaveBeenCalledTimes(2); // only the person's own second try
    });

    it('the re-read fails too: explicit unresolved state, controls closed, Check again; never a second write', async () => {
      await start();
      lost();
      svc.membersAnswer.mockRejectedValue(networkError());
      await click('Remove Bea');
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(await allOwnerActionsDisabled()).toBe(true);
      expect(svc.removeMember).toHaveBeenCalledTimes(1);
      svc.membersAnswer.mockResolvedValue(inList([me('owner'), cy]));
      await click('Check again');
      expect(screen.getByText('Bea was removed.')).toBeTruthy();
      expect(svc.removeMember).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['an extra outer key', { status: 200, data: { members: [me('owner'), cy], extra: 1 } }],
      ['an extra key in a row', { status: 200, data: { members: [me('owner'), { ...cy, email: 'c@x.test' }] } }],
      ['no members key', { status: 200, data: [me('owner'), cy] }],
      ['a status other than 200', { status: 204, data: { members: [me('owner'), cy] } }],
      ['a valid list without the caller (no evidence)', { status: 200, data: { members: [cy] } }],
    ])('%s: no evidence, unresolved, never "removed"', async (_label, whole) => {
      await start();
      lost();
      svc.membersAnswer.mockResolvedValue(whole);
      await click('Remove Bea');
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(screen.queryByText('Bea was removed.')).toBeNull();
      expect(screen.queryByText(/doesn't appear to have been made/)).toBeNull();
    });
  });
});

describe('transfer ownership', () => {
  const openPanel = async (who = 'Bea') => {
    await choose(who, 'Make owner…');
    return screen.getByRole('group', { name: 'Confirm ownership transfer' });
  };
  const typeName = (value: string) => fireEvent.change(screen.getByLabelText('Type the project name to confirm'), { target: { value } });

  it('states the consequence and keeps the button disabled until the project name is typed exactly; Cancel does nothing', async () => {
    await membersPage('owner');
    const group = await openPanel();
    expect(group.textContent).toMatch(/You will become a member, and only Bea can give ownership back/);
    expect(document.activeElement).toBe(within(group).getByRole('button', { name: 'Cancel' }));
    const confirm = () => within(screen.getByRole('group', { name: 'Confirm ownership transfer' })).getByRole('button', { name: 'Transfer ownership' }) as HTMLButtonElement;
    expect(confirm().disabled).toBe(true);
    for (const wrong of ['apollo', 'Apollo 2', 'Apoll', 'Bea']) {
      typeName(wrong);
      expect(confirm().disabled).toBe(true);
    }
    typeName('Apollo');
    expect(confirm().disabled).toBe(false);
    typeName('Apollo '); // surrounding spaces are not part of the name
    expect(confirm().disabled).toBe(false);
    await click('Cancel');
    expect(svc.transferOwnership).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Confirm ownership transfer' })).toBeNull();
  });

  it('Escape closes the panel; a click on a disabled confirm sends nothing', async () => {
    await membersPage('owner');
    const group = await openPanel();
    fireEvent.click(within(group).getByRole('button', { name: 'Transfer ownership' }));
    expect(svc.transferOwnership).not.toHaveBeenCalled();
    fireEvent.keyDown(group, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: 'Confirm ownership transfer' })).toBeNull();
  });

  it('confirming sends ONE request bound to the session with the chosen member', async () => {
    await membersPage('owner');
    svc.transferOwnership.mockResolvedValue({ status: 204, data: '' });
    await openPanel();
    typeName('Apollo');
    await click('Transfer ownership');
    expect(svc.transferOwnership).toHaveBeenCalledTimes(1);
    expect(svc.transferOwnership).toHaveBeenCalledWith(PID, bea.userId, SESSION_A);
    expect(screen.getByText('Ownership passed to Bea. You are now a member.')).toBeTruthy();
  });

  describe('after it succeeds the caller\'s owner state is dropped at once and no owner control returns until the server confirms the role', () => {
    const transferred = async () => {
      await membersPage('owner');
      svc.transferOwnership.mockResolvedValue({ status: 204, data: '' });
      await openPanel();
      typeName('Apollo');
    };

    it('while the re-read has not answered: no Remove, no Make owner, nothing that says owner', async () => {
      await transferred();
      svc.get.mockReturnValue(new Promise(() => undefined));
      svc.members.mockReturnValue(new Promise(() => undefined));
      await click('Transfer ownership');
      expect(screen.getByText('Ownership passed to Bea. You are now a member.')).toBeTruthy();
      expect(triggers()).toEqual([]);
      expect(queryButton(/Remove/)).toBeNull();
      expect(queryButton('Make owner…')).toBeNull();
      expect(screen.queryByRole('group')).toBeNull();
    });

    it('the re-read confirms member: still no owner control, and the saved copies stop saying owner', async () => {
      await writeProjectCache('a', projectKeys.list('a'), [project({ role: 'owner' }), project({ id: 'o'.repeat(24), name: 'Other', role: 'owner' })]);
      await transferred();
      svc.get.mockResolvedValue(project({ role: 'member' }));
      svc.members.mockResolvedValue([makeMember({ userId: 'a', name: 'Me', role: 'member' }), makeMember({ userId: bea.userId, name: 'Bea', role: 'owner' }), cy]);
      await click('Transfer ownership');
      expect(triggers()).toEqual([]);
      expect(queryButton(/Remove/)).toBeNull();
      expect(queryButton('Make owner…')).toBeNull();
      const list = (await readProjectCache<Array<{ id: string; role: string }>>('a', projectKeys.list('a')))!.data;
      expect(list.find((p) => p.id === PID)?.role).toBe('member');
      expect(list.find((p) => p.id !== PID)?.role).toBe('owner'); // only this project
      expect((await readProjectCache<{ role: string }>('a', projectKeys.detail('a', PID)))?.data.role).toBe('member');
    });

    it('only a FRESH read that says owner again brings the controls back', async () => {
      await transferred();
      let release!: (value: unknown) => void;
      svc.get.mockReturnValue(new Promise((resolve) => (release = resolve)));
      await click('Transfer ownership');
      expect(triggers()).toEqual([]);
      await act(async () => { release(project({ role: 'owner' })); });
      await settle();
      expect(triggers().length).toBeGreaterThan(0);
    });
  });

  it.each([
    ['Member not found', MEMBER_NOT_FOUND, /no longer a member of this project/],
    ['ALREADY_OWNER', withBody(409, { code: 'ALREADY_OWNER', message: 'You already own this project' }), /already own/],
    ['403 (no longer the owner)', FORBIDDEN, /no longer have permission/],
    ['409 archived', ARCHIVED, /archived/],
    ['503 unavailable', UNAVAILABLE, /isn't available on this server right now/],
    ['400 validation', withBody(400, { message: 'userId must be a user id' }), /userId must be a user id/],
  ])('%s: pinned refusal, the person is told, the caller is NOT demoted on screen', async (_label, error, text) => {
    await membersPage('owner');
    svc.transferOwnership.mockRejectedValue(error);
    await openPanel();
    typeName('Apollo');
    await click('Transfer ownership');
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.queryByText(/Ownership passed/)).toBeNull();
    expect(svc.transferOwnership).toHaveBeenCalledTimes(1);
  });

  describe('an answer that is not a pinned success or refusal', () => {
    const start = async () => {
      await membersPage('owner');
      svc.transferOwnership.mockRejectedValue(networkError());
      await openPanel();
      typeName('Apollo');
      svc.membersAnswer.mockReset();
    };

    it('the list shows Bea as owner and the caller as member: applied; the owner controls go', async () => {
      await start();
      svc.membersAnswer.mockResolvedValue(inList([makeMember({ userId: 'a', name: 'Me', role: 'member' }), makeMember({ userId: bea.userId, name: 'Bea', role: 'owner' }), cy]));
      svc.get.mockReturnValue(new Promise(() => undefined));
      await click('Transfer ownership');
      expect(svc.membersAnswer).toHaveBeenLastCalledWith(PID, SESSION_A);
      expect(screen.getByText('Ownership passed to Bea. You are now a member.')).toBeTruthy();
      expect(triggers()).toEqual([]);
      expect(queryButton('Make owner…')).toBeNull();
      expect(svc.transferOwnership).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['the caller is still the owner', [me('owner'), bea, cy]],
      ['someone else became the owner (not provably this request)', [makeMember({ userId: 'a', name: 'Me', role: 'member' }), bea, makeMember({ userId: cy.userId, name: 'Cy', role: 'owner' })]],
    ])('%s: never "not applied" and never a retry; stays unresolved (a lost request may still land)', async (_label, rows) => {
      await start();
      svc.membersAnswer.mockResolvedValue(inList(rows));
      await click('Transfer ownership');
      expect(screen.getByText(/doesn't show the change yet, but it may still arrive/)).toBeTruthy();
      expect(screen.queryByText(/doesn't appear to have been made/)).toBeNull();
      expect(screen.queryByText(/Ownership passed/)).toBeNull();
      expect(await allOwnerActionsDisabled()).toBe(true);
      expect(svc.transferOwnership).toHaveBeenCalledTimes(1);
    });

    it('the re-read fails: unresolved with Check again, and Check again never sends the request again', async () => {
      await start();
      svc.membersAnswer.mockRejectedValue(networkError());
      await click('Transfer ownership');
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      await click('Check again');
      expect(svc.transferOwnership).toHaveBeenCalledTimes(1);
    });

    it('an extra key in the whole response is no evidence', async () => {
      await start();
      svc.membersAnswer.mockResolvedValue({ status: 200, data: { members: [makeMember({ userId: 'a', name: 'Me', role: 'member' }), makeMember({ userId: bea.userId, name: 'Bea', role: 'owner' })], extra: true } });
      await click('Transfer ownership');
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(screen.queryByText(/Ownership passed/)).toBeNull();
    });
  });
});

describe('leave (project page)', () => {
  const seeded = async () => {
    await writeProjectCache('a', projectKeys.list('a'), [project(), project({ id: 'o'.repeat(24), name: 'Other' })]);
    await writeProjectCache('a', projectKeys.members('a', PID), [me('member')]);
  };
  const confirm = async () => { await click('Leave project…'); await click('Leave project'); };

  it('a member on a fresh answer is offered Leave, on an archived project too; an owner is not, and is pointed at the transfer', async () => {
    await detailPage('member');
    expect(button('Leave project…')).toBeTruthy();
    document.body.innerHTML = '';
    await detailPage('member', archivedOver);
    expect(queryButton('Leave project…')).not.toBeNull();
  });

  it('an owner has no Leave and a link to the members page', async () => {
    await detailPage('owner');
    expect(queryButton('Leave project…')).toBeNull();
    expect(screen.getByText(/can't leave it/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Transfer ownership' }).getAttribute('href')).toBe(`/projects/${PID}/members`);
  });

  it('a saved copy (offline) never offers Leave', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), project({ role: 'member' }));
    setOnline(false);
    renderAt(`/projects/${PID}`);
    expect(await screen.findByRole('heading', { level: 1 })).toBeTruthy();
    await settle();
    expect(queryButton(/Leave/)).toBeNull();
  });

  it('going offline closes Leave (the page now shows its saved copy: read only), and nothing is sent', async () => {
    await detailPage('member');
    expect(queryButton('Leave project…')).not.toBeNull();
    await act(async () => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    await settle();
    expect(queryButton(/Leave/)).toBeNull();
    expect(svc.leave).not.toHaveBeenCalled();
  });

  it('asks first; Cancel sends nothing', async () => {
    await detailPage('member');
    await click('Leave project…');
    expect(screen.getByRole('group', { name: 'Confirm leaving' }).textContent).toMatch(/Leave “Apollo”\?/);
    await click('Cancel');
    expect(svc.leave).not.toHaveBeenCalled();
  });

  it('a 204: one request bound to the session; this account\'s copies of the project, including its list entry, go; back to the list', async () => {
    await seeded();
    await writeProjectCache('a', projectKeys.detail('a', PID), project({ role: 'member' }));
    await detailPage('member');
    svc.leave.mockResolvedValue({ status: 204, data: '' });
    await confirm();
    expect(svc.leave).toHaveBeenCalledTimes(1);
    expect(svc.leave).toHaveBeenCalledWith(PID, SESSION_A);
    expect(screen.getByText('THE PROJECT LIST')).toBeTruthy();
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).toBeNull();
    expect(await readProjectCache('a', projectKeys.members('a', PID))).toBeNull();
    const list = (await readProjectCache<Array<{ id: string }>>('a', projectKeys.list('a')))!.data;
    expect(list.map((p) => p.id)).toEqual(['o'.repeat(24)]);
  });

  it('leaving an archived project works the same', async () => {
    await detailPage('member', archivedOver);
    svc.leave.mockResolvedValue({ status: 204, data: '' });
    await confirm();
    expect(svc.leave).toHaveBeenCalledTimes(1);
    expect(screen.getByText('THE PROJECT LIST')).toBeTruthy();
  });

  it('the exact "Project not found" (already out) is the same as left: cleanup and back to the list', async () => {
    await seeded();
    await detailPage('member');
    svc.leave.mockRejectedValue(projectNotFoundError());
    await confirm();
    expect(screen.getByText('THE PROJECT LIST')).toBeTruthy();
    expect(((await readProjectCache<Array<{ id: string }>>('a', projectKeys.list('a')))!.data).map((p) => p.id)).toEqual(['o'.repeat(24)]);
  });

  it('OWNER_CANNOT_LEAVE (the role changed): the person is told, nothing is removed, the page reads again', async () => {
    await seeded();
    await detailPage('member');
    svc.leave.mockRejectedValue(OWNER_CANNOT_LEAVE);
    const reads = svc.get.mock.calls.length;
    await confirm();
    expect(screen.getByText(/Transfer ownership to another member before leaving/)).toBeTruthy();
    expect(screen.queryByText('THE PROJECT LIST')).toBeNull();
    expect(svc.get.mock.calls.length).toBeGreaterThan(reads);
    expect(await readProjectCache('a', projectKeys.members('a', PID))).not.toBeNull();
  });

  it('503 unavailable: told, nothing removed, no navigation', async () => {
    await seeded();
    await detailPage('member');
    svc.leave.mockRejectedValue(UNAVAILABLE);
    await confirm();
    expect(screen.getByText(/isn't available on this server right now/)).toBeTruthy();
    expect(screen.queryByText('THE PROJECT LIST')).toBeNull();
    expect(await readProjectCache('a', projectKeys.members('a', PID))).not.toBeNull();
  });

  describe('an answer that is not a pinned success or refusal', () => {
    it('the re-read says "Project not found": out, cleanup, back to the list', async () => {
      await seeded();
      await detailPage('member');
      svc.leave.mockRejectedValue(networkError());
      svc.getAnswer.mockRejectedValue(projectNotFoundError());
      await confirm();
      expect(svc.getAnswer).toHaveBeenLastCalledWith(PID, SESSION_A);
      expect(screen.getByText('THE PROJECT LIST')).toBeTruthy();
      expect(await readProjectCache('a', projectKeys.members('a', PID))).toBeNull();
    });

    it('the re-read still shows a member: "not applied", trying again is offered, nothing removed', async () => {
      await seeded();
      await detailPage('member');
      svc.leave.mockRejectedValueOnce(networkError());
      await confirm();
      expect(screen.getByText(/doesn't appear to have been made/)).toBeTruthy();
      expect(screen.queryByText('THE PROJECT LIST')).toBeNull();
      expect(await readProjectCache('a', projectKeys.members('a', PID))).not.toBeNull();
      svc.leave.mockResolvedValue({ status: 204, data: '' });
      await click('Leave project'); // the confirmation is still open, and the person's own second try is allowed
      expect(svc.leave).toHaveBeenCalledTimes(2);
      expect(screen.getByText('THE PROJECT LIST')).toBeTruthy();
    });

    it('the re-read fails: unresolved with Check again; nothing removed, never a second request', async () => {
      await seeded();
      await detailPage('member');
      svc.leave.mockRejectedValue(networkError());
      svc.getAnswer.mockRejectedValue(networkError());
      await confirm();
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(button('Leave project').disabled).toBe(true);
      svc.getAnswer.mockRejectedValue(projectNotFoundError());
      await click('Check again');
      expect(svc.leave).toHaveBeenCalledTimes(1);
      expect(screen.getByText('THE PROJECT LIST')).toBeTruthy();
    });

    it.each([
      ['an extra outer key', { status: 200, data: { project: project({ role: 'member' }), extra: 1 } }],
      ['another project\'s id', { status: 200, data: { project: project({ role: 'member', id: 'f'.repeat(24) }) } }],
      ['a malformed project', { status: 200, data: { project: { id: PID } } }],
      ['a status other than 200', { status: 204, data: { project: project({ role: 'member' }) } }],
    ])('%s is no evidence: unresolved, never "not applied", never "left"', async (_label, whole) => {
      await seeded();
      await detailPage('member');
      svc.leave.mockRejectedValue(networkError());
      svc.getAnswer.mockResolvedValue(whole);
      await confirm();
      expect(screen.getByText(/couldn't confirm whether the change was made/)).toBeTruthy();
      expect(screen.queryByText(/doesn't appear to have been made/)).toBeNull();
      expect(screen.queryByText('THE PROJECT LIST')).toBeNull();
      expect(await readProjectCache('a', projectKeys.members('a', PID))).not.toBeNull();
    });

    it('a valid view of an owner (the role changed meanwhile) is a view, not "left": not applied, and nothing is removed', async () => {
      await seeded();
      await detailPage('member');
      svc.leave.mockRejectedValue(networkError());
      svc.get.mockResolvedValue(project({ role: 'owner' }));
      await confirm();
      expect(screen.queryByText('THE PROJECT LIST')).toBeNull();
      expect(await readProjectCache('a', projectKeys.members('a', PID))).not.toBeNull();
    });
  });
});

describe('account safety', () => {
  it('A\'s transfer is pending when B signs in: A\'s late answer changes nothing for B, and B\'s own write is not blocked by it', async () => {
    await membersPage('owner');
    let release!: (value: unknown) => void;
    svc.transferOwnership.mockReturnValue(new Promise((resolve) => (release = resolve)));
    await choose('Bea', 'Make owner…');
    fireEvent.change(screen.getByLabelText('Type the project name to confirm'), { target: { value: 'Apollo' } });
    await click('Transfer ownership');
    expect(svc.transferOwnership).toHaveBeenCalledTimes(1);

    // B signs in on the same mounted page; B owns this project in this test.
    svc.get.mockResolvedValue(project({ role: 'owner' }));
    svc.members.mockResolvedValue([makeMember({ userId: 'b', name: 'Bee', role: 'owner' }), bea, cy]);
    await act(async () => { useAuthStore.getState().setAuth({ token: 't-b', user: { id: 'b', name: 'B', email: 'b@x.test' } }); });
    await settle();
    expect(screen.queryByText(/Ownership passed/)).toBeNull();
    const reads = { get: svc.get.mock.calls.length, members: svc.members.mock.calls.length };

    await act(async () => { release({ status: 204, data: '' }); });
    await settle();
    expect(screen.queryByText(/Ownership passed/)).toBeNull();
    expect(svc.get.mock.calls.length).toBe(reads.get); // A's answer does not invalidate or re-read anything of B's
    expect(svc.members.mock.calls.length).toBe(reads.members);
    expect(triggers().length).toBeGreaterThan(0); // B is still the owner on B's own answer

    svc.removeMember.mockResolvedValue({ status: 204, data: '' });
    await choose('Cy', 'Remove');
    await click('Remove Cy');
    expect(svc.removeMember).toHaveBeenCalledWith(PID, cy.userId, SESSION_B);
  });

  it('A\'s leave is pending when B signs in: A\'s late 204 neither navigates B away nor touches B\'s saved copies', async () => {
    await detailPage('member');
    let release!: (value: unknown) => void;
    svc.leave.mockReturnValue(new Promise((resolve) => (release = resolve)));
    await click('Leave project…');
    await click('Leave project');
    await act(async () => { useAuthStore.getState().setAuth({ token: 't-b', user: { id: 'b', name: 'B', email: 'b@x.test' } }); });
    await settle();
    await writeProjectCache('b', projectKeys.members('b', PID), [makeMember({ userId: 'b', role: 'member' })]);
    await act(async () => { release({ status: 204, data: '' }); });
    await settle();
    expect(screen.queryByText('THE PROJECT LIST')).toBeNull();
    expect(await readProjectCache('b', projectKeys.members('b', PID))).not.toBeNull();
  });

  it('a project write never touches the personal tasks key, and a refused write stores nothing', async () => {
    await membersPage('owner');
    const before = await storageKeys();
    svc.removeMember.mockRejectedValue(FORBIDDEN);
    await choose('Bea', 'Remove');
    await click('Remove Bea');
    const after = await storageKeys();
    expect(after.filter((key) => !key.startsWith('project:'))).toEqual(before.filter((key) => !key.startsWith('project:')));
    expect(after.some((key) => /tasks/.test(key))).toBe(false);
  });
});

describe('a confirmation belongs to its project', () => {
  it('an open confirmation is not shown for another project', async () => {
    await membersPage('owner');
    await choose('Bea', 'Remove');
    expect(screen.getByRole('group', { name: 'Confirm removal' })).toBeTruthy();
    const other = 'd'.repeat(24);
    svc.get.mockImplementation(async (id: string) => (id === other ? project({ id: other, role: 'owner', name: 'Other' }) : project({ role: 'owner' })));
    svc.members.mockResolvedValue(ownerRows());
    // Pointing the same page at another project (what navigating between two member pages does).
    document.body.innerHTML = '';
    renderAt(`/projects/${other}/members`);
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    expect(screen.queryByRole('group', { name: 'Confirm removal' })).toBeNull();
  });
});
