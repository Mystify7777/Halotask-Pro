import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signOut } from '../auth/signOut';
import { apiClient } from '../services/api';
import { useAuthStore } from '../store/authStore';
import { SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS, releasePushOnSignOut } from './usePushSubscription';

// P8a: releasing this browser's push subscription as the person signs out. It must use the token the person signed out with
// (never whatever credential is in use later), unsubscribe at the browser whatever the server says, never throw and never run
// past its bound.

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc';

type Fake = { endpoint: string; unsubscribe: ReturnType<typeof vi.fn> };
let subscription: Fake | null;
let ready: Promise<unknown>;
let post: ReturnType<typeof vi.spyOn>;
let apiPost: ReturnType<typeof vi.spyOn>;
let warn: ReturnType<typeof vi.spyOn>;

const installBrowser = () => {
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: undefined, get registration() { return undefined; } },
  });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    get: () => ({
      get ready() {
        return ready;
      },
    }),
  });
  (window as unknown as { PushManager: unknown }).PushManager = class {};
};

beforeEach(() => {
  useAuthStore.getState().clearAuth();
  subscription = { endpoint: ENDPOINT, unsubscribe: vi.fn().mockResolvedValue(true) };
  ready = Promise.resolve({ pushManager: { getSubscription: async () => subscription } });
  installBrowser();
  post = vi.spyOn(axios, 'post').mockResolvedValue({ data: { ok: true } });
  apiPost = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: {} });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.getState().clearAuth();
  vi.restoreAllMocks();
  delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  delete (window as unknown as { PushManager?: unknown }).PushManager;
});

describe('releasePushOnSignOut', () => {
  it('is bounded to a few seconds so a sign-out never leaves work running for long', () => {
    expect(SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
  });

  it('posts the endpoint with the token it was given and unsubscribes at the browser', async () => {
    await releasePushOnSignOut('tok-A');
    expect(post).toHaveBeenCalledTimes(1);
    const [url, body, config] = post.mock.calls[0] as [string, unknown, Record<string, unknown>];
    expect(url).toBe('/api/push/unsubscribe');
    expect(body).toEqual({ endpoint: ENDPOINT });
    expect(config.headers).toEqual({ Authorization: 'Bearer tok-A' });
    expect(config.baseURL).toBe(apiClient.defaults.baseURL);
    expect(config.timeout).toBe(SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
    expect(subscription!.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('does not go through the API client, whose interceptors would attach the credential in use by then', async () => {
    await releasePushOnSignOut('tok-A');
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('still unsubscribes at the browser when the server call fails (offline sign-out), and does not throw', async () => {
    post.mockRejectedValue(new Error('Network Error'));
    await expect(releasePushOnSignOut('tok-A')).resolves.toBeUndefined();
    expect(subscription!.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('still calls the server when the browser unsubscribe fails, and does not throw', async () => {
    subscription!.unsubscribe.mockRejectedValue(new Error('denied'));
    await expect(releasePushOnSignOut('tok-A')).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('does nothing when this browser has no subscription', async () => {
    subscription = null;
    await releasePushOnSignOut('tok-A');
    expect(post).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled(); // nothing to release is not a failure
  });

  it('does nothing when the browser has no service worker or no push support', async () => {
    delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
    await releasePushOnSignOut('tok-A');
    installBrowser();
    delete (window as unknown as { PushManager?: unknown }).PushManager;
    await releasePushOnSignOut('tok-A');
    expect(post).not.toHaveBeenCalled();
    // Unsupported is not a failure: nothing is attempted, so nothing is logged either.
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives up after its bound when no service worker ever becomes ready, without throwing', async () => {
    vi.useFakeTimers();
    ready = new Promise(() => undefined);
    let done = false;
    const run = releasePushOnSignOut('tok-A').then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await run;
    expect(done).toBe(true);
    expect(post).not.toHaveBeenCalled();
  });

  it('never logs the endpoint or the token', async () => {
    ready = Promise.reject(new Error('boom'));
    ready.catch(() => undefined);
    await releasePushOnSignOut('tok-SECRET');
    const logged = warn.mock.calls.flat().map(String).join(' ');
    expect(logged).not.toContain('tok-SECRET');
    expect(logged).not.toContain(ENDPOINT);
  });
});

// The cleanup must not outlive its moment: the wait is bounded, but a promise that settles late would resume the work.
describe('releasePushOnSignOut never acts late or on another account\'s session', () => {
  const userA = { id: 'a', email: 'a@x.test', name: 'A' };
  const userB = { id: 'b', email: 'b@x.test', name: 'B' };
  const deferred = <T,>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const registrationOf = (get: () => Promise<Fake | null>) => ({ pushManager: { getSubscription: get } });
  const noEffects = () => {
    expect(post).not.toHaveBeenCalled();
    expect(subscription!.unsubscribe).not.toHaveBeenCalled();
  };

  it('serviceWorker.ready resolving AFTER the bound: nothing is posted and nothing is unsubscribed', async () => {
    vi.useFakeTimers();
    const late = deferred<unknown>();
    ready = late.promise;
    const run = releasePushOnSignOut('tok-A');
    await vi.advanceTimersByTimeAsync(SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
    await run;
    const getSubscription = vi.fn(async () => subscription);
    late.resolve(registrationOf(getSubscription));
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    noEffects();
    expect(getSubscription).not.toHaveBeenCalled(); // not even looked at
  });

  it('getSubscription() resolving AFTER the bound: nothing is posted and nothing is unsubscribed', async () => {
    vi.useFakeTimers();
    const late = deferred<Fake | null>();
    ready = Promise.resolve(registrationOf(() => late.promise));
    const run = releasePushOnSignOut('tok-A');
    await vi.advanceTimersByTimeAsync(SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
    await run;
    late.resolve(subscription);
    await vi.advanceTimersByTimeAsync(0);
    await Promise.resolve();
    noEffects();
  });

  it('account A signs out, B signs in and subscribes before the late ready resolves: B\'s subscription is untouched', async () => {
    const late = deferred<unknown>();
    ready = late.promise;
    useAuthStore.getState().setAuth({ token: 'tok-A', user: userA });

    signOut(); // starts the release with tok-A, then ends the session
    expect(useAuthStore.getState().token).toBeNull();

    useAuthStore.getState().setAuth({ token: 'tok-B', user: userB }); // B signs in (and its dashboard would subscribe)
    const getSubscription = vi.fn(async () => subscription);
    late.resolve(registrationOf(getSubscription));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    noEffects();
    expect(getSubscription).not.toHaveBeenCalled();
    expect(useAuthStore.getState().token).toBe('tok-B');
  });

  it('a session that starts while getSubscription() is pending also stops it', async () => {
    const late = deferred<Fake | null>();
    ready = Promise.resolve(registrationOf(() => late.promise));
    const run = releasePushOnSignOut('tok-A');
    await Promise.resolve();
    useAuthStore.getState().setAuth({ token: 'tok-B', user: userB });
    late.resolve(subscription);
    await run;
    noEffects();
  });

  it('with nobody signed in and inside the bound it still releases (the ordinary sign-out)', async () => {
    const late = deferred<unknown>();
    ready = late.promise;
    const run = releasePushOnSignOut('tok-A');
    late.resolve(registrationOf(async () => subscription));
    await run;
    expect(post).toHaveBeenCalledTimes(1);
    expect(subscription!.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
