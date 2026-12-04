// Where sign-in may send someone back to. The destination travels in router state (`{ from }`), set by ProtectedRoute, and
// is treated as untrusted: only an in-app page on this list is ever navigated to, so it cannot become an open redirect.
// A new protected page that should be returned to has to be added here.

export const DEFAULT_RETURN_PATH = '/dashboard';

// The invitation page (P4b). Only the path: the invitation itself is held in sessionStorage, and a token must never be carried
// through router state or an address.
const INVITATION_ACCEPT = '/invitations/accept';

const RETURN_PATHNAMES: ReadonlySet<string> = new Set([
  '/dashboard',
  '/dashboard/insights',
  '/dashboard/reminders',
  '/dashboard/settings',
  '/onboarding',
]);

// /projects, one project and its members (ids are 24 hex digits). Never a project action or anything with another shape.
const PROJECT_PATH = /^\/projects(\/[0-9a-fA-F]{24}(\/members)?)?$/;

// Never contacted: it only gives `URL` something to resolve a path against, so that another origin can be detected.
const BASE = 'http://app.invalid';

/**
 * The destination held in a location's router state, as an in-app `path?query#fragment`, or the dashboard when there is none
 * or it is not allowed. The pathname is matched after URL normalisation ("..", backslashes and control characters are
 * resolved first), and the result is rebuilt from the parsed parts, never the original string.
 */
export function returnPathFrom(state: unknown): string {
  const from = (state as { from?: unknown } | null | undefined)?.from;
  if (typeof from !== 'string' || !from.startsWith('/')) return DEFAULT_RETURN_PATH;

  let url: URL;
  try {
    url = new URL(from, BASE);
  } catch {
    return DEFAULT_RETURN_PATH;
  }
  if (url.origin !== BASE) return DEFAULT_RETURN_PATH;

  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  if (pathname === INVITATION_ACCEPT) return INVITATION_ACCEPT;
  if (!RETURN_PATHNAMES.has(pathname) && !PROJECT_PATH.test(pathname)) return DEFAULT_RETURN_PATH;

  return `${pathname}${url.search}${url.hash}`;
}
