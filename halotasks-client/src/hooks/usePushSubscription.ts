import axios from 'axios';
import { apiClient } from '../services/api';
import { useAuthStore } from '../store/authStore';

const VAPID_PUBLIC_KEY = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized);

  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

export async function registerSW(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) {
    return null;
  }

  try {
    const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return registration;
  } catch (error) {
    console.warn('[SW] Registration failed:', error);
    return null;
  }
}

/**
 * The browser-level unsubscribe a sign-out has STARTED and that has not settled yet. It cannot be cancelled, and the browser hands
 * the same subscription to whoever asks, so a `subscribe()` made while it is pending would return the very subscription that is
 * about to be removed. `subscribePush` therefore waits for it (see `releaseSettled`).
 */
let pendingUnsubscribe: Promise<void> | null = null;

/**
 * The `/api/push/subscribe` request that `subscribePush` has SENT and that has not settled yet. A request already on the wire
 * cannot be recalled, and the server applies requests in the order it receives them, so a sign-out's unsubscribe sent while it is
 * pending could arrive FIRST and be undone by it, leaving the signed-out account the owner of the endpoint. The sign-out release
 * therefore waits for it (inside its own bound) before it looks at the subscription or sends anything.
 */
let pendingSubscribePost: Promise<void> | null = null;

/** True when no sign-out unsubscribe is pending, or it settled within the bound; false = it is still running (do not subscribe now). */
async function releaseSettled(): Promise<boolean> {
  const pending = pendingUnsubscribe;
  if (!pending) return true;

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending.then(() => true),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function subscribePush(): Promise<boolean> {
  if (!VAPID_PUBLIC_KEY) {
    console.warn('[Push] VITE_VAPID_PUBLIC_KEY is not set.');
    return false;
  }

  if (!('PushManager' in window)) {
    console.warn('[Push] PushManager is not supported in this browser.');
    return false;
  }

  // The session this registration belongs to. Every auth transition changes it, so after each wait below "still the same session"
  // is a comparison, not a guess. A registration that outlived its session must not complete: nothing is sent to the server for
  // an account that has signed out (or been replaced), and the next account's own subscribePush registers the browser.
  const generation = useAuthStore.getState().sessionGeneration;
  const sessionEnded = () => useAuthStore.getState().sessionGeneration !== generation;

  try {
    const registration = await navigator.serviceWorker.ready;
    if (sessionEnded()) return false;

    // Fail closed: if the previous account's unsubscribe is still running, subscribing now would hand back the subscription that
    // is about to be removed. The next dashboard visit tries again.
    if (!(await releaseSettled())) {
      console.warn('[Push] A sign-out cleanup is still running; not subscribing now.');
      return false;
    }
    if (sessionEnded()) return false;

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource,
    });
    if (sessionEnded()) return false;

    // The request is created in the same tick as the check above. From here it is tracked until it settles (see above).
    const posting = apiClient.post('/api/push/subscribe', subscription.toJSON());
    const settled = posting.then(
      () => undefined,
      () => undefined,
    );
    pendingSubscribePost = settled;
    void settled.then(() => {
      if (pendingSubscribePost === settled) pendingSubscribePost = null;
    });

    await posting;
    return true;
  } catch (error) {
    console.warn('[Push] Subscription failed:', error);
    return false;
  }
}

export async function unsubscribePush(): Promise<void> {
  if (!('serviceWorker' in navigator)) {
    return;
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();

    if (!subscription) {
      return;
    }

    await Promise.all([
      subscription.unsubscribe(),
      apiClient.post('/api/push/unsubscribe', { endpoint: subscription.endpoint }),
    ]);
  } catch (error) {
    console.warn('[Push] Unsubscribe failed:', error);
  }
}

/** The longest a sign-out lets the push release run; it never holds the sign-out itself. */
export const SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS = 4_000;

/**
 * Best-effort release of this browser's push subscription as the person signs out (P8a), so the next account on this browser
 * is not sent the previous account's notifications. It never throws and is not awaited by sign-out.
 *
 * The session is already ending when the request is made, so it does NOT go through `apiClient` (whose interceptors would
 * attach whatever credential is in use by then, possibly the NEXT account's): it carries the token the person signed out
 * with, explicitly. The browser-level unsubscribe runs regardless of what the server says, so even an offline sign-out leaves a
 * dead endpoint rather than a live one.
 *
 * It must never outlive its moment, in two ways.
 *
 * (1) Late start. The bound below stops the WAIT, not the work: a `serviceWorker.ready` or `getSubscription()` that settles late
 * would otherwise resume after another account has signed in, subscribed and even signed out again (the browser hands the same
 * subscription to whoever asks). So every side effect is guarded immediately before it, with no await in between: nothing
 * happens once the bound has passed, and nothing happens unless the auth session generation is still the one that existed when
 * this was called. The generation changes on EVERY auth transition (sign-in, sign-out), so "B signed in and out meanwhile" is
 * detected, which "nobody is signed in" would not. It must therefore be called AFTER the session has ended (signOut does).
 *
 * (2) Already started. Once `subscription.unsubscribe()` has been called it cannot be cancelled. It is tracked in
 * `pendingUnsubscribe`, and `subscribePush` waits for it to settle (failing closed if it does not), so the next account's
 * subscribe can never be handed a subscription that the old cleanup is still removing.
 *
 * (3) The mirror image: a `subscribePush` of the account that is signing out. It stops at every await boundary once the session
 * generation changed (it never sends a registration for a dead session), and a subscribe request it had already sent is waited
 * for here before anything is looked at or sent, so the server sees subscribe, then unsubscribe, never the reverse.
 */
export async function releasePushOnSignOut(token: string): Promise<void> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let abandoned = false;
  const generation = useAuthStore.getState().sessionGeneration;
  const mayAct = () => {
    const { token, sessionGeneration } = useAuthStore.getState();
    return !abandoned && token === null && sessionGeneration === generation;
  };

  const release = async () => {
    const registration = await navigator.serviceWorker.ready;
    if (!mayAct()) return;

    // A subscribe request already sent for the session that is ending must reach the server BEFORE the unsubscribe does.
    if (pendingSubscribePost) {
      await pendingSubscribePost;
      if (!mayAct()) return;
    }

    const subscription = await registration.pushManager.getSubscription();
    if (!subscription || !mayAct()) {
      return;
    }

    // Both calls start right here, in the same tick as the check above. The browser-level one is tracked until it settles.
    const started = Promise.allSettled([
      axios.post(
        '/api/push/unsubscribe',
        { endpoint: subscription.endpoint },
        {
          baseURL: apiClient.defaults.baseURL,
          timeout: SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS,
          headers: { Authorization: `Bearer ${token}` },
        },
      ),
      subscription.unsubscribe(),
    ]);
    const tracked = started.then(() => undefined);
    pendingUnsubscribe = tracked;
    void tracked.then(() => {
      if (pendingUnsubscribe === tracked) pendingUnsubscribe = null;
    });
    await started;
  };

  try {
    // `serviceWorker.ready` never settles when no worker is registered, so the wait is bounded.
    await Promise.race([
      release(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          abandoned = true;
          resolve();
        }, SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS);
      }),
    ]);
  } catch (error) {
    console.warn('[Push] Release on sign-out failed:', error);
  } finally {
    clearTimeout(timer);
  }
}

export async function relayToServer(payload: { title: string; body: string; tag: string }): Promise<void> {
  try {
    await apiClient.post('/api/push/relay', payload);
  } catch (error) {
    console.debug('[Push] Relay failed:', error);
  }
}