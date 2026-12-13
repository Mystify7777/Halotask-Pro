import axios from 'axios';
import type { Delivery, Invitation, Project, ProjectMemberRow, ProjectRole } from './types';

/**
 * The exact answers the project routes give (the PRODUCTION contract; halotasks-server/tests/contracts/projectAdmin.json is the
 * canonical copy, the server tests prove the real app produces it and projectAdmin.contract.test.ts proves it equals this file).
 *
 * Nothing destructive (removing saved copies, recording "projects are off") and nothing that says "this did not happen" is ever
 * decided from anything but an EXACT shape: the same status and a body with exactly these keys and values. A 404 with another
 * message, a 403 with another body, a body with extra keys: all UNKNOWN, and unknown answers are never acted on destructively.
 */
export const PROJECT_NOT_FOUND = { message: 'Project not found' } as const;
export const PROJECT_FORBIDDEN = { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' } as const;
export const PROJECT_ARCHIVED = { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' } as const;
/** 503: the change could not be recorded in the activity log, so it was not made (D10 G5). Raised before anything is written; the same on every write route. */
export const ACTIVITY_BACKLOG = { code: 'ACTIVITY_BACKLOG', message: 'The change could not be recorded right now; nothing was changed. Try again in a moment.' } as const;
export const PROJECT_KEYS = ['archivedAt', 'createdAt', 'createdBy', 'description', 'id', 'name', 'role', 'status', 'updatedAt'] as const;
export const UPDATE_VALIDATION_MESSAGES = [
  'Request body must be a JSON object.',
  'Only name and description can be set',
  'name must be a string',
  'name must be 1 to 80 characters',
  'description must be a string or null',
  'description must be at most 1000 characters',
  'Provide name or description',
] as const;

/** What the server says for a URL it has no route for (projects off): the standard answer, echoing the URL as it was sent. */
export const routeMissingMessage = (url: string): string => `Route ${url} not found`;

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
export const keysOf = (value: Record<string, unknown>): string => Object.keys(value).sort().join(',');

/** Exactly this body: the same keys and the same values, nothing more. */
export const isExactly = (data: unknown, expected: Record<string, string>): boolean =>
  isObject(data) && keysOf(data) === Object.keys(expected).sort().join(',') && Object.entries(expected).every(([key, value]) => data[key] === value);

/** The server's answer to a request that failed, or null when there was none (a network failure, a timeout, a cancelled request). */
export const answerOf = (error: unknown): { status: number; data: unknown } | null =>
  axios.isAxiosError(error) && error.response ? { status: error.response.status, data: error.response.data } : null;

export const isRouteMissing = (error: unknown, url: string): boolean => {
  const answer = answerOf(error);
  return answer !== null && answer.status === 404 && isExactly(answer.data, { message: routeMissingMessage(url) });
};

export const isProjectNotFound = (error: unknown): boolean => {
  const answer = answerOf(error);
  return answer !== null && answer.status === 404 && isExactly(answer.data, PROJECT_NOT_FOUND);
};

/** For reads: what a failed read is KNOWN to mean. Everything else (any other 404, a 403, a 5xx, no answer) is `unknown`. */
export const readRefusal = (error: unknown, url: string): 'route-missing' | 'project-not-found' | 'unknown' =>
  isRouteMissing(error, url) ? 'route-missing' : isProjectNotFound(error) ? 'project-not-found' : 'unknown';

/**
 * A project as the settings routes answer it: exactly the nine keys with the right types, for the project that was asked about.
 * The caller says what it expects of the state; anything else is not believed.
 */
export const asProjectView = (data: unknown, expect: { id: string; status?: 'active' | 'archived'; roles?: readonly ProjectRole[] }): Project | null => {
  if (!isObject(data) || keysOf(data) !== 'project' || !isObject(data.project)) return null;
  const p = data.project;
  const ok =
    keysOf(p) === [...PROJECT_KEYS].sort().join(',') &&
    p.id === expect.id &&
    typeof p.name === 'string' &&
    (p.description === null || typeof p.description === 'string') &&
    (p.status === 'active' || p.status === 'archived') &&
    (expect.status === undefined || p.status === expect.status) &&
    (p.status === 'active' ? p.archivedAt === null : typeof p.archivedAt === 'string') &&
    typeof p.createdBy === 'string' &&
    typeof p.createdAt === 'string' &&
    typeof p.updatedAt === 'string' &&
    // Settings: only an owner can change them, so only an owner can have been answered. Membership re-reads say which roles they accept.
    (expect.roles ?? ['owner']).includes(p.role as ProjectRole);
  return ok ? (p as unknown as Project) : null;
};

/**
 * What a failed write means, for every write on a project. `refused` kinds are exact pinned answers that the server raises BEFORE
 * it writes anything, so they prove nothing changed; `gone` and `feature-off` are the exact 404s; everything else is unresolved.
 */
export type WriteRefusal =
  | 'forbidden'
  | 'archived'
  | 'invalid'
  | 'member-not-found'
  | 'owner-cannot-leave'
  | 'cannot-remove-self'
  | 'already-owner'
  | 'unavailable'
  | 'invitation-not-found'
  | 'already-accepted'
  | 'invite-limit'
  | 'invitations-unavailable'
  | 'rate-limited'
  // Project tasks (P5d)
  | 'task-not-found'
  | 'task-limit'
  | 'mutation-id-reused'
  | 'busy'
  | 'due-date-removed'
  | 'conflict'
  | 'assignee-not-member'
  | 'assignee-limit'
  | 'assignee-not-found'
  // Project activity (P6e)
  | 'activity-backlog';
export type WriteFailure =
  | { kind: 'refused'; reason: WriteRefusal; message: string }
  | { kind: 'gone' }
  | { kind: 'feature-off' }
  | { kind: 'unresolved' };

/** An extra exact refusal an operation knows about (membership: halotasks-server/tests/contracts/projectMembership.json is the canonical copy). */
export type RefusalPin = { status: number; body: Record<string, string>; reason: Exclude<WriteRefusal, 'forbidden' | 'archived' | 'invalid'> };
export const MEMBER_NOT_FOUND = { message: 'Member not found' } as const;
export const TRANSACTIONS_UNAVAILABLE = { code: 'TRANSACTIONS_UNAVAILABLE', message: 'This change is not available on this server' } as const;
const OWNER_CANNOT_LEAVE = { code: 'OWNER_CANNOT_LEAVE', message: 'Transfer ownership to another member before leaving' } as const;
const CANNOT_REMOVE_SELF = { code: 'CANNOT_REMOVE_SELF', message: 'You cannot remove yourself' } as const;
const ALREADY_OWNER = { code: 'ALREADY_OWNER', message: 'You already own this project' } as const;
export const TRANSFER_VALIDATION_MESSAGES = [
  'Request body must be a JSON object.',
  'Only userId can be sent',
  'userId must be a string',
  'userId must be a user id',
] as const;
/** Each is raised BEFORE anything is written (the transaction aborts, or nothing was started), so each proves nothing changed. */
export const LEAVE_PINS: readonly RefusalPin[] = [
  { status: 409, body: OWNER_CANNOT_LEAVE, reason: 'owner-cannot-leave' },
  { status: 503, body: TRANSACTIONS_UNAVAILABLE, reason: 'unavailable' },
];
export const REMOVE_PINS: readonly RefusalPin[] = [
  { status: 404, body: MEMBER_NOT_FOUND, reason: 'member-not-found' },
  { status: 409, body: CANNOT_REMOVE_SELF, reason: 'cannot-remove-self' },
  { status: 503, body: TRANSACTIONS_UNAVAILABLE, reason: 'unavailable' },
];
export const TRANSFER_PINS: readonly RefusalPin[] = [
  { status: 404, body: MEMBER_NOT_FOUND, reason: 'member-not-found' },
  { status: 409, body: ALREADY_OWNER, reason: 'already-owner' },
  { status: 503, body: TRANSACTIONS_UNAVAILABLE, reason: 'unavailable' },
];

// Invitations (P4c Patch C). halotasks-server/tests/contracts/projectInvitations.json is the canonical copy.
export const INVITATION_NOT_FOUND = { message: 'Invitation not found' } as const;
const INVITATION_ALREADY_ACCEPTED = { code: 'INVITATION_ALREADY_ACCEPTED', message: 'This invitation has already been accepted' } as const;
const INVITE_LIMIT_REACHED = { code: 'INVITE_LIMIT_REACHED', message: 'A project can have at most 100 pending invitations' } as const;
const INVITATIONS_UNAVAILABLE = { code: 'INVITATIONS_UNAVAILABLE', message: 'Invitations are not available on this server' } as const;
/** The limiter's own answer. It is raised before the route runs, so it proves nothing was written; only this exact body is believed (a proxy's 429 is unknown). */
export const RATE_LIMITED = { message: 'Too many requests. Please try again later.' } as const;
export const INVITE_VALIDATION_MESSAGES = [
  'Request body must be a JSON object.',
  'Only email can be sent',
  'email must be a string',
  'A valid email address is required',
] as const;
export const INVITE_PINS: readonly RefusalPin[] = [
  { status: 409, body: INVITE_LIMIT_REACHED, reason: 'invite-limit' },
  { status: 503, body: INVITATIONS_UNAVAILABLE, reason: 'invitations-unavailable' },
  { status: 503, body: TRANSACTIONS_UNAVAILABLE, reason: 'unavailable' },
  { status: 429, body: RATE_LIMITED, reason: 'rate-limited' },
];
export const REVOKE_PINS: readonly RefusalPin[] = [
  { status: 404, body: INVITATION_NOT_FOUND, reason: 'invitation-not-found' },
  { status: 409, body: INVITATION_ALREADY_ACCEPTED, reason: 'already-accepted' },
  { status: 503, body: TRANSACTIONS_UNAVAILABLE, reason: 'unavailable' },
];
export const INVITATION_KEYS = ['email', 'expired', 'expiresAt', 'id', 'invitedBy', 'sentAt', 'status'] as const;
export const DELIVERIES: readonly Delivery[] = ['sent', 'failed', 'unknown'];

/** The address as the server keeps it (it trims and lower-cases). Used to compare, never to display. */
export const normalizeAddress = (raw: string): string => raw.trim().toLowerCase();

const isDateText = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** One invitation exactly as the server answers it: the seven keys with the right types, and `pending`. Anything else is not believed. */
export function asInvitation(value: unknown): Invitation | null {
  if (!isObject(value) || keysOf(value) !== [...INVITATION_KEYS].sort().join(',')) return null;
  const ok =
    typeof value.id === 'string' && /^[a-f0-9]{24}$/i.test(value.id) &&
    typeof value.email === 'string' && value.email !== '' &&
    value.status === 'pending' &&
    typeof value.expired === 'boolean' &&
    typeof value.invitedBy === 'string' &&
    isDateText(value.sentAt) &&
    isDateText(value.expiresAt);
  return ok ? (value as unknown as Invitation) : null;
}

/**
 * The pending list exactly as the server answers it: 200, `{invitations}` and nothing else, every row valid, and no id or address twice
 * (the server keeps one pending row per address; a list that says otherwise is not believed, because a comparison by address would be
 * ambiguous). Anything else is not believed.
 */
export function asInvitationList(answer: { status: number; data: unknown }): Invitation[] | null {
  if (answer.status !== 200 || !isObject(answer.data) || keysOf(answer.data) !== 'invitations' || !Array.isArray(answer.data.invitations)) return null;
  const rows: Invitation[] = [];
  for (const value of answer.data.invitations as unknown[]) {
    const row = asInvitation(value);
    if (!row) return null;
    rows.push(row);
  }
  const unique = new Set(rows.map((row) => row.id)).size === rows.length && new Set(rows.map((row) => normalizeAddress(row.email))).size === rows.length;
  return unique ? rows : null;
}

/** The answer to a send: 201, exactly `{invitation, delivery}`, a pending invitation for the address that was asked for. */
export function asInviteAnswer(answer: { status: number; data: unknown }, address: string): { invitation: Invitation; delivery: Delivery } | null {
  const body = answer.data;
  if (answer.status !== 201 || !isObject(body) || keysOf(body) !== 'delivery,invitation') return null;
  const invitation = asInvitation(body.invitation);
  const delivery = DELIVERIES.find((candidate) => candidate === body.delivery);
  return invitation && delivery && normalizeAddress(invitation.email) === normalizeAddress(address) ? { invitation, delivery } : null;
}

/** A success that has no body: 204, and nothing in it. Anything else (a 200 with a body, a 202) is not the pinned success. */
export const isNoContent = (answer: { status: number; data: unknown }): boolean =>
  answer.status === 204 && (answer.data === '' || answer.data === undefined || answer.data === null);

/** The member list exactly as the server answers it: `{members}` and rows of exactly the four keys. Anything else is not believed. */
export function asMembersView(answer: { status: number; data: unknown }): ProjectMemberRow[] | null {
  if (answer.status !== 200 || !isObject(answer.data) || keysOf(answer.data) !== 'members' || !Array.isArray(answer.data.members)) return null;
  const rows = answer.data.members as unknown[];
  const valid = rows.every(
    (row) =>
      isObject(row) &&
      keysOf(row) === 'joinedAt,name,role,userId' &&
      typeof row.userId === 'string' &&
      typeof row.name === 'string' &&
      typeof row.joinedAt === 'string' &&
      (row.role === 'owner' || row.role === 'member'),
  );
  return valid ? (rows as ProjectMemberRow[]) : null;
}

export function classifyWriteError(error: unknown, url: string, validation: readonly string[] = [], pins: readonly RefusalPin[] = []): WriteFailure {
  const answer = answerOf(error);
  if (!answer) return { kind: 'unresolved' }; // no answer at all: it may have been made
  if (isRouteMissing(error, url)) return { kind: 'feature-off' };
  if (isProjectNotFound(error)) return { kind: 'gone' };
  if (answer.status === 403 && isExactly(answer.data, PROJECT_FORBIDDEN)) return { kind: 'refused', reason: 'forbidden', message: PROJECT_FORBIDDEN.message };
  if (answer.status === 409 && isExactly(answer.data, PROJECT_ARCHIVED)) return { kind: 'refused', reason: 'archived', message: PROJECT_ARCHIVED.message };
  if (answer.status === 400 && validation.some((message) => isExactly(answer.data, { message }))) {
    return { kind: 'refused', reason: 'invalid', message: (answer.data as { message: string }).message };
  }
  if (answer.status === 503 && isExactly(answer.data, ACTIVITY_BACKLOG)) return { kind: 'refused', reason: 'activity-backlog', message: ACTIVITY_BACKLOG.message };
  const pin = pins.find((candidate) => candidate.status === answer.status && isExactly(answer.data, candidate.body));
  if (pin) return { kind: 'refused', reason: pin.reason, message: (pin.body as { message: string }).message };
  return { kind: 'unresolved' };
}
