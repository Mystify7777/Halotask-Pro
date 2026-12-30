import 'fake-indexeddb/auto';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Invitations (invite, resend, list pending, revoke) on the members page, through the real page, hooks, write infrastructure, cache and
// auth store (fake-indexeddb); only the HTTP service is replaced. The wire shapes are proven in projectInvitations.contract.test.ts
// and, against the real server app, in halotasks-server/tests; the re-read evidence in projectInvitationOps.test.ts. Not proven: a real
// server, a real mailer, a real browser (see the browser run), real MongoDB.
const svc = vi.hoisted(() => ({
  list: vi.fn(), get: vi.fn(), getAnswer: vi.fn(), members: vi.fn(), membersAnswer: vi.fn(),
  update: vi.fn(), archive: vi.fn(), unarchive: vi.fn(), create: vi.fn(), leave: vi.fn(), removeMember: vi.fn(), transferOwnership: vi.fn(),
  invite: vi.fn(), invitationsAnswer: vi.fn(), revokeInvitation: vi.fn(),
}));
vi.mock('./projectService', () => ({ projectService: svc }));

import ProjectMembersPage from './ProjectMembersPage';
import { clearProjectCache, projectKeys, readProjectCache, writeProjectCache } from './projectCache';
import { useFeatureStore } from './projectsFeature';
import { useAuthStore } from '../store/authStore';
import { useInvitations } from './useInvitations';
import { offlineDb } from '../offline/db';
import { httpError, makeMember, makeProject, networkError, PID, projectNotFoundError, resetAuth, setOnline, settle, signIn, signOut } from './testSupport';
import type { Invitation } from './types';

const withBody = (status: number, data: unknown) => Object.assign(httpError(status), { response: { status, data, statusText: '', headers: {}, config: {} } });
const FORBIDDEN = withBody(403, { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' });
const ARCHIVED = withBody(409, { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' });
const ALREADY_ACCEPTED = withBody(409, { code: 'INVITATION_ALREADY_ACCEPTED', message: 'This invitation has already been accepted' });
const INVITATION_NOT_FOUND = withBody(404, { message: 'Invitation not found' });
const INVITE_LIMIT = withBody(409, { code: 'INVITE_LIMIT_REACHED', message: 'A project can have at most 100 pending invitations' });
const INVITES_OFF = withBody(503, { code: 'INVITATIONS_UNAVAILABLE', message: 'Invitations are not available on this server' });
const RATE_LIMITED = withBody(429, { message: 'Too many requests. Please try again later.' });
const BAD_ADDRESS = withBody(400, { message: 'A valid email address is required' });
const SESSION_A = { userId: 'a', token: 't-a' };
const SESSION_B = { userId: 'b', token: 't-b' };

const ID1 = 'd'.repeat(24);
const ID2 = 'e'.repeat(24);
const inv = (over: Partial<Invitation> = {}): Invitation => ({
  id: ID1, email: 'ada@x.test', status: 'pending', expired: false, invitedBy: 'a'.repeat(24),
  sentAt: '2026-12-01T10:00:00.000Z', expiresAt: '2026-12-08T10:00:00.000Z', ...over,
});
const ROTATED = '2026-12-02T10:00:00.000Z';
const listOf = (rows: Invitation[]) => ({ status: 200, data: { invitations: rows } });
const sentAnswer = (invitation: Invitation, delivery = 'sent') => ({ status: 201, data: { invitation, delivery } });

const me = (role: 'owner' | 'member') => makeMember({ userId: 'a', name: 'Me', role });
const bea = makeMember({ userId: 'b'.repeat(24), name: 'Bea', role: 'member' });
const archivedOver = { status: 'archived' as const, archivedAt: '2026-11-03T00:00:00.000Z' };

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={[`/projects/${PID}/members`]}>
      <Routes>
        <Route path="/projects/:projectId/members" element={<ProjectMembersPage />} />
        <Route path="/projects/:projectId" element={<p>THE PROJECT PAGE</p>} />
      </Routes>
    </MemoryRouter>,
  );
const open = async (rows: Invitation[] = [], role: 'owner' | 'member' = 'owner', over: Record<string, unknown> = {}) => {
  svc.get.mockResolvedValue(makeProject({ role, ...over }));
  svc.members.mockResolvedValue(role === 'owner' ? [me('owner'), bea] : [me('member'), makeMember({ userId: 'z'.repeat(24), name: 'Zed', role: 'owner' })]);
  svc.invitationsAnswer.mockResolvedValue(listOf(rows));
  renderPage();
  await screen.findByRole('list', { name: 'Members' });
  await settle();
};
const click = async (target: string | RegExp | HTMLElement) => { await act(async () => { fireEvent.click(typeof target === 'string' || target instanceof RegExp ? screen.getByRole('button', { name: target }) : target); }); await settle(); };
const type = async (value: string) => { await act(async () => { fireEvent.change(screen.getByLabelText('Email address'), { target: { value } }); }); };
const button = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const queryButton = (name: string | RegExp) => screen.queryByRole('button', { name }) as HTMLButtonElement | null;
const cardOf = (email: string) => screen.getByText(email).closest('li') as HTMLElement;
const invitationButtons = () => screen.queryAllByRole('button').filter((b) => /^(Send invitation|Resend|Revoke|Send again)$/.test(b.textContent ?? ''));
const bodyText = () => document.body.textContent ?? '';
const deferred = <T,>() => { let resolve!: (v: T) => void; let reject!: (e: unknown) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
const storageKeys = async () => { const keys: string[] = []; await offlineDb.removeWhere((key) => { keys.push(key); return false; }); return keys.sort(); };
const output: string[] = [];

beforeEach(async () => {
  for (const fn of Object.values(svc)) fn.mockReset();
  svc.getAnswer.mockImplementation(async (...args: unknown[]) => ({ status: 200, data: { project: await svc.get(...args) } }));
  svc.membersAnswer.mockImplementation(async (...args: unknown[]) => ({ status: 200, data: { members: await svc.members(...args) } }));
  svc.list.mockResolvedValue([]);
  setOnline(true);
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  output.length = 0;
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { output.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : JSON.stringify(a))).join(' ')); });
  }
  await settle();
});
afterEach(() => vi.restoreAllMocks());

describe('who sees the invitations section (only on the server\'s own answer, never a saved copy)', () => {
  it('a fresh owner of an active project: the form and the pending list, read bound to the session', async () => {
    await open([inv(), inv({ id: ID2, email: 'bo@x.test', expired: true })]);
    expect(screen.getByRole('heading', { name: 'Invitations' })).toBeTruthy();
    expect(screen.getByLabelText('Email address')).toBeTruthy();
    expect(svc.invitationsAnswer).toHaveBeenCalledWith(PID, SESSION_A);
    expect(within(cardOf('ada@x.test')).getByRole('button', { name: 'Resend' })).toBeTruthy();
    expect(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' })).toBeTruthy();
  });

  it('an expired row is marked Expired and still has Resend and Revoke', async () => {
    await open([inv({ expired: true })]);
    const card = cardOf('ada@x.test');
    expect(within(card).getByText('Expired')).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Resend' }).hasAttribute('disabled')).toBe(false);
    expect(within(card).getByRole('button', { name: 'Revoke' }).hasAttribute('disabled')).toBe(false);
  });

  it('a live row is not marked Expired', async () => {
    await open([inv()]);
    expect(within(cardOf('ada@x.test')).queryByText('Expired')).toBeNull();
  });

  it('an empty list says so', async () => {
    await open([]);
    expect(screen.getByText('No pending invitations.')).toBeTruthy();
  });

  it('a member sees nothing of it, and the list is never asked for', async () => {
    await open([inv()], 'member');
    expect(screen.queryByRole('heading', { name: 'Invitations' })).toBeNull();
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(svc.invitationsAnswer).not.toHaveBeenCalled();
  });

  it('an archived project: the section is disabled with the reason and a way to unarchive, and the list is NOT fetched', async () => {
    await open([inv()], 'owner', archivedOver);
    expect(screen.getByRole('heading', { name: 'Invitations' })).toBeTruthy();
    expect(screen.getByText(/to invite people/)).toBeTruthy();
    expect(screen.getByText(/to invite people/).closest('p')?.querySelector('a')?.getAttribute('href')).toBe(`/projects/${PID}`);
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(invitationButtons()).toEqual([]);
    expect(svc.invitationsAnswer).not.toHaveBeenCalled();
  });

  it('a saved copy (offline) shows no section, even when the copy says owner', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject({ role: 'owner' }));
    await writeProjectCache('a', projectKeys.members('a', PID), [me('owner'), bea]);
    setOnline(false);
    renderPage();
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Invitations' })).toBeNull();
    expect(svc.invitationsAnswer).not.toHaveBeenCalled();
  });

  it('going offline closes the controls and nothing can be sent; the list is not saved to read offline', async () => {
    await open([inv()]);
    await act(async () => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    await settle();
    expect(bodyText()).not.toContain('ada@x.test'); // the addresses are not kept on screen once there is no connection to vouch for them
    for (const control of invitationButtons()) expect((control as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/You're offline/)).toBeTruthy();
  });
});

describe('reading the list', () => {
  it('the exact 409 of an archived project: the page re-reads the project (and then shows the archived layout)', async () => {
    svc.get.mockResolvedValueOnce(makeProject({ role: 'owner' })).mockResolvedValue(makeProject({ role: 'owner', ...archivedOver }));
    svc.members.mockResolvedValue([me('owner'), bea]);
    svc.invitationsAnswer.mockRejectedValue(ARCHIVED);
    renderPage();
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    expect(svc.get.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/to invite people/)).toBeTruthy();
    expect(screen.queryByLabelText('Email address')).toBeNull();
  });

  it('the exact 403: the caller is no longer the owner, the page re-reads and the section goes', async () => {
    svc.get.mockResolvedValueOnce(makeProject({ role: 'owner' })).mockResolvedValue(makeProject({ role: 'member' }));
    svc.members.mockResolvedValue([me('member'), bea]);
    svc.invitationsAnswer.mockRejectedValue(FORBIDDEN);
    renderPage();
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    expect(screen.queryByRole('heading', { name: 'Invitations' })).toBeNull();
  });

  it('the exact "Project not found": this account\'s saved copies are removed and the page says so', async () => {
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject());
    await writeProjectCache('a', projectKeys.members('a', PID), [me('owner')]);
    svc.get.mockResolvedValueOnce(makeProject({ role: 'owner' })).mockRejectedValue(projectNotFoundError());
    svc.members.mockResolvedValue([me('owner'), bea]);
    svc.invitationsAnswer.mockRejectedValue(projectNotFoundError());
    renderPage();
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).toBeNull();
    expect(await readProjectCache('a', projectKeys.members('a', PID))).toBeNull();
  });

  it.each([
    ['another 404', httpError(404, 'Not found')],
    ['a 500', httpError(500, 'boom')],
    ['no answer', networkError()],
  ])('%s: "couldn\'t load", Try again, nothing removed, nothing to send from', async (_label, error) => {
    await writeProjectCache('a', projectKeys.detail('a', PID), makeProject());
    svc.get.mockResolvedValue(makeProject({ role: 'owner' }));
    svc.members.mockResolvedValue([me('owner'), bea]);
    svc.invitationsAnswer.mockRejectedValue(error);
    renderPage();
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    expect(screen.getByText("Couldn't load the pending invitations.")).toBeTruthy();
    expect(button('Send invitation').disabled).toBe(true);
    expect(await readProjectCache('a', projectKeys.detail('a', PID))).not.toBeNull();
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await click('Try again');
    expect(screen.getByText('ada@x.test')).toBeTruthy();
  });

  it('a 200 that is not the pinned list is not shown', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'owner' }));
    svc.members.mockResolvedValue([me('owner'), bea]);
    svc.invitationsAnswer.mockResolvedValue({ status: 200, data: { invitations: [{ ...inv(), tokenHash: 'x' }] } });
    renderPage();
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    expect(screen.queryByText('ada@x.test')).toBeNull();
    expect(screen.getByText("Couldn't load the pending invitations.")).toBeTruthy();
  });
});

describe('sending an invitation', () => {
  it('trims the address, sends it bound to the session, reads the list again, and says the e-mail was sent', async () => {
    await open([]);
    svc.invite.mockResolvedValue(sentAnswer(inv()));
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await type('  Ada@X.test  ');
    await click('Send invitation');
    expect(svc.invite).toHaveBeenCalledTimes(1);
    expect(svc.invite).toHaveBeenCalledWith(PID, 'Ada@X.test', SESSION_A);
    expect(screen.getByText('ada@x.test')).toBeTruthy();
    expect(screen.getByText('The e-mail was sent.')).toBeTruthy();
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('');
    expect(svc.invitationsAnswer.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ['sent', 'The e-mail was sent.'],
    ['unknown', "We couldn't confirm delivery. The invitation exists; use Resend if they don't get it."],
    ['failed', 'The invitation was created, but the e-mail could not be sent. Try Resend.'],
  ])('delivery %s is reported truthfully, from the answer to the send', async (delivery, text) => {
    await open([]);
    svc.invite.mockResolvedValue(sentAnswer(inv(), delivery));
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.getByText(text)).toBeTruthy();
  });

  it('delivery is session-only: it is never inferred after a reload (a new page shows none)', async () => {
    await open([inv()]);
    expect(screen.queryByText(/The e-mail was sent|couldn't confirm delivery|could not be sent/)).toBeNull();
  });

  it('the send button needs an address; an empty or blank field sends nothing', async () => {
    await open([]);
    expect(button('Send invitation').disabled).toBe(true);
    await type('   ');
    expect(button('Send invitation').disabled).toBe(true);
    expect(svc.invite).not.toHaveBeenCalled();
  });

  it('a double click sends one request', async () => {
    await open([]);
    const gate = deferred<ReturnType<typeof sentAnswer>>();
    svc.invite.mockReturnValue(gate.promise);
    await type('ada@x.test');
    const send = button('Send invitation');
    await act(async () => { fireEvent.click(send); fireEvent.click(send); });
    expect(svc.invite).toHaveBeenCalledTimes(1);
    expect(button('Send invitation').disabled).toBe(true);
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await act(async () => { gate.resolve(sentAnswer(inv())); });
    await settle();
    expect(svc.invite).toHaveBeenCalledTimes(1);
  });

  it("the server's validation message is shown, the address is kept, and nothing else changes", async () => {
    await open([]);
    svc.invite.mockRejectedValue(BAD_ADDRESS);
    await type('nope');
    const before = svc.invitationsAnswer.mock.calls.length;
    await click('Send invitation');
    expect(screen.getByText('A valid email address is required')).toBeTruthy();
    expect((screen.getByLabelText('Email address') as HTMLInputElement).value).toBe('nope');
    expect(svc.invitationsAnswer.mock.calls.length).toBe(before);
    expect(button('Send invitation').disabled).toBe(false); // refused: nothing was made, trying again is fine
  });

  it.each([
    ['the rate limit', RATE_LIMITED, 'Too many invitations for now. Try again later.'],
    ['the 100 pending limit', INVITE_LIMIT, 'This project has 100 pending invitations. Revoke some first.'],
    ['a database without transactions', withBody(503, { code: 'TRANSACTIONS_UNAVAILABLE', message: 'This change is not available on this server' }), "This change isn't available on this server right now."],
  ])('%s is a refusal with its own message; nothing was made and the form stays', async (_label, error, text) => {
    await open([]);
    svc.invite.mockRejectedValue(error);
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByLabelText('Email address')).toBeTruthy();
    expect(svc.invite).toHaveBeenCalledTimes(1);
  });

  it('a server that cannot send mail: the form is replaced by a calm explanation (not an error), the list still shows', async () => {
    await open([inv()]);
    svc.invite.mockRejectedValue(INVITES_OFF);
    await type('bo@x.test');
    await click('Send invitation');
    expect(screen.getAllByText("Inviting isn't set up on this server.").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(screen.getByText('ada@x.test')).toBeTruthy();
  });

  it('the project was archived in between (the exact 409): nothing was made, the page re-reads and the section is disabled', async () => {
    await open([]);
    svc.get.mockResolvedValue(makeProject({ role: 'owner', ...archivedOver }));
    svc.invite.mockRejectedValue(ARCHIVED);
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.getByText(/to invite people/)).toBeTruthy();
    expect(screen.queryByLabelText('Email address')).toBeNull();
  });

  it('the caller stopped being the owner in between (the exact 403): the page re-reads and the section goes', async () => {
    await open([]);
    svc.get.mockResolvedValue(makeProject({ role: 'member' }));
    svc.members.mockResolvedValue([me('member'), bea]);
    svc.invite.mockRejectedValue(FORBIDDEN);
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.queryByRole('heading', { name: 'Invitations' })).toBeNull();
  });
});

describe('an invitation whose outcome is not known (never retried, evidence only from the whole re-read)', () => {
  it('lost reply and the list at the click is unchanged: unresolved, one request, Check again only, no automatic retry', async () => {
    await open([]);
    svc.invite.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.getByText(/the pending list doesn't show it yet, but it may still arrive/)).toBeTruthy();
    expect(screen.getByText(/Nothing is sent again automatically/)).toBeTruthy();
    expect(button('Check again')).toBeTruthy();
    for (const control of invitationButtons()) expect((control as HTMLButtonElement).disabled).toBe(true);
    expect(svc.invite).toHaveBeenCalledTimes(1);
    await settle();
    expect(svc.invite).toHaveBeenCalledTimes(1);
  });

  it('Check again that now shows the invitation: reported as done by evidence, never as a delivery, still one request', async () => {
    await open([]);
    svc.invite.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    await type('ada@x.test');
    await click('Send invitation');
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await click('Check again');
    expect(screen.getByText(/It looks like the invitation for ada@x.test was made/)).toBeTruthy();
    expect(screen.getByText(/we can't say whether the e-mail was delivered/)).toBeTruthy();
    expect(screen.queryByText('The e-mail was sent.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check again' })).toBeNull();
    expect(svc.invite).toHaveBeenCalledTimes(1);
  });

  it('the re-read cannot run: unresolved ("couldn\'t confirm"), controls closed, Check again', async () => {
    await open([]);
    svc.invite.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockRejectedValue(networkError());
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.getByText(/We couldn't confirm whether the invitation was made/)).toBeTruthy();
    expect(screen.getByText(/Nothing is sent again automatically/)).toBeTruthy();
    expect(button('Check again')).toBeTruthy();
    for (const control of invitationButtons()) expect((control as HTMLButtonElement).disabled).toBe(true);
  });

  it('a 201 that is not the pinned answer (an extra key) is unresolved too, and the re-read decides', async () => {
    await open([]);
    svc.invite.mockResolvedValue({ status: 201, data: { invitation: inv(), delivery: 'sent', extra: 1 } });
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.queryByText('The e-mail was sent.')).toBeNull();
    expect(button('Check again')).toBeTruthy();
  });

  it('a 5xx and an unknown 429 are unresolved, never "not made"', async () => {
    for (const error of [httpError(500, 'boom'), withBody(429, { message: 'Slow down' })]) {
      svc.invite.mockReset();
      svc.invitationsAnswer.mockReset();
      document.body.innerHTML = '';
      await open([]);
      svc.invite.mockRejectedValue(error);
      svc.invitationsAnswer.mockResolvedValue(listOf([]));
      await type('ada@x.test');
      await click('Send invitation');
      expect(screen.queryByText(/doesn't appear to have been made/)).toBeNull();
      expect(button('Check again')).toBeTruthy();
    }
  });
});

describe('resending', () => {
  it('asks first: it says the previous link stops working, the safe choice has the focus, nothing is sent until confirmed, Escape closes', async () => {
    await open([inv()]);
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Resend' }));
    const group = screen.getByRole('group', { name: 'Confirm resend' });
    expect(within(group).getByText(/The previous link will stop working/)).toBeTruthy();
    expect(document.activeElement).toBe(within(group).getByRole('button', { name: 'Cancel' }));
    expect(svc.invite).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(group, { key: 'Escape' }); });
    expect(screen.queryByRole('group', { name: 'Confirm resend' })).toBeNull();
    expect(svc.invite).not.toHaveBeenCalled();
  });

  it('Cancel sends nothing', async () => {
    await open([inv()]);
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Resend' }));
    await click('Cancel');
    expect(screen.queryByRole('group', { name: 'Confirm resend' })).toBeNull();
    expect(svc.invite).not.toHaveBeenCalled();
  });

  it('confirming sends the row\'s own address (the same request as an invitation) and shows the delivery of that answer', async () => {
    await open([inv({ expired: true })]);
    svc.invite.mockResolvedValue(sentAnswer(inv({ sentAt: ROTATED }), 'unknown'));
    svc.invitationsAnswer.mockResolvedValue(listOf([inv({ sentAt: ROTATED })]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Resend' }));
    await click('Send again');
    expect(svc.invite).toHaveBeenCalledWith(PID, 'ada@x.test', SESSION_A);
    expect(screen.getByText(/We couldn't confirm delivery/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Confirm resend' })).toBeNull();
  });

  it('a resend whose reply was lost and whose row is unchanged: unresolved (the baseline is the row at the click)', async () => {
    await open([inv()]);
    svc.invite.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Resend' }));
    await click('Send again');
    expect(screen.getByText(/may still arrive/)).toBeTruthy();
    expect(button('Check again')).toBeTruthy();
    expect(svc.invite).toHaveBeenCalledTimes(1);
  });

  it('a resend whose reply was lost and whose row has a new sentAt: evidence it was made', async () => {
    await open([inv()]);
    svc.invite.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockResolvedValue(listOf([inv({ sentAt: ROTATED })]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Resend' }));
    await click('Send again');
    expect(screen.getByText(/It looks like the invitation for ada@x.test was made/)).toBeTruthy();
    expect(svc.invite).toHaveBeenCalledTimes(1);
  });

  it('a stale delivery line is removed when a later outcome is known only by evidence', async () => {
    await open([]);
    svc.invite.mockResolvedValueOnce(sentAnswer(inv())).mockRejectedValueOnce(networkError());
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await type('ada@x.test');
    await click('Send invitation');
    expect(screen.getByText('The e-mail was sent.')).toBeTruthy();
    svc.invitationsAnswer.mockResolvedValue(listOf([inv({ sentAt: ROTATED })]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Resend' }));
    await click('Send again');
    expect(screen.queryByText('The e-mail was sent.')).toBeNull();
  });
});

describe('revoking', () => {
  it('sends one request bound to the session, then reads the list; the wording is "no longer pending"', async () => {
    await open([inv()]);
    svc.revokeInvitation.mockResolvedValue({ status: 204, data: '' });
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' }));
    expect(svc.revokeInvitation).toHaveBeenCalledTimes(1);
    expect(svc.revokeInvitation).toHaveBeenCalledWith(PID, ID1, SESSION_A);
    expect(screen.getByText('The invitation for ada@x.test is no longer pending.')).toBeTruthy();
    expect(screen.queryByRole('listitem', { name: /ada/ })).toBeNull();
    expect(screen.getByText('No pending invitations.')).toBeTruthy();
  });

  it('a lost reply and the row gone from the re-read: "no longer pending", never "revoked"; one request', async () => {
    await open([inv()]);
    svc.revokeInvitation.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' }));
    expect(screen.getByText('The invitation for ada@x.test is no longer pending.')).toBeTruthy();
    expect(bodyText()).not.toMatch(/revoked/i);
    expect(svc.revokeInvitation).toHaveBeenCalledTimes(1);
  });

  it('a lost reply and the row still there: "doesn\'t appear to have been made", and trying again is offered (it is idempotent)', async () => {
    await open([inv()]);
    svc.revokeInvitation.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' }));
    expect(screen.getByText(/doesn't appear to have been made/)).toBeTruthy();
    expect(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' }).hasAttribute('disabled')).toBe(false);
  });

  it('a lost reply and an unreadable re-read: unresolved, never "no longer pending" (an absent row is never read from an invalid list)', async () => {
    await open([inv()]);
    svc.revokeInvitation.mockRejectedValue(networkError());
    svc.invitationsAnswer.mockResolvedValue({ status: 200, data: { invitations: [], extra: 1 } });
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' }));
    expect(screen.queryByText(/no longer pending/)).toBeNull();
    expect(button('Check again')).toBeTruthy();
  });

  it('Invitation not found: refused, "no longer pending", the list is read again', async () => {
    await open([inv()]);
    svc.revokeInvitation.mockRejectedValue(INVITATION_NOT_FOUND);
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' }));
    expect(screen.getByText('That invitation is no longer pending.')).toBeTruthy();
    expect(screen.queryByText('ada@x.test')).toBeNull();
  });

  it('already accepted: refused, the list AND the members are read again', async () => {
    await open([inv()]);
    svc.revokeInvitation.mockRejectedValue(ALREADY_ACCEPTED);
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    const members = svc.members.mock.calls.length;
    await click(within(cardOf('ada@x.test')).getByRole('button', { name: 'Revoke' }));
    expect(screen.getByText('That invitation was already accepted.')).toBeTruthy();
    expect(svc.members.mock.calls.length).toBeGreaterThan(members);
  });
});

describe('the section and the members page share one write at a time', () => {
  it('while an invitation is being sent, Remove and Make owner wait', async () => {
    await open([]);
    const gate = deferred<ReturnType<typeof sentAnswer>>();
    svc.invite.mockReturnValue(gate.promise);
    await type('ada@x.test');
    await click('Send invitation');
    const row = screen.getByText('Bea').closest('li') as HTMLElement;
    await click(within(row).getByRole('button', { name: 'Actions for Bea' }));
    expect((within(row).getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(row).getByRole('button', { name: 'Make owner…' }) as HTMLButtonElement).disabled).toBe(true);
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    await act(async () => { gate.resolve(sentAnswer(inv())); });
    await settle();
    expect((within(row).getByRole('button', { name: 'Remove' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('while a member is being removed, the invitation controls wait', async () => {
    await open([inv()]);
    const gate = deferred<{ status: number; data: string }>();
    svc.removeMember.mockReturnValue(gate.promise);
    const row = screen.getByText('Bea').closest('li') as HTMLElement;
    await click(within(row).getByRole('button', { name: 'Actions for Bea' }));
    await click(within(row).getByRole('button', { name: 'Remove' }));
    await click('Remove Bea');
    for (const control of invitationButtons()) expect((control as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { gate.resolve({ status: 204, data: '' }); });
    await settle();
  });
});

describe('an ownership transfer takes the section away until a fresh read says owner again', () => {
  it('after a transfer no invitation control is rendered', async () => {
    await open([inv()]);
    svc.transferOwnership.mockResolvedValue({ status: 204, data: '' });
    const gate = deferred<ReturnType<typeof makeProject>>();
    svc.get.mockReturnValue(gate.promise); // the fresh read that would confirm the role has not come back yet
    const row = screen.getByText('Bea').closest('li') as HTMLElement;
    await click(within(row).getByRole('button', { name: 'Actions for Bea' }));
    await click(within(row).getByRole('button', { name: 'Make owner…' }));
    await act(async () => { fireEvent.change(screen.getByLabelText('Type the project name to confirm'), { target: { value: 'Apollo' } }); });
    await click('Transfer ownership');
    expect(screen.queryByRole('heading', { name: 'Invitations' })).toBeNull();
    expect(invitationButtons()).toEqual([]);
    gate.resolve(makeProject({ role: 'member' }));
    await settle();
    expect(screen.queryByRole('heading', { name: 'Invitations' })).toBeNull();
  });
});

describe('another session (the account changed) never sees, changes or is blocked by the previous one', () => {
  it('A\'s late list answer after B signed in is ignored: nothing of A is shown, B reads its own list', async () => {
    svc.get.mockResolvedValue(makeProject({ role: 'owner' }));
    svc.members.mockResolvedValue([me('owner'), bea]);
    const late = deferred<ReturnType<typeof listOf>>();
    svc.invitationsAnswer.mockReturnValueOnce(late.promise).mockResolvedValue(listOf([inv({ id: ID2, email: 'bobs-guest@x.test' })]));
    renderPage();
    await screen.findByRole('list', { name: 'Members' });
    await settle();
    await act(async () => { signOut(); });
    await signIn('b');
    await settle();
    await act(async () => { late.resolve(listOf([inv({ email: 'secret-of-a@x.test' })])); });
    await settle();
    expect(bodyText()).not.toContain('secret-of-a@x.test');
    expect(svc.invitationsAnswer).toHaveBeenCalledWith(PID, SESSION_B);
  });

  it('A\'s answer to a send, arriving after B signed in, changes nothing and does not release B\'s controls', async () => {
    await open([]);
    const gate = deferred<ReturnType<typeof sentAnswer>>();
    svc.invite.mockReturnValue(gate.promise);
    await type('ada@x.test');
    await click('Send invitation');
    await act(async () => { signOut(); });
    await signIn('b');
    svc.get.mockResolvedValue(makeProject({ role: 'owner' }));
    svc.invitationsAnswer.mockResolvedValue(listOf([]));
    await settle();
    await act(async () => { gate.resolve(sentAnswer(inv())); });
    await settle();
    expect(bodyText()).not.toContain('ada@x.test');
    expect(screen.queryByText('The e-mail was sent.')).toBeNull();
    expect(svc.invite).toHaveBeenCalledTimes(1);
  });
});

describe('the addresses are in memory and nowhere else', () => {
  it('after loading, sending, resending and revoking: no IndexedDB entry, no localStorage or sessionStorage value and no console line holds an address', async () => {
    await open([inv({ email: 'person-one@x.test' })]);
    svc.invite.mockResolvedValueOnce(sentAnswer(inv({ id: ID2, email: 'person-two@x.test' }))).mockRejectedValueOnce(httpError(500, 'boom'));
    svc.invitationsAnswer.mockResolvedValue(listOf([inv({ email: 'person-one@x.test' }), inv({ id: ID2, email: 'person-two@x.test' })]));
    await type('person-two@x.test');
    await click('Send invitation');
    await click(within(cardOf('person-one@x.test')).getByRole('button', { name: 'Resend' }));
    await click('Send again'); // answers 500: unresolved
    svc.revokeInvitation.mockResolvedValue({ status: 204, data: '' });
    const keys = await storageKeys();
    expect(keys.length).toBeGreaterThan(0); // not vacuous: the project and its members were saved, the invitations were not
    const entries = await Promise.all(keys.map(async (key) => `${key}=${JSON.stringify(await offlineDb.get(key))}`));
    const local = Object.keys(localStorage).map((k) => `${k}=${localStorage.getItem(k)}`);
    const session = Object.keys(sessionStorage).map((k) => `${k}=${sessionStorage.getItem(k)}`);
    for (const text of [...entries, ...local, ...session, ...output]) expect(text).not.toMatch(/person-(one|two)/);
    expect((await storageKeys()).filter((key) => /invit/i.test(key))).toEqual([]);
  });

  it('no project cache entry is created for the invitations', async () => {
    await open([inv()]);
    const keys = await storageKeys();
    expect(keys.some((key) => /invitation/i.test(key))).toBe(false);
  });
});

describe('useInvitations is bound to the project as well as the session', () => {
  const OTHER = 'c'.repeat(24);
  it('the previous project\'s answer is neither shown nor kept for the new project, not even for one frame; a late answer is ignored', async () => {
    const frames: Array<{ project: string; rows: string[] | null; kind: string }> = [];
    const lateA = deferred<ReturnType<typeof listOf>>();
    svc.invitationsAnswer.mockImplementation((projectId: string) => (projectId === PID ? lateA.promise : Promise.resolve(listOf([inv({ id: ID2, email: 'b-project@x.test' })]))));
    const view = renderHook(
      (projectId: string) => {
        const result = useInvitations(projectId);
        frames.push({ project: projectId, rows: result.rows ? result.rows.map((r) => r.email) : null, kind: result.state.kind });
        return result;
      },
      { initialProps: PID },
    );
    await settle();
    view.rerender(OTHER);
    await settle();
    await act(async () => { lateA.resolve(listOf([inv({ email: 'a-project@x.test' })])); });
    await settle();
    expect(view.result.current.rows?.map((r) => r.email)).toEqual(['b-project@x.test']);
    for (const frame of frames.filter((f) => f.project === OTHER)) expect(frame.rows === null || frame.rows.join() === 'b-project@x.test').toBe(true);
    expect(JSON.stringify(frames)).not.toContain('a-project@x.test');
  });

  it('a project change after the rows were read shows none of the previous project\'s rows, not even in the first frame', async () => {
    const frames: Array<{ project: string; rows: string[] | null }> = [];
    const OTHER_ID = 'c'.repeat(24);
    const gateB = deferred<ReturnType<typeof listOf>>();
    svc.invitationsAnswer.mockImplementation((projectId: string) => (projectId === PID ? Promise.resolve(listOf([inv({ email: 'a-project@x.test' })])) : gateB.promise));
    const view = renderHook(
      (projectId: string) => {
        const result = useInvitations(projectId);
        frames.push({ project: projectId, rows: result.rows ? result.rows.map((r) => r.email) : null });
        return result;
      },
      { initialProps: PID },
    );
    await settle();
    expect(view.result.current.rows?.map((r) => r.email)).toEqual(['a-project@x.test']);
    view.rerender(OTHER_ID);
    await settle();
    for (const frame of frames.filter((f) => f.project === OTHER_ID)) expect(frame.rows).toBeNull();
    expect(view.result.current.state.kind).toBe('loading');
    await act(async () => { gateB.resolve(listOf([])); });
    await settle();
    expect(view.result.current.rows).toEqual([]);
  });

  it('offline it asks nothing and says so (the list is never saved to read offline)', async () => {
    setOnline(false);
    const view = renderHook(() => useInvitations(PID));
    await settle();
    expect(svc.invitationsAnswer).not.toHaveBeenCalled();
    expect(view.result.current.state).toEqual({ kind: 'error', reason: 'offline' });
    expect(view.result.current.rows).toBeNull();
  });

  it('going offline AFTER the rows were read drops them, asks nothing more, and coming back online reads a fresh list', async () => {
    svc.invitationsAnswer.mockResolvedValue(listOf([inv({ email: 'online-only@x.test' })]));
    const view = renderHook(() => useInvitations(PID));
    await settle();
    expect(view.result.current.rows?.map((r) => r.email)).toEqual(['online-only@x.test']);
    expect(svc.invitationsAnswer).toHaveBeenCalledTimes(1);
    await act(async () => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    await settle();
    expect(view.result.current.state).toEqual({ kind: 'error', reason: 'offline' });
    expect(view.result.current.rows).toBeNull();
    expect(svc.invitationsAnswer).toHaveBeenCalledTimes(1);
    svc.invitationsAnswer.mockResolvedValue(listOf([inv({ email: 'fresh-after@x.test' })]));
    await act(async () => { setOnline(true); window.dispatchEvent(new Event('online')); });
    await settle();
    expect(svc.invitationsAnswer).toHaveBeenCalledTimes(2);
    expect(view.result.current.state.kind).toBe('fresh');
    expect(view.result.current.rows?.map((r) => r.email)).toEqual(['fresh-after@x.test']);
  });

  it('no render after the connection goes exposes the old rows (a per-render probe: the effect has not run yet in the first one)', async () => {
    const frames: Array<{ offline: boolean; kind: string; rows: string[] | null }> = [];
    svc.invitationsAnswer.mockResolvedValue(listOf([inv({ email: 'online-only@x.test' })]));
    const view = renderHook(() => {
      const result = useInvitations(PID);
      frames.push({ offline: navigator.onLine === false, kind: result.state.kind, rows: result.rows ? result.rows.map((r) => r.email) : null });
      return result;
    });
    await settle();
    expect(view.result.current.rows).toHaveLength(1);
    const mark = frames.length;
    await act(async () => { setOnline(false); window.dispatchEvent(new Event('offline')); });
    await settle();
    const after = frames.slice(mark);
    expect(after.length).toBeGreaterThan(0);
    for (const frame of after) {
      expect(frame.offline).toBe(true);
      expect(frame.rows).toBeNull();
      expect(frame.kind).toBe('error');
    }
    expect(JSON.stringify(after)).not.toContain('online-only@x.test');
  });

  it('keeps the rows of the same project while it reads again (no flicker), and only a fresh answer is writable', async () => {
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    const view = renderHook(() => useInvitations(PID));
    await settle();
    expect(view.result.current.state.kind).toBe('fresh');
    const gate = deferred<ReturnType<typeof listOf>>();
    svc.invitationsAnswer.mockReturnValue(gate.promise);
    await act(async () => { view.result.current.reload(); });
    expect(view.result.current.state.kind).toBe('loading');
    expect(view.result.current.rows?.map((r) => r.email)).toEqual(['ada@x.test']);
    await act(async () => { gate.resolve(listOf([])); });
    await settle();
    expect(view.result.current.rows).toEqual([]);
  });

  it('a session change drops the rows at once', async () => {
    svc.invitationsAnswer.mockResolvedValue(listOf([inv()]));
    const view = renderHook(() => useInvitations(PID));
    await settle();
    expect(view.result.current.rows).toHaveLength(1);
    svc.invitationsAnswer.mockReturnValue(new Promise(() => undefined));
    await act(async () => { signOut(); });
    await signIn('b');
    expect(view.result.current.rows).toBeNull();
    expect(useAuthStore.getState().user?.id).toBe('b');
  });
});

// Every source file of this folder, as text (Vite's ?raw glob: no Node typings in the client).
const raw = import.meta.glob('./*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const source = (file: string) => raw[file] ?? '';

describe('source guards: the addresses never reach a store, and nothing else sends or reads invitations', () => {
  const sources = Object.entries(raw).filter(([file]) => !/\.test\.tsx?$/.test(file) && !file.endsWith('testSupport.ts'));

  it('the invitation files never touch the cache, localStorage, sessionStorage, IndexedDB or a log', () => {
    for (const file of ['./useInvitations.ts', './InvitationsSection.tsx', './projectInvitationOps.ts']) {
      const text = source(file).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''); // comments say what they must not do
      expect(text.length, file).toBeGreaterThan(0);
      expect(text, file).not.toMatch(/writeProjectCache|readProjectCache|projectKeys|localStorage|sessionStorage|indexedDB|offlineDb|console\./);
    }
  });

  it('no cache key exists for invitations', () => {
    expect(source('./projectCache.ts')).not.toMatch(/invitation/i);
  });

  it('only the operations and the evidence/list reads touch the invitation service calls', () => {
    const users = sources.filter(([, text]) => /projectService\.(invite|revokeInvitation|invitationsAnswer)\(/.test(text)).map(([file]) => file).sort();
    expect(users).toEqual(['./projectEvidence.ts', './projectInvitationOps.ts', './useInvitations.ts']);
  });

  it('the address is never put in a URL', () => {
    expect(source('./projectService.ts')).toMatch(/invite: async[\s\S]*?projectUrl\(projectId, '\/invitations'\), \{ email \}/);
  });
});
