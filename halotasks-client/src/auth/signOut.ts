import { clearPendingInvitation } from '../invitations/pendingInvitation';
import { releasePushOnSignOut } from '../hooks/usePushSubscription';
import { useAuthStore } from '../store/authStore';

/**
 * An ordinary sign-out, chosen by the person: ends the session AND forgets a pending invitation, so the next account on this
 * browser tab is not offered the previous person's invitation (P4b). A session that ends by itself (expiry, a rejected token)
 * calls `clearAuth` directly and keeps the invitation. Everything that offers a "Sign out" button goes through here
 * (src/test/signOutPaths.test.ts holds the list of the only places allowed to end a session).
 * A session that ends by itself has no valid token left to release anything with, so only this path releases the push subscription.
 */
export function signOut(): void {
  // P8a: this browser's push subscription is released best effort with the token the person is signing out with. The token is
  // read first, the session is ended synchronously, and only then is the release started: it records the session generation as it
  // is right now and does nothing once any later sign-in or sign-out has changed it. Never awaited, never able to fail or delay
  // the sign-out.
  const { token } = useAuthStore.getState();

  clearPendingInvitation();
  useAuthStore.getState().clearAuth();

  try {
    if (token) void Promise.resolve(releasePushOnSignOut(token)).catch(() => undefined);
  } catch {
    // Best effort: whatever goes wrong here must not stop the sign-out.
  }
}
