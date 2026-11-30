import { PROJECT_DESCRIPTION_MAX_LENGTH, PROJECT_NAME_MAX_LENGTH } from '../config/projectLimits';
import { INVITE_TOKEN_PATTERN } from './inviteToken';
import { BODY_MUST_BE_OBJECT, isPlainObject } from './requestBody';
import { isValidEmail, normalizeEmail } from './validators';

// Request bodies for the project routes (Issue #70). Strict: only `name` and `description` are accepted, so a request
// can never set status, createdBy or anything else, and a misspelt field is reported instead of ignored.

export type ProjectInput = {
  name?: string;
  /** null = no description (omit on create, clear on update). */
  description?: string | null;
};

type Result<T> = { ok: true; value: T } | { ok: false; message: string };

const FIELDS = ['name', 'description'];

function parseFields(body: unknown): Result<ProjectInput> {
  if (!isPlainObject(body)) return { ok: false, message: BODY_MUST_BE_OBJECT };

  if (Object.keys(body).some((key) => !FIELDS.includes(key))) {
    return { ok: false, message: 'Only name and description can be set' };
  }

  const value: ProjectInput = {};

  if ('name' in body) {
    if (typeof body.name !== 'string') return { ok: false, message: 'name must be a string' };
    const name = body.name.trim();
    if (name.length === 0 || name.length > PROJECT_NAME_MAX_LENGTH) {
      return { ok: false, message: `name must be 1 to ${PROJECT_NAME_MAX_LENGTH} characters` };
    }
    value.name = name;
  }

  if ('description' in body) {
    if (body.description !== null && typeof body.description !== 'string') {
      return { ok: false, message: 'description must be a string or null' };
    }
    const description = (body.description ?? '').trim();
    if (description.length > PROJECT_DESCRIPTION_MAX_LENGTH) {
      return { ok: false, message: `description must be at most ${PROJECT_DESCRIPTION_MAX_LENGTH} characters` };
    }
    value.description = description === '' ? null : description;
  }

  return { ok: true, value };
}

export function parseCreateProject(body: unknown): Result<ProjectInput & { name: string }> {
  const parsed = parseFields(body);
  if (!parsed.ok) return parsed;
  const { name } = parsed.value;
  if (name === undefined) return { ok: false, message: 'name is required' };
  return { ok: true, value: { ...parsed.value, name } };
}

export function parseUpdateProject(body: unknown): Result<ProjectInput> {
  const parsed = parseFields(body);
  if (!parsed.ok) return parsed;
  if (Object.keys(parsed.value).length === 0) return { ok: false, message: 'Provide name or description' };
  return parsed;
}

// -- Invitations and membership (P3). Each body has exactly one field. ----------------------------------------------

const EMAIL_MAX_LENGTH = 254;
// Characters a mail library may read as "more than one recipient" or as a display name. The invitation is bound to the
// stored address, so what is stored must be the one address the mail goes to.
const UNSAFE_IN_RECIPIENT = /[,;:<>()[\]"\\\p{Cc}\p{Cf}]/u;

function onlyString(body: unknown, field: string): Result<string> {
  if (!isPlainObject(body)) return { ok: false, message: BODY_MUST_BE_OBJECT };
  if (Object.keys(body).some((key) => key !== field)) return { ok: false, message: `Only ${field} can be sent` };
  const value = body[field];
  return typeof value === 'string' ? { ok: true, value } : { ok: false, message: `${field} must be a string` };
}

/** `{ email }`, returned normalised. */
export function parseInvite(body: unknown): Result<string> {
  const parsed = onlyString(body, 'email');
  if (!parsed.ok) return parsed;
  const email = normalizeEmail(parsed.value);
  if (email.length > EMAIL_MAX_LENGTH || !isValidEmail(email) || UNSAFE_IN_RECIPIENT.test(email)) {
    return { ok: false, message: 'A valid email address is required' };
  }
  return { ok: true, value: email };
}

/** `{ userId }`. */
export function parseTransfer(body: unknown): Result<string> {
  const parsed = onlyString(body, 'userId');
  if (!parsed.ok) return parsed;
  return /^[a-f0-9]{24}$/i.test(parsed.value)
    ? { ok: true, value: parsed.value.toLowerCase() }
    : { ok: false, message: 'userId must be a user id' };
}

/** `{ token }`. null for anything else: the caller answers every such case like an unknown token. */
export function parseAcceptToken(body: unknown): string | null {
  const parsed = onlyString(body, 'token');
  return parsed.ok && INVITE_TOKEN_PATTERN.test(parsed.value) ? parsed.value : null;
}
