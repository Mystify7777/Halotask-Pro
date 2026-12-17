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

export async function subscribePush(): Promise<boolean> {
  if (!VAPID_PUBLIC_KEY) {
    console.warn('[Push] VITE_VAPID_PUBLIC_KEY is not set.');
    return false;
  }

  if (!('PushManager' in window)) {
    console.warn('[Push] PushManager is not supported in this browser.');
    return false;
  }

  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as unknown as BufferSource,
    });

    await apiClient.post('/api/push/subscribe', subscription.toJSON());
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
 * It must never outlive its moment. The bound below stops the WAIT, not the work: a `serviceWorker.ready` or `getSubscription()`
 * that settles late would otherwise resume and unsubscribe the browser after the next account has signed in and subscribed (the
 * browser hands the same subscription to whoever asks). So every side effect is guarded, immediately before it and with no
 * await in between: nothing happens once the bound has passed, and nothing happens while any session is active (sign-out ends
 * the session synchronously right after starting this, so a signed-in store here means someone else has signed in since).
 */
export async function releasePushOnSignOut(token: string): Promise<void> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let abandoned = false;
  const mayAct = () => !abandoned && useAuthStore.getState().token === null;

  const release = async () => {
    const registration = await navigator.serviceWorker.ready;
    if (!mayAct()) return;

    const subscription = await registration.pushManager.getSubscription();
    if (!subscription || !mayAct()) {
      return;
    }

    await Promise.allSettled([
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