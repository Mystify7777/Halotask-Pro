// Project limits (Issue #70, D13). Adjustable constants; the other D13 limits arrive with the phases that need them.

export const PROJECT_NAME_MAX_LENGTH = 80;
export const PROJECT_DESCRIPTION_MAX_LENGTH = 1000;

/**
 * The most ACTIVE projects one user may own, checked when a project is CREATED. An abuse bound, not a data invariant:
 *   - two creates running at the same moment can both pass the check and overshoot it;
 *   - unarchiving is not checked, so archive -> create -> unarchive can take an owner past it.
 */
export const MAX_OWNED_ACTIVE_PROJECTS = 10;
