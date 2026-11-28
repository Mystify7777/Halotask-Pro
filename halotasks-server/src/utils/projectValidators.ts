import { PROJECT_DESCRIPTION_MAX_LENGTH, PROJECT_NAME_MAX_LENGTH } from '../config/projectLimits';
import { BODY_MUST_BE_OBJECT, isPlainObject } from './requestBody';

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
