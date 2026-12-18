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
 * Every `/api/push/subscribe` request that `subscribePush` has SENT and that has not settled yet (several calls can overlap: a
 * remount, a second hook instance). A request already on the wire cannot be recalled, and the server applies requests in the
 * order it receives them, so a sign-out's unsubscribe sent while any of them is pending could arrive FIRST and be undone by it,
 * leaving the signed-out account the owner of the endpoint. The sign-out release therefore waits for ALL of them (inside its own
 * bound) before it looks at the subscription or sends anything. Each entry removes itself when it settles, whatever the outcome.
 */
const pendingSubscribePosts = new Set<Promise<void>>();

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

    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource,
    });
    if (sessionEnded()) return false;

    // The request is created in the same tick as the check above. From here it is tracked until it settles (see above).
    const posting = apiClient.post('/api/push/subscribe', subscription.toJSON());
    const settled: Promise<void> = posting.then(
      () => undefined,
      () => undefined,
    );
    pendingSubscribePosts.add(settled);
    void settled.then(() => pendingSubscribePosts.delete(settled));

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
 * Best-effort release of this browser's push endpoint on the SERVER as the person signs out (P8a), so the next account on this
 * browser is not sent the previous account's notifications. It never throws and is not awaited by sign-out.
 *
 * Cross-tab policy: the browser's push subscription belongs to the whole browser profile and is shared by every tab, while the
 * auth session, this module's state and the session generation are per tab (there is no cross-tab auth sync). So sign-out NEVER
 * removes the browser-level subscription: a tab that signs account A out must not break the subscription that another tab,
 * signed in as B, is using, and no per-tab check could prevent that. Only the server record is released, and that call is
 * ownership-checked on the server (`releaseIfOwner`): it removes the endpoint only if the token's account owns it, so it is safe
 * when it runs late, twice, or while another tab's account has since taken the endpoint over (it is then a no-op). The costs are
 * accepted and documented: an offline sign-out leaves the endpoint owned by the previous account until the next account's
 * `subscribePush` takes it over; and a second tab of the SAME account loses its relay until it subscribes again (next mount).
 *
 * The request does NOT go through `apiClient` (whose interceptors would attach whatever credential is in use by then, possibly
 * the NEXT account's): it carries the token the person signed out with, explicitly.
 *
 * It must never outlive its moment. (1) Late start: the bound stops the WAIT, not the work, so every step is guarded
 * immediately before it, with no await in between: nothing happens once the bound has passed, and nothing happens unless the
 * auth session generation is still the one that existed when this was called (it changes on EVERY auth transition, so "B signed
 * in and out meanwhile" is detected, which "nobody is signed in" would not). It must be called AFTER the session has ended
 * (signOut does). (2) A `subscribePush` of the account that is signing out stops at every await boundary once the generation
 * changed (it never sends a registration for a dead session), and every subscribe request it had already sent is waited for
 * here before anything is looked at or sent, so the server sees subscribe, then unsubscribe, never the reverse.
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

    // Subscribe requests already sent for the session that is ending must reach the server BEFORE the unsubscribe does. New ones
    // cannot start (the session generation changed), but the set is re-read until it is empty in case one was added meanwhile.
    while (pendingSubscribePosts.size > 0) {
      await Promise.all([...pendingSubscribePosts]);
      if (!mayAct()) return;
    }

    const subscription = await registration.pushManager.getSubscription();
    if (!subscription || !mayAct()) {
      return;
    }

    // Server release only (see the cross-tab policy above); the browser subscription is deliberately left alone.
    await axios.post(
      '/api/push/unsubscribe',
      { endpoint: subscription.endpoint },
      {
        baseURL: apiClient.defaults.baseURL,
        timeout: SIGN_OUT_PUSH_RELEASE_TIMEOUT_MS,
        headers: { Authorization: `Bearer ${token}` },
      },
    );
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