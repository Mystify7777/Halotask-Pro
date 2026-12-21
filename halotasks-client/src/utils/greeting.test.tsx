import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getGreeting, getGreetingForHour, msUntilNextHour, useTimeGreeting } from './greeting';

// Issue #78 — the greeting comes from the local clock only.

function Probe() {
  return <p data-testid="g">{useTimeGreeting()}</p>;
}

describe('getGreetingForHour boundaries', () => {
  it.each([
    [0, 'Good night'], [4, 'Good night'],
    [5, 'Good morning'], [9, 'Good morning'],
    [10, 'Good afternoon'], [15, 'Good afternoon'],
    [16, 'Good evening'], [20, 'Good evening'],
    [21, 'Good night'], [23, 'Good night'],
  ])('hour %i -> %s', (hour, expected) => {
    expect(getGreetingForHour(hour)).toBe(expected);
  });
});

describe('msUntilNextHour', () => {
  it('is the time to the next top of the hour', () => {
    expect(msUntilNextHour(new Date(2026, 11, 20, 9, 59, 30, 0))).toBe(30_000);
    expect(msUntilNextHour(new Date(2026, 11, 20, 9, 0, 0, 0))).toBe(3_600_000);
  });
});

describe('useTimeGreeting', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.documentElement.removeAttribute('data-theme');
  });

  it('shows the daytime greeting even when the Night theme is applied (regression)', () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0));
    document.documentElement.setAttribute('data-theme', 'night');
    localStorage.setItem('halotasks:theme_override', 'night');
    render(<Probe />);
    expect(screen.getByTestId('g').textContent).toBe('Good afternoon');
    expect(getGreeting(new Date(2026, 11, 20, 12))).not.toBe('Good night');
    localStorage.clear();
  });

  it('shows the night greeting at night even under a daytime theme', () => {
    vi.setSystemTime(new Date(2026, 11, 20, 23, 0, 0));
    document.documentElement.setAttribute('data-theme', 'midday');
    render(<Probe />);
    expect(screen.getByTestId('g').textContent).toBe('Good night');
  });

  it('updates when the hour boundary passes, without a reload', () => {
    vi.setSystemTime(new Date(2026, 11, 20, 9, 59, 59, 0));
    render(<Probe />);
    expect(screen.getByTestId('g').textContent).toBe('Good morning');
    act(() => { vi.advanceTimersByTime(1500); });
    expect(screen.getByTestId('g').textContent).toBe('Good afternoon');
  });

  it('re-checks when the tab becomes visible again', () => {
    vi.setSystemTime(new Date(2026, 11, 20, 9, 30, 0));
    render(<Probe />);
    vi.setSystemTime(new Date(2026, 11, 20, 17, 0, 0));
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(screen.getByTestId('g').textContent).toBe('Good evening');
  });
});
