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

// -- Project tasks (P5a, D13) ----------------------------------------------------------------------------------------

/**
 * The most OPEN (not closed, not deleted) tasks a project may hold, checked when a task is created, reopened or restored.
 * An abuse bound, not a data invariant: concurrent requests can overshoot it, like the owned-projects limit.
 */
export const MAX_OPEN_PROJECT_TASKS = 500;

/**
 * How many applied mutations a project task remembers (D5: sized to writers; 25 members is the member cap). Idempotency holds
 * while the id is still in the window.
 */
export const PROJECT_TASK_MARKER_WINDOW = 50;

/** How many times an edit carrying `base` re-reads and re-checks when another request changes a checked field under it. */
export const PROJECT_TASK_MAX_BASE_ATTEMPTS = 4;

/** `mutationId`: chosen by the client, one per intended change, resent unchanged when the same change is retried. */
export const MUTATION_ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

// -- Project task assignments (P5b, D5, Q8) --------------------------------------------------------------------------

/**
 * The most ACTIVE assignees one task may have, counted over currently active members' rows (a removed member's leftover row
 * does not count). Checked when an assignment is added or revived. An abuse bound, not a data invariant: concurrent requests
 * can overshoot it, like the open-task limit.
 */
export const MAX_ACTIVE_ASSIGNEES = 20;

// -- Project activity (P6, D10, D13) -----------------------------------------------------------------------------------

/**
 * How many activity events one document (a project task, an assignment row) may hold in its outbox before its next change is
 * refused with 503 ACTIVITY_BACKLOG (D10 G5, backpressure). The outbox is normally empty again within the request that filled it;
 * this only bounds a backlog that cannot be drained. An adjustable constant, not an architectural value.
 */
export const ACTIVITY_OUTBOX_CAPACITY = 50;

/** How long an activity entry is kept (D13). Enforced by a TTL index on ProjectActivity.at; changing it needs a collMod on the live collection. */
export const ACTIVITY_RETENTION_DAYS = 180;

/** The most entries one project's feed keeps (D13). The sweeper deletes the oldest beyond it. */
export const ACTIVITY_MAX_PER_PROJECT = 5000;

/** The most bytes the JSON of one event's `data` may take. Builders pass small facts (a title, field names); a larger one is a bug. */
export const ACTIVITY_DATA_MAX_BYTES = 1024;
