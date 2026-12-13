import { act, fireEvent, render, screen } from '@testing-library/react';
import { AxiosError } from 'axios';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The invitation page (P4b) with the real launch provider, guards, sign-in page and auth store, in StrictMode. Replaced: the
// health probe, the login/register requests, the accept request, IndexedDB's cache and the layout's theme. Not proven here: a
// real server (which decides the invited e-mail) and a real browser address bar (see the browser run).
const accept = vi.hoisted(() => vi.fn());
const login = vi.hoisted(() => vi.fn());
vi.mock('./invitationService', () => ({ invitationService: { accept } }));
vi.mock('../services/authService', () => ({ authService: { login, register: vi.fn() } }));
vi.mock('../services/healthService', () => ({ probeBackendHealth: vi.fn(async (): Promise<string> => 'ok') }));
vi.mock('../offline/cache', () => ({
  setCachedAuthUser: vi.fn(async () => {}),
  clearCachedAuthUser: vi.fn(async () => {}),
}));
vi.mock('../App', () => ({ useTheme: () => ({ theme: 'midday' }) }));

import { signOut } from '../auth/signOut';
import AuthEntryRoute from '../components/AuthEntryRoute';
import LaunchProvider from '../launch/LaunchProvider';
import LoginPage from '../pages/LoginPage';
import { makeProject } from '../projects/testSupport';
import { useAuthStore } from '../store/authStore';
import { markOnboardingDone } from '../utils/authSession';
import InvitationAcceptPage from './InvitationAcceptPage';
import { clearPendingInvitation, getPendingInvitation, setPendingInvitation } from './pendingInvitation';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
const b64 = (v: object) => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const sessionFor = (id: string) => ({
  token: `${b64({ alg: 'HS256' })}.${b64({ userId: id, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`,
  user: { id, name: `User ${id}`, email: `${id}@x.test` },
});

let here = '';
let hereState: unknown;
function Where() {
  const { pathname, search, hash, state } = useLocation();
  here = `${pathname}${search}${hash}`;
  hereState = state;
  return null;
}

const tree = (entry: string | { pathname: string; state: unknown } = '/invitations/accept') =>
  render(
    <StrictMode>
      <MemoryRouter initialEntries={[entry]}>
        <LaunchProvider>
          <Where />
          <Routes>
            <Route path="/invitations/accept" element={<InvitationAcceptPage />} />
            <Route path="/login" element={<AuthEntryRoute><LoginPage /></AuthEntryRoute>} />
            <Route path="/register" element={<AuthEntryRoute onboardingAware><p>REGISTER</p></AuthEntryRoute>} />
            <Route path="/onboarding" element={<p>ONBOARDING</p>} />
            <Route path="/dashboard" element={<p>TASKS</p>} />
            <Route path="/projects" element={<p>PROJECTS</p>} />
            <Route path="/projects/:id" element={<p>PROJECT PAGE</p>} />
            <Route path="*" element={<p>NOT FOUND</p>} />
          </Routes>
        </LaunchProvider>
      </MemoryRouter>
    </StrictMode>,
  );

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const signInAs = (id: string) => act(() => useAuthStore.getState().setAuth(sessionFor(id)));
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const http = (status: number, code?: string) =>
  new AxiosError('failed', 'ERR_BAD_RESPONSE', undefined, undefined, {
    status, data: code ? { code, message: 'x' } : { message: 'x' }, statusText: '', headers: {}, config: {} as never,
  });

beforeEach(() => {
  accept.mockReset();
  login.mockReset();
  localStorage.clear();
  sessionStorage.clear();
  clearPendingInvitation();
  markOnboardingDone();
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  useAuthStore.setState({ token: null, user: null, sessionGeneration: 0 });
});
afterEach(() => vi.restoreAllMocks());

describe('the explicit Join', () => {
  it('does not accept on load: it shows who you are signed in as and waits', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    tree();
    await settle();
    expect(screen.getByText('a@x.test')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Join project' })).toBeTruthy();
    expect(accept).not.toHaveBeenCalled();
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it('sends the held token once, in the call (not the address), and removes it after success', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    accept.mockResolvedValue({ project: makeProject({ name: 'Apollo' }), alreadyMember: false });
    tree();
    await settle();
    await click('Join project');
    expect(accept).toHaveBeenCalledTimes(1);
    expect(accept.mock.calls[0][0]).toBe(TOKEN);
    expect(screen.getByText('You joined the project')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open project' }).getAttribute('href')).toBe(`/projects/${makeProject().id}`);
    expect(getPendingInvitation()).toBeNull();
    expect(here).toBe('/invitations/accept');
  });

  it('an active member is answered "already a member" and the token goes too', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    accept.mockResolvedValue({ project: makeProject(), alreadyMember: true });
    tree();
    await settle();
    await click('Join project');
    expect(screen.getByText("You're already a member")).toBeTruthy();
    expect(getPendingInvitation()).toBeNull();
  });

  it('a double click sends one request', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    accept.mockReturnValue(new Promise(() => undefined));
    tree();
    await settle();
    const button = screen.getByRole('button', { name: 'Join project' });
    // Both clicks reach the handler before React re-renders the disabled button.
    act(() => { button.click(); button.click(); });
    await settle();
    expect(accept).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Joining…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('offers onboarding after joining only when it is not done', async () => {
    localStorage.clear();
    setPendingInvitation(TOKEN);
    signInAs('a');
    accept.mockResolvedValue({ project: makeProject(), alreadyMember: false });
    tree();
    await settle();
    await click('Join project');
    expect(screen.getByRole('link', { name: 'Finish setting up your account' }).getAttribute('href')).toBe('/onboarding');
  });
});

describe('what each refusal does to the invitation', () => {
  it.each([
    ['archived project', http(409, 'PROJECT_ARCHIVED'), /archived right now/, true],
    ['project full', http(409, 'MEMBER_LIMIT_REACHED'), /member limit/, true],
    ['429', http(429), /Too many attempts/, true],
    ['503 transactions unavailable', http(503, 'TRANSACTIONS_UNAVAILABLE'), /not available on this server/, true],
    ['503 activity backlog', http(503, 'ACTIVITY_BACKLOG'), /Nothing was changed/, true],
    ['a plain 503', http(503), /Couldn't reach the server/, true],
    ['projects not enabled (404)', http(404), /not enabled on this server/, false],
    ['network failure', new AxiosError('Network Error', 'ERR_NETWORK'), /Couldn't reach the server/, true],
    ['an unexpected answer', http(418), /Something went wrong/, true],
  ])('%s: says why, keeps the token, offers another go', async (_name, error, text, retry) => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    accept.mockRejectedValueOnce(error);
    tree();
    await settle();
    await click('Join project');
    expect(screen.getByRole('alert').textContent).toMatch(text);
    expect(getPendingInvitation()).toBe(TOKEN);
    expect(!!screen.queryByRole('button', { name: 'Try again' })).toBe(retry);
    // Whatever the wording, the person is never left without a way to try again later.
    expect(screen.queryByRole('button', { name: /Try again|Join project/ })).not.toBeNull();
  });

  it('an invalid, expired, revoked or wrong-account invitation keeps the token until dismissed and offers another account', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    accept.mockRejectedValueOnce(http(400, 'INVITATION_INVALID'));
    tree();
    await settle();
    await click('Join project');
    expect(screen.getByRole('alert').textContent).toMatch(/invalid, has expired, or was sent to a different e-mail/);
    expect(getPendingInvitation()).toBe(TOKEN);
    expect(screen.queryByRole('button', { name: /Join project|Try again/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Use another account' })).toBeTruthy();
  });

  it('after a transient failure a retry can succeed, and then the token goes', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    accept.mockRejectedValueOnce(http(429)).mockResolvedValueOnce({ project: makeProject(), alreadyMember: false });
    tree();
    await settle();
    await click('Join project');
    await click('Try again');
    expect(screen.getByText('You joined the project')).toBeTruthy();
    expect(accept).toHaveBeenCalledTimes(2);
    expect(accept.mock.calls[1][0]).toBe(TOKEN);
    expect(getPendingInvitation()).toBeNull();
  });

  it('offline: Join is disabled with a reason, and the token is kept', async () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    setPendingInvitation(TOKEN);
    signInAs('a');
    tree();
    await settle();
    expect((screen.getByRole('button', { name: 'Join project' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/You're offline/)).toBeTruthy();
    expect(getPendingInvitation()).toBe(TOKEN);
  });
});

describe('when the invitation leaves', () => {
  it('Dismiss removes it', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    tree();
    await settle();
    await click('Dismiss invitation');
    expect(getPendingInvitation()).toBeNull();
    expect(screen.getByText('Invitation dismissed')).toBeTruthy();
  });

  it('an ordinary sign-out removes it', () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    signOut();
    expect(getPendingInvitation()).toBeNull();
    expect(useAuthStore.getState().token).toBeNull();
  });

  it('a session that ends by itself (expiry, a rejected token) keeps it', () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    act(() => useAuthStore.getState().clearAuth());
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it('"Use another account" ends the session, keeps the token and goes to sign-in, remembering the accept page', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    tree();
    await settle();
    await click('Use another account');
    expect(here).toBe('/login');
    expect(hereState).toEqual({ from: '/invitations/accept' });
    expect(useAuthStore.getState().token).toBeNull();
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it('nothing but the page path ever travels in router state', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    tree();
    await settle();
    await click('Use another account');
    expect(JSON.stringify(hereState)).not.toContain(TOKEN);
    expect(here).not.toContain(TOKEN);
  });
});

describe('account switching', () => {
  it('an answer for A that arrives after B signed in is not shown, does not clear B\'s token and is not acted on', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    let finish!: (value: unknown) => void;
    accept.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    tree();
    await settle();
    await click('Join project');
    act(() => useAuthStore.getState().clearAuth()); // A's session ends by itself; the token is kept
    signInAs('b');
    await settle();
    await act(async () => { finish({ project: makeProject({ name: 'Late for A' }), alreadyMember: false }); });
    await settle();
    expect(screen.queryByText(/Late for A/)).toBeNull();
    expect(screen.queryByText('You joined the project')).toBeNull();
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it('the page staying mounted while the session is replaced (no sign-out between) still drops a late refusal and a late success', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    let fail!: (error: unknown) => void;
    accept.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    tree();
    await settle();
    await click('Join project');
    signInAs('b'); // setAuth replaces the session in place: this page instance is never unmounted
    await settle();
    await act(async () => { fail(http(400, 'INVITATION_INVALID')); });
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it('B signing in while A\'s request is still pending (page never unmounted) sees B, an enabled Join, can join, and A\'s late answer changes nothing', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    let finishA!: (value: unknown) => void;
    accept.mockImplementationOnce(() => new Promise((resolve) => (finishA = resolve)));
    tree();
    await settle();
    await click('Join project');
    expect((screen.getByRole('button', { name: /Joining/ }) as HTMLButtonElement).disabled).toBe(true);

    signInAs('b'); // replaces the session in place; A's request is still pending
    await settle();
    expect(screen.getByText('b@x.test')).toBeTruthy();
    const join = screen.getByRole('button', { name: 'Join project' }) as HTMLButtonElement;
    expect(join.disabled).toBe(false);

    let finishB!: (value: unknown) => void;
    accept.mockImplementationOnce(() => new Promise((resolve) => (finishB = resolve)));
    await click('Join project');
    expect(accept).toHaveBeenCalledTimes(2);
    expect(accept.mock.calls[1][0]).toBe(TOKEN);
    expect((accept.mock.calls[1][1] as { userId: string }).userId).toBe('b');

    // A's answer arrives while B's request is running: it neither shows, nor clears B's token, nor releases B's lock.
    await act(async () => { finishA({ project: makeProject({ name: 'A-project' }), alreadyMember: false }); });
    await settle();
    expect(screen.queryByText('A-project')).toBeNull();
    expect(getPendingInvitation()).toBe(TOKEN);
    expect((screen.getByRole('button', { name: /Joining/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(accept).toHaveBeenCalledTimes(2); // no second request while B's is running

    await act(async () => { finishB({ project: makeProject({ name: 'B-project' }), alreadyMember: false }); });
    await settle();
    expect(screen.getByText('B-project')).toBeTruthy();
    expect(getPendingInvitation()).toBeNull();
  });

  it('a late refusal for A is not shown to B either', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    let fail!: (error: unknown) => void;
    accept.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    tree();
    await settle();
    await click('Join project');
    act(() => useAuthStore.getState().clearAuth());
    signInAs('b');
    await settle();
    await act(async () => { fail(http(400, 'INVITATION_INVALID')); });
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('B, signing in after A used "Use another account", can join with the kept token and sees B\'s e-mail', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    tree();
    await settle();
    await click('Use another account');
    login.mockResolvedValueOnce(sessionFor('b'));
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'b@x.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await settle();
    expect(here).toBe('/invitations/accept');
    expect(screen.getByText('b@x.test')).toBeTruthy();
    accept.mockResolvedValue({ project: makeProject(), alreadyMember: false });
    await click('Join project');
    expect(accept.mock.calls[0][0]).toBe(TOKEN);
    expect(getPendingInvitation()).toBeNull();
  });

  it('after an ordinary sign-out the next account is not offered the invitation', async () => {
    setPendingInvitation(TOKEN);
    signInAs('a');
    signOut();
    signInAs('b');
    tree();
    await settle();
    expect(screen.getByText('No invitation here')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Join project' })).toBeNull();
  });
});

describe('signed out', () => {
  it('offers sign-in and registration, each remembering only the accept page', async () => {
    setPendingInvitation(TOKEN);
    tree();
    await settle();
    expect(screen.getByRole('heading', { name: /been invited/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Create an account' }));
    await settle();
    expect(here).toBe('/register');
    expect(hereState).toEqual({ from: '/invitations/accept' });
  });

  it('signing in returns to the accept page with the token still held and not in the address', async () => {
    setPendingInvitation(TOKEN);
    tree();
    await settle();
    fireEvent.click(screen.getByRole('link', { name: 'Sign in' }));
    await settle();
    login.mockResolvedValueOnce(sessionFor('a'));
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'a@x.test' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await settle();
    expect(here).toBe('/invitations/accept');
    expect(here).not.toContain(TOKEN);
    expect(screen.getByRole('button', { name: 'Join project' })).toBeTruthy();
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it('a new account created while an invitation is held goes to the accept page first, not onboarding', async () => {
    setPendingInvitation(TOKEN);
    tree('/register');
    await settle();
    act(() => useAuthStore.getState().setAuth(sessionFor('new')));
    await settle();
    expect(here).toBe('/invitations/accept');
    expect(screen.getByRole('button', { name: 'Join project' })).toBeTruthy();
  });

  it('registration with no invitation held is unchanged', async () => {
    localStorage.clear();
    tree('/register');
    await settle();
    act(() => useAuthStore.getState().setAuth(sessionFor('new')));
    await settle();
    expect(here).toBe('/onboarding');
  });

  it('Dismiss removes it', async () => {
    setPendingInvitation(TOKEN);
    tree();
    await settle();
    await click('Dismiss invitation');
    expect(getPendingInvitation()).toBeNull();
    expect(screen.getByText('No invitation here')).toBeTruthy();
  });
});

describe('a link opened in a tab that already shows the page', () => {
  it('only the fragment changes: the new token is taken and scrubbed, and replaces an older one', async () => {
    const NEW = 'ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkj';
    setPendingInvitation(TOKEN);
    signInAs('a');
    let go!: (to: string) => void;
    function Jump() {
      const navigate = useNavigate();
      go = (to) => navigate(to);
      return null;
    }
    render(
      <MemoryRouter initialEntries={['/invitations/accept']}>
        <LaunchProvider>
          <Jump />
          <Routes>
            <Route path="/invitations/accept" element={<InvitationAcceptPage />} />
          </Routes>
        </LaunchProvider>
      </MemoryRouter>,
    );
    await settle();
    window.history.replaceState(null, '', `/invitations/accept#token=${NEW}`);
    await act(async () => { go(`/invitations/accept#token=${NEW}`); });
    await settle();
    expect(getPendingInvitation()).toBe(NEW);
    expect(window.location.hash).toBe('');
    window.history.replaceState(null, '', '/');
  });
});

describe('arriving without an invitation', () => {
  it('signed in with nothing held: says so and offers the projects page; sends nothing', async () => {
    signInAs('a');
    tree();
    await settle();
    expect(screen.getByText('No invitation here')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to projects' })).toBeTruthy();
    expect(accept).not.toHaveBeenCalled();
  });

  it('signed out with nothing held: says so and offers sign-in', async () => {
    tree();
    await settle();
    expect(screen.getByText('No invitation here')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
  });
});
