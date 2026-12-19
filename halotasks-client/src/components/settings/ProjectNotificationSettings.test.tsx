import 'fake-indexeddb/auto';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiClient } from '../../services/api';
import { useAuthStore } from '../../store/authStore';
import { resetAuth, setOnline, signIn } from '../../projects/testSupport';
import ProjectNotificationSettings from './ProjectNotificationSettings';

// P8c: the "Project notifications" switch. The real component, store, service and API client run; only the network hop is replayed by a
// fake server that holds one preference. Not proven: a real server, a real browser permission prompt, a real push.

let seen: InternalAxiosRequestConfig[] = [];
let stored = false;
let hold: { release: () => void } | null = null;
const requestPermission = vi.fn();

const http = (config: InternalAxiosRequestConfig, status: number, data: unknown) => {
  const response = { data, status, statusText: '', headers: {}, config };
  if (status >= 200 && status < 300) return response;
  throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
};
const server: { reply: ((config: InternalAxiosRequestConfig) => Promise<unknown>) | null } = { reply: null };
const fakeServer: AxiosAdapter = async (config) => {
  seen.push(config);
  if (server.reply) return server.reply(config) as never;
  if (config.method === 'put') stored = JSON.parse(String(config.data)).push;
  return http(config, 200, { push: stored });
};

const browser = (permission: NotificationPermission | 'unsupported') => {
  if (permission === 'unsupported') {
    Reflect.deleteProperty(window, 'Notification');
    Reflect.deleteProperty(window, 'PushManager');
    return;
  }
  Object.defineProperty(window, 'Notification', { configurable: true, value: { permission, requestPermission } });
  Object.defineProperty(window, 'PushManager', { configurable: true, value: function PushManager() {} });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.reject(new Error('must not be touched')) } });
  (navigator.serviceWorker as unknown as { ready: Promise<unknown> }).ready.catch(() => {});
};

let original: unknown;
beforeEach(() => {
  seen = [];
  stored = false;
  hold = null;
  server.reply = null;
  requestPermission.mockReset();
  original = apiClient.defaults.adapter;
  apiClient.defaults.adapter = fakeServer;
  resetAuth();
  signIn('a');
  setOnline(true);
  browser('granted');
});
afterEach(() => {
  apiClient.defaults.adapter = original as AxiosAdapter;
});

const switchEl = () => screen.findByRole('checkbox', { name: 'Notify me when I am assigned a task' });

describe('ProjectNotificationSettings', () => {
  it('is OFF by default and says what it does and does not send', async () => {
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    expect(input).not.toBeChecked();
    expect(input).toBeEnabled();
    expect(screen.getByRole('heading', { name: 'Project notifications' })).toBeInTheDocument();
    expect(screen.getByText(/Off by default/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing is\s+sent for tasks you assign to yourself/)).toBeInTheDocument();
    expect(screen.queryByText(/email/i)).toBeNull();
    expect(seen.map((c) => [c.method, c.url])).toEqual([['get', '/api/me/notifications']]);
  });

  it('shows what the server holds', async () => {
    stored = true;
    render(<ProjectNotificationSettings />);
    expect(await switchEl()).toBeChecked();
  });

  it('turning it on and off sends exactly { push } and shows what the server answered', async () => {
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    await user.click(input);
    await waitFor(() => expect(input).toBeChecked());
    await user.click(input);
    await waitFor(() => expect(input).not.toBeChecked());
    const writes = seen.filter((c) => c.method === 'put');
    expect(writes.map((c) => JSON.parse(String(c.data)))).toEqual([{ push: true }, { push: false }]);
    expect(writes.every((c) => c.url === '/api/me/notifications' && c.params === undefined)).toBe(true);
  });

  it('never asks for permission and never touches the service worker or a subscription', async () => {
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    await user.click(await switchEl());
    await waitFor(() => expect(stored).toBe(true));
    expect(requestPermission).not.toHaveBeenCalled();
    expect(seen.every((c) => String(c.url).startsWith('/api/me/notifications'))).toBe(true);
  });

  it.each([
    ['permission not asked yet', 'default'],
    ['permission denied', 'denied'],
    ['no push support in this browser', 'unsupported'],
  ] as const)('%s: it cannot be turned on, and says why', async (_name, state) => {
    browser(state);
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    expect(input).toBeDisabled();
    expect(input).not.toBeChecked();
    expect(screen.getByRole('note')).toHaveTextContent(/not enabled here/);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it('a setting that is already ON can still be turned OFF after permission was withdrawn', async () => {
    stored = true;
    browser('denied');
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    expect(input).toBeChecked();
    expect(input).toBeEnabled();
    await user.click(input);
    await waitFor(() => expect(input).not.toBeChecked());
    expect(stored).toBe(false);
  });

  it('offline: the switch cannot be changed and says so; nothing is sent', async () => {
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    expect(input).toBeDisabled();
    expect(screen.getAllByRole('note').some((n) => /offline/i.test(n.textContent ?? ''))).toBe(true);
    await user.click(input);
    expect(seen.filter((c) => c.method === 'put')).toEqual([]);
  });

  it('a failed save changes nothing on screen and shows an error', async () => {
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    server.reply = async (config) => http(config, 500, { message: 'Server error' });
    await user.click(input);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Server error|could not save/i);
    expect(input).not.toBeChecked();
  });

  it('an answer that is not exactly { push: boolean } is never shown as the new setting', async () => {
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    server.reply = async (config) => http(config, 200, { push: true, email: true });
    await user.click(input);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be confirmed/);
    expect(input).not.toBeChecked();
  });

  it('what the server answers is what is shown, even when it differs from what was asked', async () => {
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    const input = await switchEl();
    server.reply = async (config) => http(config, 200, { push: false });
    await user.click(input);
    await waitFor(() => expect(seen.filter((c) => c.method === 'put')).toHaveLength(1));
    expect(input).not.toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a new token for the same account while the first read is pending reloads instead of staying on "Loading"', async () => {
    let releaseFirst: () => void = () => {};
    server.reply = (config) =>
      new Promise((resolve) => {
        releaseFirst = () => resolve(http(config, 200, { push: false }));
      });
    render(<ProjectNotificationSettings />);
    await waitFor(() => expect(seen).toHaveLength(1));
    server.reply = null;
    stored = true;
    act(() => useAuthStore.getState().setAuth({ token: 't-a2', user: { id: 'a', name: 'User a', email: 'a@x.test' } }));
    await act(async () => releaseFirst());
    expect(await switchEl()).toBeChecked();
    expect(seen.map((c) => c.headers.get('Authorization'))).toEqual(['Bearer t-a', 'Bearer t-a2']);
  });

  it('a load failure or an unreadable answer shows no switch at all', async () => {
    server.reply = async (config) => http(config, 500, { message: 'x' });
    const { unmount } = render(<ProjectNotificationSettings />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/);
    expect(screen.queryByRole('checkbox')).toBeNull();
    unmount();
    server.reply = async (config) => http(config, 200, { push: 'yes' });
    render(<ProjectNotificationSettings />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be loaded/);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('a late answer for an account that signed out is ignored: the next account sees its own value', async () => {
    let releaseA: () => void = () => {};
    server.reply = (config) =>
      new Promise((resolve) => {
        releaseA = () => resolve(http(config, 200, { push: true }));
      });
    render(<ProjectNotificationSettings />);
    await waitFor(() => expect(seen).toHaveLength(1));
    server.reply = null;
    stored = false;
    signIn('b');
    expect(await switchEl()).not.toBeChecked();
    await act(async () => releaseA());
    expect(await switchEl()).not.toBeChecked();
    expect(seen[0].headers.get('Authorization')).toBe('Bearer t-a');
    expect(seen[1].headers.get('Authorization')).toBe('Bearer t-b');
  });

  it('a save that finishes after the account changed is ignored (no value, no error for the new account)', async () => {
    const user = userEvent.setup();
    render(<ProjectNotificationSettings />);
    await switchEl();
    let releaseWrite: () => void = () => {};
    server.reply = (config) =>
      new Promise((resolve) => {
        releaseWrite = () => resolve(http(config, 200, { push: true }));
      });
    await user.click(await switchEl());
    await waitFor(() => expect(seen.filter((c) => c.method === 'put')).toHaveLength(1));
    server.reply = null;
    stored = false;
    signIn('b');
    expect(await switchEl()).not.toBeChecked();
    await act(async () => releaseWrite());
    expect(await switchEl()).not.toBeChecked();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
