import { clearPendingInvitation } from '../invitations/pendingInvitation';
import { useAuthStore } from '../store/authStore';

/**
 * An ordinary sign-out, chosen by the person: ends the session AND forgets a pending invitation, so the next account on this
 * browser tab is not offered the previous person's invitation (P4b). A session that ends by itself (expiry, a rejected token)
 * calls `clearAuth` directly and keeps the invitation. Everything that offers a "Sign out" button goes through here
 * (src/test/signOutPaths.test.ts holds the list of the only places allowed to end a session).
 */
export function signOut(): void {
  clearPendingInvitation();
  useAuthStore.getState().clearAuth();
}
