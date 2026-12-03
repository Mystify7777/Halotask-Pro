import { act } from '@testing-library/react';
import { AxiosError } from 'axios';
import { useAuthStore } from '../store/authStore';
import type { Project, ProjectMemberRow } from './types';

export const session = (id: string) => ({ token: `t-${id}`, user: { id, name: `User ${id}`, email: `${id}@x.test` } });
export const signIn = (id: string) => act(() => useAuthStore.getState().setAuth(session(id)));
export const signOut = () => act(() => useAuthStore.getState().clearAuth());
export const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)); });
export const resetAuth = () => useAuthStore.setState({ token: null, user: null, sessionGeneration: 0 });

export const httpError = (status: number, message = 'x') =>
  new AxiosError('failed', 'ERR_BAD_RESPONSE', undefined, undefined, { status, data: { message }, statusText: '', headers: {}, config: {} as never });
export const networkError = () => new AxiosError('Network Error', 'ERR_NETWORK');

export const PID = 'a'.repeat(24);
export const makeProject = (overrides: Partial<Project> = {}): Project => ({
  id: PID,
  name: 'Apollo',
  description: 'Moon things',
  status: 'active',
  archivedAt: null,
  createdBy: 'a',
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-02T00:00:00.000Z',
  role: 'owner',
  ...overrides,
});
export const makeMember = (overrides: Partial<ProjectMemberRow> = {}): ProjectMemberRow => ({
  userId: 'a', name: 'User a', role: 'owner', joinedAt: '2026-11-01T00:00:00.000Z', ...overrides,
});

export const setOnline = (online: boolean) => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
