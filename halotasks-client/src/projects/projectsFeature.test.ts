import 'fake-indexeddb/auto';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Capability detection through GET /api/projects (projectsFeature.ts): only the HTTP service is replaced.
const svc = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), members: vi.fn() }));
vi.mock('./projectService', () => ({ projectService: svc }));

import { clearProjectCache, projectKeys, readProjectCache, writeProjectCache } from './projectCache';
import { detectProjects, useFeatureStore, useProjectsFeature } from './projectsFeature';
import { httpError, routeMissingError, makeProject, networkError, resetAuth, settle, signIn, signOut } from './testSupport';
import { useAuthStore } from '../store/authStore';

const status = () => {
  const { generation, status: value } = useFeatureStore.getState();
  return generation === useAuthStore.getState().sessionGeneration ? value : 'unknown';
};

beforeEach(async () => {
  svc.list.mockReset();
  resetAuth();
  useFeatureStore.setState({ generation: null, status: 'unknown' });
  signIn('a');
  await clearProjectCache();
  await settle();
});

describe('detecting whether projects exist', () => {
  it('200: enabled, and the list is saved', async () => {
    svc.list.mockResolvedValue([makeProject()]);
    await detectProjects();
    expect(status()).toBe('enabled');
    expect((await readProjectCache('a', projectKeys.list('a')))?.data).toHaveLength(1);
  });

  it('404: disabled, and nothing of projects is kept', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject()]);
    svc.list.mockRejectedValue(routeMissingError('/api/projects?includeArchived=true'));
    await detectProjects();
    expect(status()).toBe('disabled');
    expect(await readProjectCache('a', projectKeys.list('a'))).toBeNull();
  });

  it.each([
    ['a 404 with another message', httpError(404, 'Not found')],
    ['a 404 route-missing for another URL', routeMissingError('/api/projects')],
    ['a 404 with an extra key', Object.assign(httpError(404), { response: { status: 404, data: { message: 'Route /api/projects?includeArchived=true not found', x: 1 } } })],
  ])('%s is unknown: the feature is not disabled and the saved projects stay', async (_label, error) => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject()]);
    svc.list.mockRejectedValue(error);
    await detectProjects();
    expect(status()).toBe('enabled'); // a saved list exists, so what was saved stays readable
    expect(await readProjectCache('a', projectKeys.list('a'))).not.toBeNull();
  });

  it.each([['a network failure', networkError()], ['a 503', httpError(503)], ['a 429', httpError(429)], ['a 500', httpError(500)]])(
    '%s with nothing saved: unknown, never "disabled"',
    async (_name, error) => {
      svc.list.mockRejectedValue(error);
      await detectProjects();
      expect(status()).toBe('unknown');
    },
  );

  it('a failure with a saved list: enabled, so what was saved stays reachable offline', async () => {
    await writeProjectCache('a', projectKeys.list('a'), [makeProject()]);
    svc.list.mockRejectedValue(networkError());
    await detectProjects();
    expect(status()).toBe('enabled');
  });

  it('asks once while an answer is pending', async () => {
    svc.list.mockResolvedValue([]);
    await Promise.all([detectProjects(), detectProjects(), detectProjects()]);
    expect(svc.list).toHaveBeenCalledTimes(1);
  });

  it('does nothing signed out', async () => {
    await signOut();
    await detectProjects();
    expect(svc.list).not.toHaveBeenCalled();
  });
});

describe('the answer belongs to the session that asked', () => {
  it('an answer for A that arrives after B signed in changes nothing', async () => {
    let release!: (value: unknown) => void;
    svc.list.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const pending = detectProjects();
    await signOut();
    await signIn('b');
    release([makeProject()]);
    await pending;
    await settle();
    expect(status()).toBe('unknown');
    expect(await readProjectCache('b', projectKeys.list('b'))).toBeNull();
  });

  it('a new session starts at unknown, even for the same account', async () => {
    svc.list.mockResolvedValue([]);
    await detectProjects();
    expect(status()).toBe('enabled');
    await signOut();
    await signIn('a');
    expect(status()).toBe('unknown');
  });

  it('a 404 for A that arrives after B signed in does not disable B\'s projects', async () => {
    let fail!: (error: unknown) => void;
    svc.list.mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)));
    const pending = detectProjects();
    await signOut();
    await signIn('b');
    await writeProjectCache('b', projectKeys.list('b'), [makeProject()]);
    fail(routeMissingError('/api/projects?includeArchived=true'));
    await pending;
    await settle();
    expect(status()).toBe('unknown');
    expect(await readProjectCache('b', projectKeys.list('b'))).not.toBeNull();
  });
});

describe('the hook the navigation uses', () => {
  it('starts unknown, asks once, then reports enabled; a 404 reports disabled', async () => {
    svc.list.mockResolvedValue([makeProject()]);
    const on = renderHook(() => useProjectsFeature());
    expect(on.result.current).toBe('unknown');
    await settle();
    expect(on.result.current).toBe('enabled');
    expect(svc.list).toHaveBeenCalledTimes(1);
    on.unmount();

    await signOut();
    await signIn('b');
    svc.list.mockRejectedValue(routeMissingError('/api/projects?includeArchived=true'));
    const off = renderHook(() => useProjectsFeature());
    await settle();
    expect(off.result.current).toBe('disabled');
  });

  it('a failure with nothing saved stays unknown, so the entry is not shown', async () => {
    svc.list.mockRejectedValue(networkError());
    const view = renderHook(() => useProjectsFeature());
    await settle();
    expect(view.result.current).toBe('unknown');
  });

  it('signed out it never asks', async () => {
    await signOut();
    renderHook(() => useProjectsFeature());
    await settle();
    expect(svc.list).not.toHaveBeenCalled();
  });
});
