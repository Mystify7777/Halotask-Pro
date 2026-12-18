import axios from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// P8a: the sign-out cleanup against a browser that behaves like a real one: it hands the SAME subscription to whoever asks, in
// every tab. Every scenario here would damage the next account's (or another tab's) registration if the cleanup acted on a
// stale session, raced a registration still on the wire, or removed the browser-level subscription. Sign-out releases the
// endpoint on the SERVER only; the browser subscription is never removed by it.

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
        this.log.push(`unsubscribe-start ${id}`);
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
    expect(browser.current?.id).toBe(1); // released on the server; the browser subscription is not ours to remove
  });
});

describe('sign-out never removes the browser-level subscription (it is shared by every tab)', () => {
  it('A signs out, then B subscribes at once: B gets the shared subscription, registers it, and nothing removes it afterwards', async () => {
    const { hook, store, signOut, apiPost } = await load();
    const unsubscribePost = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.current = browser.makeSub();
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut();
    store.getState().setAuth({ token: 'tok-B', user: user('b') });
    expect(await hook.subscribePush()).toBe(true); // never held back by A's cleanup
    await settle();
    await settle();

    expect(browser.current?.id).toBe(1);
    expect(browser.current?.unsubscribe).not.toHaveBeenCalled();
    expect(apiPost).toHaveBeenCalledWith('/api/push/subscribe', { endpoint: 'https://push.example/1' });
    expect(unsubscribePost).not.toHaveBeenCalled(); // A's late release saw a newer session and did nothing
  });

  it('TWO TABS, one shared subscription: tab 1 signs out A while tab 2 is signed in as B: tab 2\'s subscription and session are intact', async () => {
    browser.current = browser.makeSub();
    browser.ready = Promise.resolve(browser.registration);
    const unsubscribePost = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });

    const tab1 = await load();
    const tab2 = await load(); // a second module graph = a second tab: its own store, its own state
    tab1.store.getState().setAuth({ token: 'tok-A', user: user('a') });
    tab2.store.getState().setAuth({ token: 'tok-B', user: user('b') });
    expect(await tab2.hook.subscribePush()).toBe(true);

    tab1.signOut();
    await settle();
    await settle();

    // Only A's server release was sent, with A's token; B's tab keeps its session and the one browser subscription.
    expect(unsubscribePost).toHaveBeenCalledTimes(1);
    expect(unsubscribePost.mock.calls[0][2]).toMatchObject({ headers: { Authorization: 'Bearer tok-A' } });
    expect(browser.current?.id).toBe(1);
    expect(browser.current?.unsubscribe).not.toHaveBeenCalled();
    expect(browser.log).toEqual(['subscribe -> 1']);
    expect(tab2.store.getState().token).toBe('tok-B');
    expect(tab2.apiPost).toHaveBeenCalledTimes(1);
  });

  it('TWO TABS: the other tab signing out after the first one changes nothing about the shared subscription either', async () => {
    browser.current = browser.makeSub();
    browser.ready = Promise.resolve(browser.registration);
    const unsubscribePost = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    const tab1 = await load();
    const tab2 = await load();
    tab1.store.getState().setAuth({ token: 'tok-A', user: user('a') });
    tab2.store.getState().setAuth({ token: 'tok-A', user: user('a') }); // the same account open in both tabs

    tab1.signOut();
    tab2.signOut();
    await settle();
    await settle();

    expect(unsubscribePost).toHaveBeenCalledTimes(2); // idempotent on the server
    expect(browser.current?.id).toBe(1);
    expect(browser.current?.unsubscribe).not.toHaveBeenCalled();
  });

  it('the bound expires while getSubscription() is pending: nothing is sent later', async () => {
    const { hook, store, signOut } = await load();
    const unsubscribePost = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.ready = Promise.resolve(browser.registration);
    const late = deferred<Sub | null>();
    browser.registration.pushManager.getSubscription.mockImplementation(() => late.promise);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    signOut();
    await vi.advanceTimersByTimeAsync(hook.SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
    late.resolve(browser.makeSub());
    await settle();

    expect(unsubscribePost).not.toHaveBeenCalled();
  });
});

// The mirror image: a subscribePush of the account that signs out while it is still registering.
describe('a registration that is in flight when its account signs out', () => {
  it('signing out while waiting for the service worker: nothing is subscribed or sent', async () => {
    const { hook, store, signOut, apiPost } = await load();
    const lateReady = deferred<unknown>();
    browser.ready = lateReady.promise;

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    const registering = hook.subscribePush();
    await settle();
    signOut();
    lateReady.resolve(browser.registration);

    expect(await registering).toBe(false);
    expect(browser.registration.pushManager.subscribe).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('signing out while the browser creates the subscription: no registration is sent for the dead session', async () => {
    const { hook, store, signOut, apiPost } = await load();
    vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.ready = Promise.resolve(browser.registration);
    const gate = deferred<void>();
    browser.registration.pushManager.subscribe.mockImplementation(async () => {
      await gate.promise;
      browser.current = browser.makeSub();
      return browser.current;
    });

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    const registering = hook.subscribePush();
    await settle(); // subscribe() is pending
    signOut();
    gate.resolve();

    expect(await registering).toBe(false);
    expect(apiPost).not.toHaveBeenCalled(); // the server never hears of A's endpoint
  });

  it('B signing in (not just A signing out) while A\'s registration is pending also stops it', async () => {
    const { hook, store, signOut, apiPost } = await load();
    vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    const lateReady = deferred<unknown>();
    browser.ready = lateReady.promise;

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    const registering = hook.subscribePush();
    signOut();
    store.getState().setAuth({ token: 'tok-B', user: user('b') });
    lateReady.resolve(browser.registration);

    expect(await registering).toBe(false);
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('a subscribe request already sent is applied BEFORE the sign-out\'s unsubscribe: the server sees subscribe, then unsubscribe', async () => {
    const { hook, store, signOut, apiPost } = await load();
    const order: string[] = [];
    const subscribeAnswer = deferred<void>();
    apiPost.mockImplementation((async () => {
      order.push('subscribe-sent');
      await subscribeAnswer.promise;
      order.push('subscribe-answered');
      return { data: { ok: true } };
    }) as never);
    vi.spyOn(axios, 'post').mockImplementation((async () => {
      order.push('unsubscribe-sent');
      return { data: {} };
    }) as never);
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    const registering = hook.subscribePush();
    await settle();
    expect(order).toEqual(['subscribe-sent']); // on the wire, not answered

    signOut();
    await settle();
    await settle();
    expect(order).toEqual(['subscribe-sent']); // the release is holding back

    subscribeAnswer.resolve();
    await registering;
    await settle();
    await settle();

    expect(order).toEqual(['subscribe-sent', 'subscribe-answered', 'unsubscribe-sent']);
    expect(browser.current?.id).toBe(1); // the browser subscription stays; the server record A held was released
  });

  it('the release waits for a subscribe request only inside its bound: after it, nothing is sent even when the request finally settles', async () => {
    const { hook, store, signOut, apiPost } = await load();
    const unsubscribePost = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    const subscribeAnswer = deferred<void>();
    apiPost.mockImplementation((async () => {
      await subscribeAnswer.promise;
      return { data: { ok: true } };
    }) as never);
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    const registering = hook.subscribePush();
    await settle();
    signOut();
    await vi.advanceTimersByTimeAsync(hook.SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);

    subscribeAnswer.resolve();
    await registering;
    await settle();
    await settle();

    expect(unsubscribePost).not.toHaveBeenCalled();
    expect(browser.registration.pushManager.getSubscription).not.toHaveBeenCalled();
    expect(browser.current?.id).toBe(1); // left for the next account's subscribePush, which takes the endpoint over server-side
  });

  it('TWO overlapping registrations: the release waits for BOTH, even when the second one is answered first', async () => {
    const { hook, store, signOut, apiPost } = await load();
    const order: string[] = [];
    const answers = [deferred<void>(), deferred<void>()];
    let n = 0;
    apiPost.mockImplementation((async () => {
      const i = n++;
      order.push(`subscribe-${i + 1}-sent`);
      await answers[i].promise;
      order.push(`subscribe-${i + 1}-answered`);
      return { data: { ok: true } };
    }) as never);
    vi.spyOn(axios, 'post').mockImplementation((async () => {
      order.push('unsubscribe-sent');
      return { data: {} };
    }) as never);
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    const first = hook.subscribePush();
    const second = hook.subscribePush();
    await settle();
    expect(order).toEqual(['subscribe-1-sent', 'subscribe-2-sent']);

    signOut();
    answers[1].resolve(); // the SECOND request is answered first
    await settle();
    await settle();
    expect(order).not.toContain('unsubscribe-sent'); // the first is still on the wire: still holding back

    answers[0].resolve();
    await Promise.all([first, second]);
    await settle();
    await settle();

    expect(order).toEqual([
      'subscribe-1-sent',
      'subscribe-2-sent',
      'subscribe-2-answered',
      'subscribe-1-answered',
      'unsubscribe-sent',
    ]);
  });

  it('TWO overlapping registrations answered in sending order: the release still waits for the SECOND', async () => {
    const { hook, store, signOut, apiPost } = await load();
    const order: string[] = [];
    const answers = [deferred<void>(), deferred<void>()];
    let n = 0;
    apiPost.mockImplementation((async () => {
      const i = n++;
      await answers[i].promise;
      order.push(`subscribe-${i + 1}-answered`);
      return { data: { ok: true } };
    }) as never);
    vi.spyOn(axios, 'post').mockImplementation((async () => {
      order.push('unsubscribe-sent');
      return { data: {} };
    }) as never);
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    const first = hook.subscribePush();
    const second = hook.subscribePush();
    await settle();
    signOut();
    answers[0].resolve(); // the first is answered; the second is still on the wire
    await settle();
    await settle();
    expect(order).toEqual(['subscribe-1-answered']);

    answers[1].resolve();
    await Promise.all([first, second]);
    await settle();
    await settle();
    expect(order).toEqual(['subscribe-1-answered', 'subscribe-2-answered', 'unsubscribe-sent']);
  });

  it('a registration that FAILS is still removed from the tracked set: the release is not held back by it', async () => {
    const { hook, store, signOut, apiPost } = await load();
    const unsubscribePost = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    apiPost.mockRejectedValue(new Error('500'));
    browser.ready = Promise.resolve(browser.registration);

    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    expect(await hook.subscribePush()).toBe(false);
    signOut();
    await settle();
    await settle();

    expect(unsubscribePost).toHaveBeenCalledTimes(1);
  });

  it('a request that settles long before sign-out is not waited for', async () => {
    const { hook, store, signOut } = await load();
    const unsubscribePost = vi.spyOn(axios, 'post').mockResolvedValue({ data: {} });
    browser.ready = Promise.resolve(browser.registration);
    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    expect(await hook.subscribePush()).toBe(true);
    await settle();

    signOut();
    await settle();
    await settle();
    expect(unsubscribePost).toHaveBeenCalledTimes(1);
  });

  it('a registration whose session does not change still completes', async () => {
    const { hook, store, apiPost } = await load();
    browser.ready = Promise.resolve(browser.registration);
    store.getState().setAuth({ token: 'tok-A', user: user('a') });
    expect(await hook.subscribePush()).toBe(true);
    expect(apiPost).toHaveBeenCalledWith('/api/push/subscribe', { endpoint: 'https://push.example/1' });
  });
});
