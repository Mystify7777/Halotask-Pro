import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Issues #82 and #83 — the Appearance section of the real Settings page, driven by the REAL theme hook (the context from App is
// replaced by a hook call, so the document's data-theme and localStorage are the real outputs).

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../App', async () => {
  const { useAdaptiveTheme } = await import('../theme');
  return { useTheme: () => useAdaptiveTheme() };
});
vi.mock('../services/userService', () => ({
  userService: { getPreferences: vi.fn(async () => ({ timeZone: 'Asia/Kolkata' })), updatePreferences: vi.fn() },
}));
vi.mock('../offline/cache', () => ({
  setCachedAuthUser: vi.fn(async () => {}),
  clearCachedAuthUser: vi.fn(async () => {}),
}));

import { useAuthStore } from '../store/authStore';
import { STORAGE_KEY_MODE, STORAGE_KEY_PALETTE, STORAGE_KEY_TIME_BASED } from '../theme';
import SettingsPage from './SettingsPage';

let osDark = false;
const listeners = new Set<(event: MediaQueryListEvent) => void>();
const applied = () => document.documentElement.getAttribute('data-theme');
const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(name) }) as HTMLInputElement;
const timeBased = () => screen.getByRole('checkbox', { name: 'Time-based theme' }) as HTMLInputElement;
const signIn = () => {
  const token = `${btoa('{}')}.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`;
  useAuthStore.getState().setAuth({ token, user: { id: 'a', name: 'Alice', email: 'a@x.test', timeZone: 'Asia/Kolkata' } });
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] }); // fixed clock, real timers so userEvent keeps working
  vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
  osDark = false;
  listeners.clear();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    get matches() { return query.includes('dark') ? osDark : false; },
    media: query,
    addEventListener: (_t: string, l: (event: MediaQueryListEvent) => void) => listeners.add(l),
    removeEventListener: (_t: string, l: (event: MediaQueryListEvent) => void) => listeners.delete(l),
  })) as unknown as typeof window.matchMedia;
  signIn();
});
afterEach(() => {
  vi.useRealTimers();
  useAuthStore.getState().clearAuth();
  localStorage.clear();
});

describe('Appearance controls', () => {
  it('shows System, Light Monochrome and Dark Monochrome as one radio group, System selected by default', () => {
    render(<SettingsPage />);
    const group = screen.getByRole('group', { name: 'Theme' });
    expect(within(group).getAllByRole('radio').map((r) => (r.closest('label') as HTMLElement).textContent)).toEqual([
      'SystemFollows your device (currently light)',
      'Light MonochromeClean, neutral light',
      'Dark MonochromeSubdued charcoal dark',
    ]);
    expect(radio('System').checked).toBe(true);
    expect(radio('Light Monochrome').checked).toBe(false);
    expect(radio('Dark Monochrome').checked).toBe(false);
  });

  it('keeps Time-based clearly separate: its own switch, off by default, with the schedule listed', () => {
    render(<SettingsPage />);
    expect(timeBased().checked).toBe(false);
    expect(timeBased()).toHaveAccessibleDescription(/Off by default/);
    const schedule = screen.getByRole('list', { name: 'Time-based theme schedule' });
    expect(within(schedule).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Sunrise 5 AM - 10 AM', 'Midday 10 AM - 4 PM', 'Sunset 4 PM - 9 PM', 'Night 9 PM - 5 AM',
    ]);
    // the old four-card picker is gone, so no fixed "Night" choice can be mistaken for the time of day
    expect(screen.queryByRole('button', { name: /Switch to/ })).toBeNull();
    expect(screen.queryByText('Adaptive theme')).toBeNull();
  });

  it('System names what it currently follows and updates when the OS changes', () => {
    render(<SettingsPage />);
    expect(screen.getByRole('status')).toHaveTextContent('Using Light Monochrome, because your device is set to light.');
    osDark = true;
    act(() => listeners.forEach((listener) => listener({ matches: true } as MediaQueryListEvent)));
    expect(applied()).toBe('dark-mono');
    expect(screen.getByRole('status')).toHaveTextContent('Using Dark Monochrome, because your device is set to dark.');
    expect(screen.getByText('Follows your device (currently dark)')).toBeInTheDocument();
  });

  it('choosing Dark Monochrome applies and saves it; choosing Light does the same', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(radio('Dark Monochrome'));
    expect(applied()).toBe('dark-mono');
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('dark');
    expect(screen.getByRole('status')).toHaveTextContent('Using Dark Monochrome.');
    await user.click(radio('Light Monochrome'));
    expect(applied()).toBe('light-mono');
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('light');
  });

  it('the radio group works from the keyboard', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    radio('System').focus();
    await user.keyboard('{ArrowDown}');
    expect(radio('Light Monochrome')).toHaveFocus();
    expect(radio('Light Monochrome').checked).toBe(true);
    expect(applied()).toBe('light-mono');
  });

  it('turning Time-based on is explicit, applies the current palette at once and says it controls the look', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(timeBased());
    expect(applied()).toBe('midday');
    expect(localStorage.getItem(STORAGE_KEY_TIME_BASED)).toBe('true');
    expect(screen.getByRole('status')).toHaveTextContent('Time-based theme is on: using Midday colours for this time of day.');
    expect(screen.getByRole('status')).toHaveTextContent('Your System choice applies again when you turn it off.');
  });

  it('turning Time-based off at night returns to the fixed choice, not to the night palette', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 23, 0, 0));
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(radio('Dark Monochrome'));
    await user.click(timeBased());
    expect(applied()).toBe('night');
    await user.click(timeBased());
    expect(applied()).toBe('dark-mono');
    await user.click(radio('Light Monochrome'));
    await user.click(timeBased());
    await user.click(timeBased());
    expect(applied()).toBe('light-mono');
  });

  it('picking a fixed mode while Time-based is on is remembered but does not override it', async () => {
    const user = userEvent.setup();
    render(<SettingsPage />);
    await user.click(timeBased());
    await user.click(radio('Dark Monochrome'));
    expect(applied()).toBe('midday');
    expect(screen.getByRole('status')).toHaveTextContent('Your Dark Monochrome choice applies again when you turn it off.');
    await user.click(timeBased());
    expect(applied()).toBe('dark-mono');
  });

  it('a returning user who pinned Night opens Settings on Dark Monochrome with Time-based off', () => {
    localStorage.setItem('halotasks:theme_override', 'night');
    render(<SettingsPage />);
    expect(radio('Dark Monochrome').checked).toBe(true);
    expect(timeBased().checked).toBe(false);
    expect(applied()).toBe('dark-mono');
  });

  it('a returning user who switched the old adaptive toggle on keeps Time-based on', () => {
    localStorage.setItem('halotasks:theme_adaptive', 'true');
    render(<SettingsPage />);
    expect(timeBased().checked).toBe(true);
    expect(applied()).toBe('midday');
  });
});

describe('account and session startup', () => {
  it('signing out and back in, or switching accounts, never changes the saved theme', async () => {
    const user = userEvent.setup();
    const first = render(<SettingsPage />);
    await user.click(radio('Dark Monochrome'));
    await user.click(timeBased());
    first.unmount();
    const before = [localStorage.getItem(STORAGE_KEY_MODE), localStorage.getItem(STORAGE_KEY_TIME_BASED)];

    useAuthStore.getState().clearAuth();
    expect([localStorage.getItem(STORAGE_KEY_MODE), localStorage.getItem(STORAGE_KEY_TIME_BASED)]).toEqual(before);
    useAuthStore.getState().setAuth({
      token: `${btoa('{}')}.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`,
      user: { id: 'b', name: 'Bob', email: 'b@x.test', timeZone: 'UTC' },
    });
    document.documentElement.removeAttribute('data-theme');
    render(<SettingsPage />);
    expect(timeBased().checked).toBe(true);
    expect(radio('Dark Monochrome').checked).toBe(true);
    expect(applied()).toBe('midday');
  });

  describe('picking a palette by hand while Time-based is on', () => {
    const palette = (name: string) => screen.getByRole('radio', { name: new RegExp(`^${name}`) }) as HTMLInputElement;

    it('offers Automatic and the four palettes only while Time-based is on, Automatic selected', async () => {
      const user = userEvent.setup();
      render(<SettingsPage />);
      expect(screen.queryByRole('group', { name: 'Palette' })).toBeNull();
      await user.click(timeBased());
      const group = screen.getByRole('group', { name: 'Palette' });
      expect(within(group).getAllByRole('radio').map((r) => r.closest('label')?.querySelector('.theme-card-label')?.textContent)).toEqual(['Automatic', 'Sunrise', 'Midday', 'Sunset', 'Night']);
      expect(palette('Automatic').checked).toBe(true);
    });

    it('a picked palette applies at once, is saved, and stays while the clock moves on', async () => {
      const user = userEvent.setup();
      render(<SettingsPage />);
      await user.click(timeBased());
      await user.click(palette('Night'));
      expect(applied()).toBe('night');
      expect(localStorage.getItem(STORAGE_KEY_PALETTE)).toBe('night');
      expect(screen.getByRole('status')).toHaveTextContent('using Night because you picked it');
      await act(async () => { vi.setSystemTime(new Date(2026, 11, 20, 17, 0, 0)); document.dispatchEvent(new Event('visibilitychange')); });
      expect(applied()).toBe('night');
    });

    it('Automatic goes back to the clock and forgets the pick', async () => {
      const user = userEvent.setup();
      render(<SettingsPage />);
      await user.click(timeBased());
      await user.click(palette('Sunrise'));
      await user.click(palette('Automatic'));
      expect(applied()).toBe('midday');
      expect(localStorage.getItem(STORAGE_KEY_PALETTE)).toBeNull();
    });

    it('turning Time-based off and on again starts on Automatic, not on the old pick', async () => {
      const user = userEvent.setup();
      render(<SettingsPage />);
      await user.click(timeBased());
      await user.click(palette('Night'));
      await user.click(timeBased());
      expect(applied()).toBe('light-mono');
      expect(localStorage.getItem(STORAGE_KEY_PALETTE)).toBeNull();
      await user.click(timeBased());
      expect(applied()).toBe('midday');
      expect(palette('Automatic').checked).toBe(true);
    });

    it('a pick saved on the device is applied on load, and switching modes does not disturb it', async () => {
      localStorage.setItem(STORAGE_KEY_MODE, 'system');
      localStorage.setItem(STORAGE_KEY_TIME_BASED, 'true');
      localStorage.setItem(STORAGE_KEY_PALETTE, 'sunset');
      const user = userEvent.setup();
      render(<SettingsPage />);
      expect(applied()).toBe('sunset');
      expect(palette('Sunset').checked).toBe(true);
      await user.click(radio('Dark Monochrome'));
      expect(applied()).toBe('sunset');
    });
  });
});
