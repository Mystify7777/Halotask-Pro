import { beforeEach, describe, expect, it, vi } from 'vitest';

// P8a: sign-out releases this browser's push subscription, best effort, with the token the person signed out with. It stays
// synchronous and can neither fail nor wait on the release.

const release = vi.hoisted(() => vi.fn());
vi.mock('../hooks/usePushSubscription', () => ({ releasePushOnSignOut: release }));

import { clearPendingInvitation } from '../invitations/pendingInvitation';
import { useAuthStore } from '../store/authStore';
import { signOut } from './signOut';

vi.mock('../invitations/pendingInvitation', () => ({ clearPendingInvitation: vi.fn() }));

const user = { id: 'u1', email: 'a@x.test', name: 'A' };

beforeEach(() => {
  release.mockReset();
  release.mockResolvedValue(undefined);
  vi.mocked(clearPendingInvitation).mockClear();
  useAuthStore.getState().clearAuth();
});

describe('signOut', () => {
  it('ends the session synchronously, then starts the release with the token the person signed out with', () => {
    useAuthStore.getState().setAuth({ token: 'tok-A', user });
    let tokenWhenReleased: string | null = 'unset';
    release.mockImplementation(() => {
      tokenWhenReleased = useAuthStore.getState().token;
      return Promise.resolve();
    });

    signOut();

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith('tok-A');
    // The release records the session generation when it starts, so it must start AFTER the session ended.
    expect(tokenWhenReleased).toBeNull();
    expect(useAuthStore.getState().token).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
    expect(clearPendingInvitation).toHaveBeenCalledTimes(1);
  });

  it('does not wait for the release: a release that never settles does not delay the sign-out', () => {
    useAuthStore.getState().setAuth({ token: 'tok-A', user });
    release.mockReturnValue(new Promise(() => undefined));
    signOut();
    expect(useAuthStore.getState().token).toBeNull();
  });

  it('signs out even when the release rejects or throws', () => {
    useAuthStore.getState().setAuth({ token: 'tok-A', user });
    release.mockRejectedValue(new Error('boom'));
    expect(() => signOut()).not.toThrow();
    expect(useAuthStore.getState().token).toBeNull();

    useAuthStore.getState().setAuth({ token: 'tok-B', user });
    release.mockImplementation(() => {
      throw new Error('sync boom');
    });
    expect(() => signOut()).not.toThrow();
    expect(useAuthStore.getState().token).toBeNull();
    expect(clearPendingInvitation).toHaveBeenCalledTimes(2);
  });

  it('releases nothing when nobody is signed in', () => {
    signOut();
    expect(release).not.toHaveBeenCalled();
    expect(clearPendingInvitation).toHaveBeenCalledTimes(1);
  });
});

describe('who releases the push subscription', () => {
  it('only the ordinary sign-out calls it, and it never reaches the API client interceptors', () => {
    const sources = import.meta.glob('/src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    const code = Object.entries(sources).filter(([path]) => !/\.test\.tsx?$/.test(path));
    const callers = code
      .filter(([path, text]) => !path.endsWith('/hooks/usePushSubscription.ts') && /\breleasePushOnSignOut\b/.test(text))
      .map(([path]) => path.replace('/src/', ''));
    expect(callers).toEqual(['auth/signOut.ts']);

    const hook = sources['/src/hooks/usePushSubscription.ts'];
    const body = hook.slice(hook.indexOf('export async function releasePushOnSignOut'), hook.indexOf('export async function relayToServer'));
    expect(body).toContain('axios.post(');
    expect(body).not.toContain('apiClient.post');
  });
});
