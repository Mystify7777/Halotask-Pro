/**
 * The invitation token a person arrived with (Team/Projects P4b, spec D11). The e-mailed link carries it in the URL FRAGMENT
 * (`/invitations/accept#token=...`), which browsers send to no server and no Referer.
 *
 * It lives in `sessionStorage` (this tab only, gone with the tab) and nowhere else: never localStorage, IndexedDB, router
 * state, a query string, a log or an error message. If `sessionStorage` is unavailable it is held in memory for the page's life.
 * It is removed only after a successful accept, an explicit dismissal, or an ordinary sign-out (`signOut`); a session that
 * ends by itself (expiry, a rejected token) keeps it, so signing in again can continue.
 */

export const INVITATION_ACCEPT_PATH = '/invitations/accept';
const STORAGE_KEY = 'halotasks_pending_invitation';
// Server: utils/inviteToken.ts (32 random bytes, base64url).
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** What an arrival at the accept address held: no fragment at all, a usable token (now stored), or a fragment that is not one. */
export type Arrival = 'none' | 'stored' | 'malformed';

let inMemory: string | null = null;
// Whether the last arrival at the accept address carried a fragment that was not a usable token. Memory only.
let lastArrival: Arrival = 'none';

export const looksLikeInvitationToken = (value: unknown): value is string => typeof value === 'string' && TOKEN_PATTERN.test(value);

export function getPendingInvitation(): string | null {
  try {
    const stored = sessionStorage.getItem(STORAGE_KEY);
    if (looksLikeInvitationToken(stored)) return stored;
  } catch {
    // unavailable: fall through to memory
  }
  return looksLikeInvitationToken(inMemory) ? inMemory : null;
}

export const hasPendingInvitation = (): boolean => getPendingInvitation() !== null;

export function setPendingInvitation(token: string): void {
  if (!looksLikeInvitationToken(token)) return;
  inMemory = token;
  try {
    sessionStorage.setItem(STORAGE_KEY, token);
  } catch {
    // kept in memory only
  }
}

export function clearPendingInvitation(): void {
  inMemory = null;
  lastArrival = 'none';
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing to remove
  }
}

/**
 * Moves a token out of the address into session storage and removes the fragment from the address bar (history.replaceState,
 * keeping the router's own history state), and only when the address is the invitation page. On that page any `#token=...` fragment is removed, usable or not. A newer link replaces an older token.
 */
export function takeInvitationFromAddress(win: Pick<Window, 'location' | 'history'> = window): Arrival {
  const { hash, pathname, search } = win.location;
  // Only the invitation page takes a token. Anywhere else a `#token=` fragment is somebody else's (or nobody's) and is left alone.
  if (pathname !== INVITATION_ACCEPT_PATH) return 'none';
  if (!hash || hash === '#') return 'none';
  const fragment = new URLSearchParams(hash.slice(1));
  if (!fragment.has('token')) return 'none';

  const token = fragment.get('token');
  const usable = looksLikeInvitationToken(token);
  if (usable) setPendingInvitation(token);
  lastArrival = usable ? 'stored' : 'malformed';
  try {
    win.history.replaceState(win.history.state, '', `${pathname}${search}`);
  } catch {
    // the address stays as it was; the token is already stored
  }
  return usable ? 'stored' : 'malformed';
}

/** Whether the most recent link opened in this tab was damaged (so the page can say so instead of "no invitation"). */
export const lastArrivalWasMalformed = (): boolean => lastArrival === 'malformed';

/**
 * Where a person who has just created an account goes. With an invitation in hand: the accept page first, onboarding afterwards
 * (the accept page offers it once they have joined). Otherwise what registration has always done. `fallback` is that default.
 */
export const afterRegistrationPath = (fallback: string): string => (hasPendingInvitation() ? INVITATION_ACCEPT_PATH : fallback);
