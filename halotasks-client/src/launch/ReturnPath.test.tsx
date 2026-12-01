import { act, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The sign-in return path: a visitor sent to sign-in from a protected page comes back to it (path, query and fragment), only
// to an allow-listed in-app page, and not to a page that was open when its session ended (reloads and Back are not covered). The real provider, guards, sign-in
// page, layout and auth store run, in StrictMode as the app mounts them; replaced are the health probe, the login request, IndexedDB and the layout's theme.
const login = vi.hoisted(() => vi.fn());
const probe = vi.hoisted(() => vi.fn(async (): Promise<string> => 'ok'));
vi.mock('../services/authService', () => ({ authService: { login, register: vi.fn() } }));
vi.mock('../services/healthService', () => ({ probeBackendHealth: probe }));
vi.mock('../offline/cache', () => ({
  setCachedAuthUser: vi.fn(async () => {}),
  clearCachedAuthUser: vi.fn(async () => {}),
}));
vi.mock('../App', () => ({ useTheme: () => ({ theme: 'midday' }) }));

import AppLayout from '../components/AppLayout';
import AuthEntryRoute from '../components/AuthEntryRoute';
import ProtectedRoute from '../components/ProtectedRoute';
import LoginPage from '../pages/LoginPage';
import { useAuthStore } from '../store/authStore';
import { markOnboardingDone } from '../utils/authSession';
import LaunchProvider from './LaunchProvider';

const b64 = (v: object) => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const sessionFor = (id: string, expInSeconds = 3600) => ({
  token: `${b64({ alg: 'HS256' })}.${b64({ userId: id, exp: Math.floor(Date.now() / 1000) + expInSeconds })}.sig`,
  user: { id, name: id, email: `${id}@x.test` },
});

let here = '';
let hereState: unknown;
function Where() {
  const { pathname, search, hash, state } = useLocation();
  here = `${pathname}${search}${hash}`;
  hereState = state;
  return null;
}

// `key` forces a new guard for each page, where the router would otherwise keep one.
const page = (name: string, key?: string) => (
  <ProtectedRoute key={key}>
    <AppLayout>
      <p>{name}</p>
    </AppLayout>
  </ProtectedRoute>
);

type Entry = string | { pathname: string; state: unknown };
const tree = (entry: Entry, { guardPerPage = false } = {}) => {
  const key = (name: string) => (guardPerPage ? name : undefined);
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={[entry]}>
        <LaunchProvider>
          <Where />
          <Routes>
            <Route path="/login" element={<AuthEntryRoute><LoginPage /></AuthEntryRoute>} />
            <Route path="/forgot-password" element={<AuthEntryRoute><p>FORGOT</p></AuthEntryRoute>} />
            <Route path="/register" element={<AuthEntryRoute onboardingAware><p>REGISTER</p></AuthEntryRoute>} />
            <Route path="/onboarding" element={<ProtectedRoute><p>ONBOARDING</p></ProtectedRoute>} />
            <Route path="/dashboard" element={page('TASKS', key('TASKS'))} />
            <Route path="/dashboard/insights" element={page('INSIGHTS', key('INSIGHTS'))} />
            <Route path="/dashboard/reminders" element={page('REMINDERS', key('REMINDERS'))} />
            <Route path="/dashboard/settings" element={page('SETTINGS', key('SETTINGS'))} />
            <Route path="*" element={<p>NOT FOUND</p>} />
          </Routes>
        </LaunchProvider>
      </MemoryRouter>
    </StrictMode>,
  );
};

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

const signIn = async (id = 'u1') => {
  login.mockResolvedValueOnce(sessionFor(id));
  fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: `${id}@x.test` } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret12' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
  await settle();
};

beforeEach(() => {
  login.mockReset();
  probe.mockReset();
  probe.mockResolvedValue('ok');
  localStorage.clear();
  markOnboardingDone();
  useAuthStore.setState({ token: null, user: null, sessionGeneration: 0 });
});
afterEach(() => vi.restoreAllMocks());

describe('coming back after signing in', () => {
  it.each([
    '/dashboard',
    '/dashboard/insights',
    '/dashboard/reminders',
    '/dashboard/settings',
    '/dashboard/insights?range=30',
    '/dashboard/settings#email',
    '/dashboard/insights?range=30&x=a%20b#week',
  ])('a signed-out visit to %s returns there', async (target) => {
    tree(target);
    await settle();
    expect(here).toBe('/login');
    await signIn();
    expect(here).toBe(target);
  });

  it('a visit to sign-in itself goes to the dashboard', async () => {
    tree('/login');
    await settle();
    await signIn();
    expect(here).toBe('/dashboard');
  });

  it.each([
    'https://evil.test/dashboard',
    '//evil.test/dashboard',
    '/\\evil.test',
    '/login',
    '/register',
    '/unknown',
    '/dashboard/../unknown',
    'javascript:alert(1)',
    42,
    { pathname: '/dashboard/settings' },
  ])('a stored destination that is not an allowed page (%j) is ignored', async (from) => {
    tree({ pathname: '/login', state: { from } });
    await settle();
    await signIn();
    expect(here).toBe('/dashboard');
  });

  it('someone already signed in who opens sign-in with a destination goes to it', async () => {
    act(() => useAuthStore.getState().setAuth(sessionFor('u1')));
    tree({ pathname: '/login', state: { from: '/dashboard/reminders' } });
    await settle();
    expect(here).toBe('/dashboard/reminders');
  });

  it('registration keeps going to the app or onboarding, whatever destination is stored', async () => {
    act(() => useAuthStore.getState().setAuth(sessionFor('u1')));
    tree({ pathname: '/register', state: { from: '/dashboard/reminders' } });
    await settle();
    expect(here).toBe('/dashboard');
  });
});

// Deliberately deferred, not an oversight: registration (above) and the sign-in page's links to it and to the forgot-password
// flow do not carry the destination. How a destination survives account creation is decided with invitations (P4b); change
// these tests only together with that decision.
describe('the sign-in page\'s links deliberately do not carry the destination', () => {
  it.each([
    ['Create one free', '/register'],
    ['Forgot password?', '/forgot-password'],
  ])('%s opens %s with nothing stored', async (link, to) => {
    tree('/dashboard/settings?x=1#y');
    await settle();
    expect(hereState).toEqual({ from: '/dashboard/settings?x=1#y' });
    fireEvent.click(screen.getByRole('link', { name: link }));
    await settle();
    expect(here).toBe(to);
    expect(hereState).toBeNull();
  });
});

describe('the sign-in page checks the destination itself, with no entry guard in front of it', () => {
  it.each([
    ['/dashboard/settings?x=1#y', '/dashboard/settings?x=1#y'],
    ['/unknown', '/dashboard'],
  ])('a stored %s leads to %s', async (from, expected) => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/login', state: { from } }]}>
        <Where />
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>,
    );
    await signIn();
    expect(here).toBe(expected);
  });
});

describe('a page left by a session that ended is not handed to whoever signs in next', () => {
  it('sign out, then another account signs in: the dashboard, not the first account\'s page', async () => {
    act(() => useAuthStore.getState().setAuth(sessionFor('a')));
    tree('/dashboard/settings?tab=account#email');
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await settle();
    expect(here).toBe('/login');
    await signIn('b');
    expect(here).toBe('/dashboard');
  });

  it('a session cleared from outside the page (the store step of a rejected request) leaves no destination either', async () => {
    act(() => useAuthStore.getState().setAuth(sessionFor('a')));
    tree('/dashboard/settings');
    await settle();
    act(() => useAuthStore.getState().clearAuth());
    await settle();
    expect(here).toBe('/login');
    await signIn('b');
    expect(here).toBe('/dashboard');
  });

  it('a token that expires while its page is open (it stays in the store) leaves no destination', async () => {
    vi.useFakeTimers();
    try {
      act(() => useAuthStore.getState().setAuth(sessionFor('a', 60)));
      tree('/dashboard/settings');
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(screen.getByText('SETTINGS')).toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(62_000); });
      expect(useAuthStore.getState().token).not.toBeNull();
      expect(here).toBe('/login');
    } finally {
      vi.useRealTimers();
    }
    await signIn('b');
    expect(here).toBe('/dashboard');
  });

  it('arriving with credentials that are already unusable is not a session ending here: the destination is kept', async () => {
    // An unusable token that is in the store when the visit starts (nothing protected is ever shown for it). Set directly:
    // startup itself removes a token that has already expired, which is then an ordinary signed-out visit.
    act(() => useAuthStore.setState({ ...sessionFor('a', -60), sessionGeneration: 1 }));
    tree('/dashboard/settings?x=1');
    await settle();
    expect(screen.queryByText('SETTINGS')).toBeNull();
    expect(here).toBe('/login');
    await signIn('a');
    expect(here).toBe('/dashboard/settings?x=1');
  });

  it('signing out of the waiting room (the app was never shown) leaves no destination', async () => {
    probe.mockResolvedValue('no-answer');
    act(() => useAuthStore.setState({ ...sessionFor('a', -60), sessionGeneration: 1 }));
    tree('/dashboard/settings');
    await settle();
    expect(screen.getByRole('region', { name: 'Waiting for the server' })).toBeInTheDocument();
    probe.mockResolvedValue('ok');
    fireEvent.click(screen.getByRole('button', { name: /sign out/i }));
    await settle();
    expect(here).toBe('/login');
    await signIn('b');
    expect(here).toBe('/dashboard');
  });

  it.each([
    { guards: 'one guard kept by the router', guardPerPage: false },
    { guards: 'a new guard for each page', guardPerPage: true },
  ])('also after moving between pages before signing out, with $guards', async ({ guardPerPage }) => {
    act(() => useAuthStore.getState().setAuth(sessionFor('a')));
    tree('/dashboard', { guardPerPage });
    await settle();
    const signOutBefore = screen.getByRole('button', { name: 'Sign out' });
    fireEvent.click(screen.getAllByRole('button', { name: /Insights/ })[0]);
    await settle();
    expect(here).toBe('/dashboard/insights');
    // The layout under the guard is kept or replaced with it, so this shows which of the two cases really ran.
    expect(screen.getByRole('button', { name: 'Sign out' }) === signOutBefore).toBe(!guardPerPage);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await settle();
    await signIn('b');
    expect(here).toBe('/dashboard');
  });
});
