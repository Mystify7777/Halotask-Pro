import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clampFloatingPosition, loadFloatingControls, saveFloatingControls } from '../../utils/floatingControls';
import { useAuthStore } from '../../store/authStore';

vi.mock('../../App', () => ({
  useTheme: () => ({
    theme: 'midday',
    isOverridden: false,
    isAdaptive: true,
    setThemeOverride: vi.fn(),
    setAdaptive: vi.fn(),
    themes: [{ name: 'midday', label: 'Midday', emoji: '☀️', dotColor: '#42A5F5', timeRange: '10 AM - 4 PM' }],
  }),
}));
vi.mock('../../services/userService', () => ({
  userService: { getPreferences: vi.fn(async () => ({ timeZone: 'Asia/Kolkata' })), updatePreferences: vi.fn() },
}));
vi.mock('../../offline/cache', () => ({
  setCachedAuthUser: vi.fn(async () => {}),
  clearCachedAuthUser: vi.fn(async () => {}),
}));
vi.mock('../../launch/launchContext', () => ({
  useLaunch: () => ({
    decision: { state: 'normal-online', access: 'app', unavailable: null, unverified: null },
    readiness: { phase: 'ready', reason: null, retry: vi.fn() },
    serverRecoveries: 0,
  }),
  useOptionalLaunch: () => null,
}));
vi.mock('../../projects/projectsFeature', () => ({
  useProjectsFeature: () => 'disabled',
  useFeatureStore: () => 'disabled',
  featureStatusFor: () => 'disabled',
}));

import AppLayout from '../AppLayout';
import SettingsPage from '../../pages/SettingsPage';

const TOKEN = `${btoa('{}')}.${btoa(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 }))}.sig`;
const ALICE = { id: 'alice', name: 'Alice', email: 'alice@example.com' };
const BOB = { id: 'bob', name: 'Bob', email: 'bob@example.com' };

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
}

function renderLayout(initialPath = '/dashboard/insights') {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <AppLayout>
        <Routes>
          <Route path="/dashboard" element={<div data-testid="dashboard-view">Dashboard</div>} />
          <Route path="/dashboard/insights" element={<div data-testid="insights-view">Insights</div>} />
          <Route path="/dashboard/settings" element={<SettingsPage />} />
        </Routes>
      </AppLayout>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  setViewport(1024, 768);
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  useAuthStore.getState().setAuth({ token: TOKEN, user: ALICE });
});

afterEach(() => {
  useAuthStore.getState().clearAuth();
  localStorage.clear();
});

describe('Floating controls (Issue #51)', () => {
  it('clamps positions to viewport bounds', () => {
    expect(clampFloatingPosition({ x: -50, y: 900 }, { width: 64, height: 64 }, { width: 390, height: 844 })).toEqual({
      x: 8,
      y: 772,
    });
    expect(clampFloatingPosition({ x: 1200, y: 20 }, { width: 56, height: 56 }, { width: 800, height: 600 })).toEqual({
      x: 736,
      y: 20,
    });
  });

  it('allows dragging each orb independently and persists positions without triggering click', () => {
    const first = renderLayout('/dashboard/insights');

    const orbWrap = document.querySelector('[data-floating-control="growth-orb"]') as HTMLElement;
    const fabWrap = document.querySelector('[data-floating-control="quick-add"]') as HTMLElement;

    vi.spyOn(orbWrap, 'getBoundingClientRect').mockReturnValue({
      left: 20,
      top: 600,
      width: 64,
      height: 64,
      right: 84,
      bottom: 664,
      x: 20,
      y: 600,
      toJSON: () => ({}),
    });

    // Drag Growth Tree orb past threshold (>= 6px)
    fireEvent.pointerDown(orbWrap, { pointerId: 1, button: 0, clientX: 50, clientY: 620 });
    fireEvent.pointerMove(orbWrap, { pointerId: 1, clientX: 250, clientY: 320 });
    fireEvent.pointerUp(orbWrap, { pointerId: 1, clientX: 250, clientY: 320 });

    // A click immediately following drag is suppressed so tooltip does not open
    const orbButton = screen.getByRole('button', { name: /Growth tree -/i });
    fireEvent.click(orbButton);
    expect(document.querySelector('.orb-tooltip.visible')).toBeNull();

    // Drag Quick Add FAB
    vi.spyOn(fabWrap, 'getBoundingClientRect').mockReturnValue({
      left: 900,
      top: 600,
      width: 56,
      height: 56,
      right: 956,
      bottom: 656,
      x: 900,
      y: 600,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(fabWrap, { pointerId: 2, button: 0, clientX: 920, clientY: 620 });
    fireEvent.pointerMove(fabWrap, { pointerId: 2, clientX: 720, clientY: 420 });
    fireEvent.pointerUp(fabWrap, { pointerId: 2, clientX: 720, clientY: 420 });
    fireEvent.click(screen.getByRole('button', { name: 'Add new task' }));
    expect(screen.queryByTestId('dashboard-view')).toBeNull();

    first.unmount();

    // Remount (simulating refresh): persisted positions are restored
    renderLayout('/dashboard/insights');
    const restoredOrb = document.querySelector('[data-floating-control="growth-orb"]') as HTMLElement;
    const restoredFab = document.querySelector('[data-floating-control="quick-add"]') as HTMLElement;
    expect(restoredOrb.style.left).toBe('220px');
    expect(restoredOrb.style.top).toBe('300px');
    expect(restoredFab.style.left).toBe('700px');
    expect(restoredFab.style.top).toBe('400px');
  });

  it('preserves click behavior when pointer movement is below drag threshold', async () => {
    const user = userEvent.setup();
    renderLayout('/dashboard/insights');

    const orbWrap = document.querySelector('[data-floating-control="growth-orb"]') as HTMLElement;
    fireEvent.pointerDown(orbWrap, { pointerId: 1, button: 0, clientX: 50, clientY: 620 });
    fireEvent.pointerMove(orbWrap, { pointerId: 1, clientX: 52, clientY: 621 });
    fireEvent.pointerUp(orbWrap, { pointerId: 1, clientX: 52, clientY: 621 });
    await user.click(screen.getByRole('button', { name: /Growth tree -/i }));
    expect(document.querySelector('.orb-tooltip.visible')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Add new task' }));
    expect(screen.getByTestId('dashboard-view')).toBeInTheDocument();
  });

  it('allows hiding each control independently, persists across refresh, and restores/resets from Settings', async () => {
    const user = userEvent.setup();
    const first = renderLayout('/dashboard/settings');

    await user.click(screen.getByRole('button', { name: 'Hide Growth Tree' }));
    expect(document.querySelector('[data-floating-control="growth-orb"]')).toBeNull();
    expect(document.querySelector('[data-floating-control="quick-add"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Hide Quick Add' }));
    expect(document.querySelector('[data-floating-control="quick-add"]')).toBeNull();

    first.unmount();

    // Remount on Settings: both stay hidden, toggles reflect hidden state
    renderLayout('/dashboard/settings');
    expect(document.querySelector('[data-floating-control="growth-orb"]')).toBeNull();
    expect(document.querySelector('[data-floating-control="quick-add"]')).toBeNull();

    const growthToggle = screen.getByLabelText('Show Growth Tree button') as HTMLInputElement;
    const quickAddToggle = screen.getByLabelText('Show Quick Add button') as HTMLInputElement;
    expect(growthToggle.checked).toBe(false);
    expect(quickAddToggle.checked).toBe(false);

    // Restore via "Show all floating controls"
    await user.click(screen.getByRole('button', { name: 'Show all floating controls' }));
    expect(document.querySelector('[data-floating-control="growth-orb"]')).not.toBeNull();
    expect(document.querySelector('[data-floating-control="quick-add"]')).not.toBeNull();
    expect(growthToggle.checked).toBe(true);
    expect(quickAddToggle.checked).toBe(true);

    // Nudge via keyboard (Alt+ArrowRight) and then reset from Settings
    const orbWrap = document.querySelector('[data-floating-control="growth-orb"]') as HTMLElement;
    fireEvent.keyDown(orbWrap, { key: 'ArrowRight', altKey: true });
    expect(orbWrap.style.left).toBe('16px');

    const resetBtn = screen.getByRole('button', { name: 'Reset floating control positions' });
    expect(resetBtn).toBeEnabled();
    await user.click(resetBtn);
    expect(orbWrap.style.left).toBe('');
    expect(resetBtn).toBeDisabled();
  });

  it('clamps restored positions when viewport shrinks on resize', () => {
    saveFloatingControls(ALICE.id, {
      'growth-orb': { position: { x: 920, y: 680 }, hidden: false },
      'quick-add': { position: null, hidden: false },
    });

    setViewport(390, 600);
    renderLayout('/dashboard/insights');

    const orbWrap = document.querySelector('[data-floating-control="growth-orb"]') as HTMLElement;
    expect(parseInt(orbWrap.style.left, 10)).toBeLessThanOrEqual(390 - 64 - 8);
    expect(parseInt(orbWrap.style.top, 10)).toBeLessThanOrEqual(600 - 64 - 8);

    act(() => {
      setViewport(320, 480);
      window.dispatchEvent(new Event('resize'));
    });

    expect(parseInt(orbWrap.style.left, 10)).toBeLessThanOrEqual(320 - 64 - 8);
    expect(parseInt(orbWrap.style.top, 10)).toBeLessThanOrEqual(480 - 64 - 8);
  });

  it('isolates floating control preferences per user account', () => {
    saveFloatingControls(ALICE.id, {
      'growth-orb': { position: { x: 150, y: 150 }, hidden: true },
      'quick-add': { position: { x: 250, y: 250 }, hidden: false },
    });

    const view = renderLayout('/dashboard/insights');
    expect(document.querySelector('[data-floating-control="growth-orb"]')).toBeNull();

    act(() => {
      useAuthStore.getState().setAuth({ token: TOKEN, user: BOB });
    });

    const bobOrb = document.querySelector('[data-floating-control="growth-orb"]') as HTMLElement;
    const bobFab = document.querySelector('[data-floating-control="quick-add"]') as HTMLElement;
    expect(bobOrb).not.toBeNull();
    expect(bobOrb.style.left).toBe('');
    expect(bobFab.style.left).toBe('');
    expect(loadFloatingControls(ALICE.id)['growth-orb'].hidden).toBe(true);

    view.unmount();
  });
});
