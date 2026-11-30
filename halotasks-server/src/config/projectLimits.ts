// Project limits (Issues #70 and P3, D13). Adjustable constants; the other D13 limits arrive with the phases that need them.

export const PROJECT_NAME_MAX_LENGTH = 80;
export const PROJECT_DESCRIPTION_MAX_LENGTH = 1000;

/**
 * The most ACTIVE projects one user may own, checked when a project is CREATED. An abuse bound, not a data invariant:
 *   - two creates running at the same moment can both pass the check and overshoot it;
 *   - unarchiving is not checked, so archive -> create -> unarchive can take an owner past it.
 */
export const MAX_OWNED_ACTIVE_PROJECTS = 10;

/**
 * The most ACTIVE members a project may have, the owner included. Checked when an invitation is accepted, inside the
 * transaction that holds the project's membership lock (services/membershipTransaction.ts), so concurrent accepts cannot
 * overshoot it. Accepting is the only way to add a member to an existing project.
 */
export const MAX_ACTIVE_MEMBERS = 25;

/**
 * The most unexpired pending invitations a project may have. Checked when one is stored, inside the transaction that holds
 * the project's membership lock, so concurrent sends cannot overshoot it. Expired rows do not count.
 */
export const MAX_PENDING_INVITES = 100;

/** How long an invitation link works (D11). */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
