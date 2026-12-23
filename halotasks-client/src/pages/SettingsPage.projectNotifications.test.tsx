import 'fake-indexeddb/auto';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosAdapter } from 'axios';

// P8c: the project notification section is part of the Settings page only when this server has projects, between Time zone and
// Account. The page never starts the projects check itself (AppLayout does that once per session).

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('../App', () => ({
  useTheme: () => ({
    theme: 'light-mono',
    mode: 'system',
    timeBased: false,
    systemDark: false,
    setMode: vi.fn(),
    setTimeBased: vi.fn(),
    themes: [{ name: 'midday', label: 'Midday', emoji: '☀️', dotColor: '#fff', timeRange: '10am–4pm' }],
  }),
}));
vi.mock('../services/userService', () => ({
  userService: { getPreferences: vi.fn(async () => ({ timeZone: 'Asia/Kolkata' })), updatePreferences: vi.fn() },
}));

import { apiClient } from '../services/api';
import { recordFeatureStatus, useFeatureStore } from '../projects/projectsFeature';
import { resetAuth, signIn } from '../projects/testSupport';
import { useAuthStore } from '../store/authStore';
import SettingsPage from './SettingsPage';

const calls: string[] = [];
let original: unknown;
beforeEach(() => {
  calls.length = 0;
  original = apiClient.defaults.adapter;
  apiClient.defaults.adapter = (async (config) => {
    calls.push(`${config.method} ${config.url}`);
    return { data: { push: false }, status: 200, statusText: '', headers: {}, config };
  }) as AxiosAdapter;
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
});
afterEach(() => {
  apiClient.defaults.adapter = original as AxiosAdapter;
});

const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

describe('SettingsPage and project notifications', () => {
  it.each(['unknown', 'disabled'] as const)('is absent while projects are %s, and nothing is requested for it', async (status) => {
    useFeatureStore.setState({ generation: useAuthStore.getState().sessionGeneration, status });
    render(<SettingsPage />);
    expect(headings()).toEqual(['Appearance', 'Time zone', 'Account']);
    await act(async () => {});
    expect(calls.filter((c) => c.includes('/api/me/notifications'))).toEqual([]);
    expect(calls.filter((c) => c.includes('/api/projects'))).toEqual([]);
  });

  it('is shown between Time zone and Account when projects are enabled for this session', async () => {
    act(() => recordFeatureStatus('enabled', useAuthStore.getState().sessionGeneration));
    render(<SettingsPage />);
    expect(headings()).toEqual(['Appearance', 'Time zone', 'Project notifications', 'Account']);
    expect(await screen.findByRole('checkbox', { name: 'Notify me when I am assigned a task' })).toBeInTheDocument();
  });

  it('an answer recorded for an older session does not show it', () => {
    const old = useAuthStore.getState().sessionGeneration;
    act(() => recordFeatureStatus('enabled', old));
    signIn('b');
    render(<SettingsPage />);
    expect(headings()).toEqual(['Appearance', 'Time zone', 'Account']);
  });

  it('keeps the appearance (Theme, Time-based theme) and account controls', () => {
    act(() => recordFeatureStatus('enabled', useAuthStore.getState().sessionGeneration));
    render(<SettingsPage />);
    expect(screen.getByRole('group', { name: 'Theme' })).toBeInTheDocument();
    expect(screen.getByLabelText('Time-based theme')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change password' })).toBeInTheDocument();
  });
});
