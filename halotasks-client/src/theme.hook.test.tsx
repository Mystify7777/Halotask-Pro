import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAdaptiveTheme, STORAGE_KEY_MODE, STORAGE_KEY_TIME_BASED, LEGACY_KEY_OVERRIDE } from './theme';
import { getGreeting, useTimeGreeting } from './utils/greeting';

// Issues #82 and #83 — the theme hook with a controllable OS preference and clock.

let osDark = false;
const listeners = new Set<(event: MediaQueryListEvent) => void>();
const setOsDark = (dark: boolean) => {
  osDark = dark;
  act(() => listeners.forEach((listener) => listener({ matches: dark } as MediaQueryListEvent)));
};

const at = (hour: number, minute = 0, second = 0) => vi.setSystemTime(new Date(2026, 11, 20, hour, minute, second));
const applied = () => document.documentElement.getAttribute('data-theme');
const hook = () => renderHook(() => useAdaptiveTheme());

beforeEach(() => {
  vi.useFakeTimers();
  at(12);
  osDark = false;
  listeners.clear();
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    get matches() { return query.includes('dark') ? osDark : false; },
    media: query,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('System (the default)', () => {
  it('is the default for a new user, with Time-based off', () => {
    const { result } = hook();
    expect(result.current.mode).toBe('system');
    expect(result.current.timeBased).toBe(false);
  });

  it('light OS preference -> Light Monochrome, even at night by the clock', () => {
    at(23);
    const { result } = hook();
    expect(result.current.theme).toBe('light-mono');
    expect(applied()).toBe('light-mono');
  });

  it('dark OS preference -> Dark Monochrome, even at midday by the clock', () => {
    osDark = true;
    const { result } = hook();
    expect(result.current.theme).toBe('dark-mono');
    expect(applied()).toBe('dark-mono');
  });

  it('follows the OS live while System is selected, in both directions, with no reload', () => {
    const { result } = hook();
    expect(applied()).toBe('light-mono');
    setOsDark(true);
    expect(result.current.theme).toBe('dark-mono');
    expect(applied()).toBe('dark-mono');
    setOsDark(false);
    expect(applied()).toBe('light-mono');
  });

  it('an OS change does nothing to an explicit choice', () => {
    const { result } = hook();
    act(() => result.current.setMode('light'));
    setOsDark(true);
    expect(applied()).toBe('light-mono');
    act(() => result.current.setMode('dark'));
    setOsDark(false);
    expect(applied()).toBe('dark-mono');
  });

  it('switching to System later uses the OS value that changed in the meantime', () => {
    const { result } = hook();
    act(() => result.current.setMode('light'));
    setOsDark(true);
    act(() => result.current.setMode('system'));
    expect(applied()).toBe('dark-mono');
  });

  it('stops listening to the OS when the app unmounts', () => {
    const { unmount } = hook();
    expect(listeners.size).toBe(1);
    unmount();
    expect(listeners.size).toBe(0);
  });
});

describe('explicit modes and persistence', () => {
  it('Light Monochrome and Dark Monochrome apply and are saved', () => {
    const { result } = hook();
    act(() => result.current.setMode('dark'));
    expect(applied()).toBe('dark-mono');
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('dark');
    act(() => result.current.setMode('light'));
    expect(applied()).toBe('light-mono');
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('light');
  });

  it('a saved choice survives a reload (fresh mount) and a sign-out/sign-in (storage untouched)', () => {
    const first = hook();
    act(() => first.result.current.setMode('dark'));
    first.unmount();
    document.documentElement.removeAttribute('data-theme');

    const second = hook();
    expect(second.result.current.mode).toBe('dark');
    expect(applied()).toBe('dark-mono');
  });

  it('the browser theme-color follows the applied theme', () => {
    const { result } = hook();
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#262626');
    act(() => result.current.setMode('dark'));
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#0A0A0A');
  });

  it('migrates a returning user once and then uses the new keys only', () => {
    localStorage.setItem(LEGACY_KEY_OVERRIDE, 'night');
    const { result } = hook();
    expect(result.current.mode).toBe('dark');
    expect(result.current.timeBased).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('dark');
    expect(localStorage.getItem(STORAGE_KEY_TIME_BASED)).toBe('false');
    localStorage.setItem(LEGACY_KEY_OVERRIDE, 'sunrise'); // later legacy noise is ignored
    expect(hook().result.current.mode).toBe('dark');
  });

  it('keeps working when storage is unavailable (the choice lasts for the page view)', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    const { result } = hook();
    act(() => result.current.setMode('dark'));
    expect(applied()).toBe('dark-mono');
    setItem.mockRestore();
  });

  it('follows a change made in another tab', () => {
    const { result } = hook();
    localStorage.setItem(STORAGE_KEY_MODE, 'dark');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY_MODE, newValue: 'dark' })); });
    expect(result.current.mode).toBe('dark');
    expect(applied()).toBe('dark-mono');
    localStorage.setItem(STORAGE_KEY_TIME_BASED, 'true');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: STORAGE_KEY_TIME_BASED })); });
    expect(applied()).toBe('midday');
  });

  it('ignores storage events for unrelated keys', () => {
    const { result } = hook();
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' })); });
    expect(result.current.mode).toBe('system');
  });
});

describe('Time-based (opt-in)', () => {
  it('is off unless the person turns it on: no timer, no palette, even at night', () => {
    at(23);
    const { result } = hook();
    expect(result.current.timeBased).toBe(false);
    expect(applied()).toBe('light-mono');
    expect(vi.getTimerCount()).toBe(0);
    act(() => { vi.advanceTimersByTime(3 * 3_600_000); });
    expect(applied()).toBe('light-mono');
  });

  it.each([
    [12, 'midday'],
    [23, 'night'],
    [7, 'sunrise'],
    [18, 'sunset'],
  ])('on at %i:00 -> %s immediately after the toggle', (hour, expected) => {
    at(hour);
    const { result } = hook();
    act(() => result.current.setTimeBased(true));
    expect(result.current.theme).toBe(expected);
    expect(applied()).toBe(expected);
    expect(localStorage.getItem(STORAGE_KEY_TIME_BASED)).toBe('true');
  });

  it('turning it off immediately returns to the saved fixed choice, at any hour', () => {
    at(23);
    const { result } = hook();
    act(() => result.current.setMode('light'));
    act(() => result.current.setTimeBased(true));
    expect(applied()).toBe('night');
    act(() => result.current.setTimeBased(false));
    expect(applied()).toBe('light-mono');
    expect(localStorage.getItem(STORAGE_KEY_TIME_BASED)).toBe('false');
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('light'); // the fixed choice was never lost
  });

  it('toggling Time-based does not change the saved mode', () => {
    const { result } = hook();
    act(() => result.current.setMode('dark'));
    act(() => result.current.setTimeBased(true));
    act(() => result.current.setTimeBased(false));
    expect(result.current.mode).toBe('dark');
  });

  it('is saved and restored on reload', () => {
    at(23);
    const first = hook();
    act(() => first.result.current.setTimeBased(true));
    first.unmount();
    document.documentElement.removeAttribute('data-theme');
    const second = hook();
    expect(second.result.current.timeBased).toBe(true);
    expect(applied()).toBe('night');
  });

  it('crosses each time boundary on its own, without a refresh: 4:59 -> 5, 9:59 -> 10, 15:59 -> 16, 20:59 -> 21', () => {
    const cases: [number, string, string][] = [
      [4, 'night', 'sunrise'],
      [9, 'sunrise', 'midday'],
      [15, 'midday', 'sunset'],
      [20, 'sunset', 'night'],
    ];
    for (const [hour, before, after] of cases) {
      at(hour, 59, 30);
      const { result, unmount } = hook();
      act(() => result.current.setTimeBased(true));
      expect(applied(), `${hour}:59:30`).toBe(before);
      act(() => { vi.advanceTimersByTime(31_000); });
      expect(applied(), `${hour + 1}:00:01`).toBe(after);
      unmount();
    }
  });

  it('re-checks when a sleeping tab comes back', () => {
    at(9, 30);
    const { result } = hook();
    act(() => result.current.setTimeBased(true));
    expect(applied()).toBe('sunrise');
    at(17, 0); // the laptop slept through the timer
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(applied()).toBe('sunset');
  });

  it('turning it off removes the timer', () => {
    const { result } = hook();
    act(() => result.current.setTimeBased(true));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => result.current.setTimeBased(false));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores the OS preference while on', () => {
    osDark = true;
    const { result } = hook();
    act(() => result.current.setTimeBased(true));
    expect(applied()).toBe('midday');
    setOsDark(false);
    expect(applied()).toBe('midday');
  });
});

describe('landing-page preview', () => {
  it('shows a palette for the session without saving anything or touching the settings', () => {
    const { result } = hook();
    act(() => result.current.setPreviewTheme('night'));
    expect(applied()).toBe('night');
    expect(result.current.mode).toBe('system');
    expect(result.current.timeBased).toBe(false);
    expect(localStorage.getItem(STORAGE_KEY_MODE)).toBe('system'); // the migrated default, not the preview
    act(() => result.current.setPreviewTheme(null));
    expect(applied()).toBe('light-mono');
  });

  it('a reload forgets the preview', () => {
    const first = hook();
    act(() => first.result.current.setPreviewTheme('sunset'));
    first.unmount();
    document.documentElement.removeAttribute('data-theme');
    hook();
    expect(applied()).toBe('light-mono');
  });
});

describe('theme changes leave the rest of the app alone', () => {
  function FormWithTheme() {
    const theme = useAdaptiveTheme();
    const [note, setNote] = useState('');
    const greeting = useTimeGreeting();
    return (
      <div>
        <input aria-label="note" value={note} onChange={(event) => setNote(event.target.value)} />
        <button onClick={() => theme.setMode('dark')}>dark</button>
        <button onClick={() => theme.setTimeBased(true)}>timed</button>
        <button onClick={() => theme.setPreviewTheme('midday')}>preview midday</button>
        <p data-testid="greeting">{greeting}</p>
        <p data-testid="theme">{theme.theme}</p>
      </div>
    );
  }

  it('changing the theme does not reset a half-typed form', () => {
    render(<FormWithTheme />);
    fireEvent.change(screen.getByLabelText('note'), { target: { value: 'buy milk' } });
    fireEvent.click(screen.getByText('dark'));
    fireEvent.click(screen.getByText('timed'));
    expect((screen.getByLabelText('note') as HTMLInputElement).value).toBe('buy milk');
  });

  it('the greeting is from the clock alone: the Dark theme at noon still says Good afternoon', () => {
    at(12);
    render(<FormWithTheme />);
    fireEvent.click(screen.getByText('dark'));
    expect(screen.getByTestId('theme').textContent).toBe('dark-mono');
    expect(screen.getByTestId('greeting').textContent).toBe('Good afternoon');
    expect(getGreeting(new Date(2026, 11, 20, 12))).toBe('Good afternoon');
  });

  it('and a daytime palette at night still says Good night', () => {
    at(23);
    render(<FormWithTheme />);
    fireEvent.click(screen.getByText('preview midday'));
    expect(screen.getByTestId('theme').textContent).toBe('midday');
    expect(screen.getByTestId('greeting').textContent).toBe('Good night');
  });
});

describe('the hand-picked palette', () => {
  it('setPalette does nothing while Time-based is off: nothing applied, nothing saved', () => {
    const { result } = hook();
    act(() => result.current.setPalette('night'));
    expect(result.current.palette).toBeNull();
    expect(applied()).toBe('light-mono');
    expect(localStorage.getItem('halotasks:theme_palette')).toBeNull();
  });

  it('another tab choosing a palette is followed through the storage event', () => {
    localStorage.setItem(STORAGE_KEY_MODE, 'system');
    localStorage.setItem(STORAGE_KEY_TIME_BASED, 'true');
    const { result } = hook();
    expect(applied()).toBe('midday');
    localStorage.setItem('halotasks:theme_palette', 'sunset');
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'halotasks:theme_palette' })); });
    expect(result.current.palette).toBe('sunset');
    expect(applied()).toBe('sunset');
  });
});
