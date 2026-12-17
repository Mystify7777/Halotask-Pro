import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// P8a: the sign-out cleanup against a browser that behaves like a real one: it hands the SAME subscription to whoever asks, and an
// unsubscribe that has started cannot be cancelled. Every scenario here would remove the next account's subscription if the
// cleanup acted on a stale session or if the next account's subscribe raced a pending unsubscribe.

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

type Sub = { id: number; endpoint: string; toJSON: () => { endpoint: string }; unsubscribe: ReturnType<typeof vi.fn> };

class FakeBrowser {
  current: Sub | null = null;
  created = 0;
  log: string[] = [];
  /** When set, the next unsubscribe() waits for it (the browser call is "pending"). */
  unsubscribeGate: Deferred<void> | null = null;
  ready: Promise<unknown> = Promise.resolve(undefined);
  registration = {
    pushManager: {
      getSubscription: vi.fn(async () => this.current),
      subscribe: vi.fn(async () => {
        if (!this.current) this.current = this.makeSub(); // a real browser returns the existing subscription if there is one
        this.log.push(`subscribe -> ${this.current.id}`);
        return this.current;
      }),
    },
  };

  makeSub(): Sub {
    this.created += 1;
    const id = this.created;
    const endpoint = `https://push.example/${id}`;
    const sub: Sub = {
      id,
      endpoint,
      toJSON: () => ({ endpoint }),
      unsubscribe: vi.fn(async () => {
        const gate = this.unsubscribeGate;
        this.unsubscribeGate = null;
        this.log.push(`unsubscribe-start ${id}`);
        if (gate) await gate.promise;
        if (this.current === sub) this.current = null;
        this.log.push(`unsubscribe-done ${id}`);
        return true;
      }),
    };
    return sub;
  }
}

const user = (id: string) => ({ id, email: `${id}@x.test`, name: id });
let browser: FakeBrowser;

async function load() {
  vi.resetModules();
  vi.stubEnv('VITE_VAPID_PUBLIC_KEY', 'AQAB');
  const hook = await import('./usePushSubscription');
  const { useAuthStore } = await import('../store/authStore');
  const { signOut } = await import('../auth/signOut');
  const { apiClient } = await import('../services/api');
  const apiPost = vi.spyOn(apiClient, 'post').mockResolvedValue({ data: { ok: true } });
  return { hook, store: useAuthStore, signOut, apiPost };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  browser = new FakeBrowser();
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    get: () => ({
      get ready() {
        return browser.ready;
      },
    }),
  });
  (window as unknown as { PushManager: unknown }).PushManager = class {};
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
  delete (window as unknown as { PushManager?: unknown }).PushManager;
});

describe('a later sign-in/sign-out cycle cannot be mistaken for "nobody is signed in"', () => {
  it('A signs out, B signs in and signs out, THEN A\'s delayed ready resolves: the old cleanup does nothing', async () => {
    const { store, signOut } = await load();
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    const bSubscription = browser.makeSub(); // what B's browser currently holds
    browser.current = bSubscription;
    const lateReady = deferred<unknown>();
    browser.ready = lateReady.promise;

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut(); // A's cleanup starts and waits for ready
    store.getState().setAuth({ token: 'tok-B', user: user('b') });
    store.getState().clearAuth(); // B signed in and out again: the token is null once more
    expect(store.getState().token).toBeNull();

    lateReady.resolve(browser.registration);
    await settle();
    await settle();

    expect(post).not.toHaveBeenCalled();
    expect(bSubscription.unsubscribe).not.toHaveBeenCalled();
    expect(browser.registration.pushManager.getSubscription).not.toHaveBeenCalled();
    expect(browser.current).toBe(bSubscription);
  });

  it('the same cycle with getSubscription() still pending when B signs in and out', async () => {
    const { store, signOut } = await load();
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    const bSubscription = browser.makeSub();
    const lateGet = deferred<Sub | null>();
    browser.ready = Promise.resolve(browser.registration);
    browser.registration.pushManager.getSubscription.mockImplementation(() => lateGet.promise);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut();
    await settle(); // ready resolved, getSubscription pending
    store.getState().setAuth({ token: 'tok-B', user: user('b') });
    store.getState().clearAuth();
    browser.current = bSubscription;
    lateGet.resolve(bSubscription);
    await settle();

    expect(post).not.toHaveBeenCalled();
    expect(bSubscription.unsubscribe).not.toHaveBeenCalled();
    expect(browser.current).toBe(bSubscription);
  });

  it('called while a session is active, it does nothing (it is only for a session that has already ended)', async () => {
    const { hook, store } = await load();
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    const current = browser.makeSub();
    browser.current = current;
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    await hook.releasePushOnSignOut('tok-A');

    expect(post).not.toHaveBeenCalled();
    expect(current.unsubscribe).not.toHaveBeenCalled();
    expect(browser.current).toBe(current);
  });

  it('with no other transition in between, the ordinary sign-out still releases', async () => {
    const { store, signOut } = await load();
    const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.current = browser.makeSub();
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut();
    await settle();
    await settle();

    expect(post).toHaveBeenCalledTimes(1);
    expect(browser.current).toBeNull();
  });
});

describe('an unsubscribe that has already started cannot be handed to the next account', () => {
  it('A\'s browser unsubscribe is pending while B signs in and subscribes: B waits, then gets a NEW subscription that survives', async () => {
    const { hook, store, signOut, apiPost } = await load();
    vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.current = browser.makeSub(); // subscription 1, A's browser
    browser.ready = Promise.resolve(browser.registration);
    const gate = deferred<void>();
    browser.unsubscribeGate = gate;

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut();
    await settle();
    expect(browser.log).toEqual(['unsubscribe-start 1']); // started, not settled

    store.getState().setAuth({ token: 'tok-B', user: user('b') });
    const subscribing = hook.subscribePush();
    await settle();
    expect(browser.registration.pushManager.subscribe).not.toHaveBeenCalled(); // B waits instead of being handed subscription 1

    gate.resolve();
    expect(await subscribing).toBe(true);

    expect(browser.log).toEqual(['unsubscribe-start 1', 'unsubscribe-done 1', 'subscribe -> 2']);
    expect(browser.current?.id).toBe(2);
    expect(apiPost).toHaveBeenCalledWith('/api/push/subscribe', { endpoint: 'https://push.example/2' });
    await settle();
    expect(browser.current?.id).toBe(2); // nothing removes it afterwards
  });

  it('the bound expires while the browser unsubscribe is still pending: B is not handed that subscription, and subscribes once it settles', async () => {
    const { hook, store, signOut, apiPost } = await load();
    vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.current = browser.makeSub();
    browser.ready = Promise.resolve(browser.registration);
    const gate = deferred<void>();
    browser.unsubscribeGate = gate;

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut();
    await settle();
    store.getState().setAuth({ token: 'tok-B', user: user('b') });

    const first = hook.subscribePush();
    await vi.advanceTimersByTimeAsync(hook.SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
    expect(await first).toBe(false); // gave up: the unsubscribe is still running
    expect(browser.registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
    expect(browser.current?.id).toBe(1); // untouched, and never reported to the server for B

    gate.resolve();
    await settle();
    expect(browser.current).toBeNull();

    expect(await hook.subscribePush()).toBe(true); // the next attempt (next dashboard visit) works
    expect(browser.current?.id).toBe(2);
    expect(apiPost).toHaveBeenCalledWith('/api/push/subscribe', { endpoint: 'https://push.example/2' });
  });

  it('with nothing pending, subscribePush does not wait', async () => {
    const { hook, store, apiPost } = await load();
    browser.ready = Promise.resolve(browser.registration);
    store.getState().setAuth({ token: 'tok-B', user: user('b') });
    expect(await hook.subscribePush()).toBe(true);
    expect(browser.log).toEqual(['subscribe -> 1']);
    expect(apiPost).toHaveBeenCalledTimes(1);
  });

  it('once the old unsubscribe has settled, a later subscribePush is not held back', async () => {
    const { hook, store, signOut } = await load();
    vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.current = browser.makeSub();
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut();
    await settle();
    await settle();
    expect(browser.log).toEqual(['unsubscribe-start 1', 'unsubscribe-done 1']);

    store.getState().setAuth({ token: 'tok-B', user: user('b') });
    const started = Date.now();
    expect(await hook.subscribePush()).toBe(true);
    expect(Date.now() - started).toBeLessThan(hook.SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
    expect(browser.current?.id).toBe(2);
  });
});
