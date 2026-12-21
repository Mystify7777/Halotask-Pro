import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HealthProbeResult } from '../services/healthService';

// Issue #79 on the REAL dashboard page: the sidebar Task Panel has no vague subheading and offers the AI button.
// Same replaced modules as DashboardPage.coldStart.test.tsx (health probe, task API, IndexedDB-backed modules).
const probe = vi.hoisted(() => vi.fn<(signal?: AbortSignal) => Promise<HealthProbeResult>>());
const api = vi.hoisted(() => ({
  getTasks: vi.fn(),
  processSyncQueue: vi.fn(),
}));
vi.mock('../services/healthService', () => ({ probeBackendHealth: probe }));
vi.mock('../services/taskService', () => ({
  taskService: new Proxy({ getTasks: api.getTasks } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : vi.fn(async () => ({}))),
  }),
}));
vi.mock('../offline/cache', () => ({
  getCachedTasks: vi.fn(async () => []),
  getLastSyncTimestamp: vi.fn(async () => null),
  setCachedTasks: vi.fn(async () => {}),
  setLastSyncTimestamp: vi.fn(async () => {}),
  setCachedAuthUser: vi.fn(async () => {}),
  clearCachedAuthUser: vi.fn(async () => {}),
}));
vi.mock('../offline/queueProcessor', () => ({ processSyncQueue: api.processSyncQueue }));
vi.mock('../offline/syncQueue', () => ({ getSyncQueue: vi.fn(async () => []), enqueueSyncAction: vi.fn(async () => {}) }));
vi.mock('../offline/completionEvents', () => ({
  enqueueCompletion: vi.fn(async () => {}),
  makeCompletionTransition: vi.fn(),
}));
vi.mock('../offline/history', () => ({
  getWeekHistory: vi.fn(async () => []),
  requestHistoryReconcile: vi.fn(async () => {}),
  updateTodaySnapshot: vi.fn(async () => {}),
}));
vi.mock('../growth/treeStorage', () => ({
  initTreeStorage: vi.fn(async () => ({ streakDays: 0, lastActiveDate: null, xp: 0 })),
  getTreeState: vi.fn(() => ({ streakDays: 0, lastActiveDate: null, xp: 0 })),
  applyServerGrowth: vi.fn(),
  TreeIdentityError: class extends Error {},
}));
vi.mock('../hooks/usePushSubscription', () => ({
  registerSW: vi.fn(async () => null),
  subscribePush: vi.fn(async () => null),
  relayToServer: vi.fn(async () => {}),
}));
vi.mock('../App', () => ({ useTheme: () => ({ theme: 'midday' }) }));

import AppLayout from '../components/AppLayout';
import ProtectedRoute from '../components/ProtectedRoute';
import LaunchProvider from '../launch/LaunchProvider';
import { useAuthStore } from '../store/authStore';
import { markOnboardingDone } from '../utils/authSession';
import DashboardPage from './DashboardPage';

const b64 = (v: object) => btoa(JSON.stringify(v)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const token = `${b64({ alg: 'HS256' })}.${b64({ userId: 'u1', exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

const mount = () =>
  render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <LaunchProvider>
        <Routes>
          <Route path="/dashboard" element={<ProtectedRoute><AppLayout><DashboardPage /></AppLayout></ProtectedRoute>} />
        </Routes>
      </LaunchProvider>
    </MemoryRouter>,
  );

beforeEach(() => {
  probe.mockReset();
  probe.mockResolvedValue('ok');
  api.getTasks.mockReset();
  api.getTasks.mockResolvedValue([]);
  api.processSyncQueue.mockReset();
  api.processSyncQueue.mockResolvedValue({ processed: 0, failed: 0, remaining: 0 });
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false, media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  localStorage.clear();
  markOnboardingDone();
  useAuthStore.setState({ token, user: { id: 'u1', name: 'u1', email: 'u1@x.test' }, sessionGeneration: 0 });
});
afterEach(() => vi.restoreAllMocks());

const taskPanel = () => screen.getByRole('heading', { name: 'Task Panel' }).closest('.panel') as HTMLElement;

describe('sidebar Task Panel (#79)', () => {
  it('no longer carries the unclear "Fast capture first, polish later." line', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Task Panel' });
    expect(screen.queryByText(/Fast capture first/)).toBeNull();
  });

  it('shows the required title, the reason Add Task is disabled, and the AI button', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Task Panel' });
    const panel = within(taskPanel());
    expect(panel.getByRole('textbox', { name: 'Task title' })).toBeRequired();
    expect(panel.getByRole('button', { name: 'Add Task' })).toBeDisabled();
    expect(panel.getByText(/Task title is required/)).toBeInTheDocument();
    expect(panel.getByRole('button', { name: 'Create tasks with AI' })).toBeInTheDocument();
  });

  it('the sidebar AI button opens the existing AI panel in place of the manual fields, and closing returns them', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Task Panel' });
    const panel = within(taskPanel());
    panel.getByRole('button', { name: 'Create tasks with AI' }).click();
    const ai = await panel.findByRole('region', { name: 'AI task creation' });
    expect(panel.queryByRole('textbox', { name: 'Task title' })).toBeNull();
    within(ai).getByRole('button', { name: 'Close AI panel' }).click();
    await waitFor(() => expect(panel.getByRole('textbox', { name: 'Task title' })).toBeInTheDocument());
  });

  it('manual creation still works from the sidebar: a title enables Add Task and clears the message', async () => {
    mount();
    await screen.findByRole('heading', { name: 'Task Panel' });
    const panel = within(taskPanel());
    const box = panel.getByRole('textbox', { name: 'Task title' });
    const { default: userEvent } = await import('@testing-library/user-event');
    await userEvent.setup().type(box, 'Water plants');
    expect(panel.getByRole('button', { name: 'Add Task' })).toBeEnabled();
    expect(panel.queryByText(/Task title is required/)).toBeNull();
  });
});
