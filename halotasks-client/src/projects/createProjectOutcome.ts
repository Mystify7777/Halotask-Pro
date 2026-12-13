import axios from 'axios';
import { ACTIVITY_BACKLOG } from './projectResponses';
import type { Project } from './types';

/**
 * What the server's answer to "create a project" means. The pinned shapes below are the PRODUCTION contract: the client believes
 * nothing else. halotasks-server/tests/contracts/projectCreate.json is the canonical description of the same shapes; the server
 * tests prove the real app produces it and projectCreate.contract.test.ts proves it equals these constants, so neither side can
 * drift. A test may never be stricter than this file.
 *
 * Three kinds of answer, never blurred:
 *  - created:    a pinned 201 (or, after a lost answer, a new project with the requested name in the re-read list).
 *  - refused:    a pinned refusal that is raised BEFORE anything is written (validation, ownership limit, rate limit, route not
 *                mounted). These, and only these, prove that nothing was created.
 *  - unresolved: anything else (500, lost answer, unknown shape, a re-read that does not show the project). Creating is not
 *                idempotent and the server's create is not atomic (the project and its owner membership are separate writes), so a
 *                500 can leave a project that GET /api/projects never lists. Absence from the list therefore proves nothing.
 */
export type CreateRefusal = 'invalid' | 'limit' | 'rate-limited' | 'unavailable' | 'activity-backlog';
export type CreateOutcome =
  | { kind: 'created'; project: Project }
  | { kind: 'refused'; reason: CreateRefusal; message: string }
  | { kind: 'unresolved' };

export const LIMIT_REACHED_CODE = 'PROJECT_LIMIT_REACHED';
/** The one 404 that means "projects are off on this server": the standard unknown-route answer for this exact path. */
export const ROUTE_MISSING_MESSAGE = 'Route /api/projects not found';

/** The complete pinned contract (mirrors projectCreate.json; the contract test fails if they differ). */
export const CREATE_CONTRACT = {
  createdStatus: 201,
  createdKeys: ['project'],
  projectKeys: ['archivedAt', 'createdAt', 'createdBy', 'description', 'id', 'name', 'role', 'status', 'updatedAt'],
  validation: [
    { message: 'name is required' },
    { message: 'name must be 1 to 80 characters' },
    { message: 'description must be at most 1000 characters' },
  ] as Array<{ message: string }>,
  limit: { code: LIMIT_REACHED_CODE, message: 'You can own at most 10 active projects. Archive one to create another.' },
  rateLimited: { message: 'Too many requests. Please try again later.' },
  routeMissing: { message: ROUTE_MISSING_MESSAGE },
} as const;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const keysOf = (value: Record<string, unknown>) => Object.keys(value).sort().join(',');
const isString = (value: unknown): value is string => typeof value === 'string';

/** Exactly this body: the same keys and the same values, nothing more. */
const isExactly = (data: unknown, expected: Record<string, string>): boolean =>
  isObject(data) && keysOf(data) === Object.keys(expected).sort().join(',') && Object.entries(expected).every(([key, value]) => data[key] === value);

/** A 201 is believed only with exactly the pinned shape: outer keys, project keys, field types, an active project owned by the caller. */
export const asCreatedProject = (data: unknown): Project | null => {
  if (!isObject(data) || keysOf(data) !== [...CREATE_CONTRACT.createdKeys].sort().join(',') || !isObject(data.project)) return null;
  const p = data.project;
  const ok =
    keysOf(p) === [...CREATE_CONTRACT.projectKeys].sort().join(',') &&
    isString(p.id) && p.id.length > 0 &&
    isString(p.name) &&
    (p.description === null || isString(p.description)) &&
    p.status === 'active' &&
    p.archivedAt === null &&
    isString(p.createdBy) &&
    isString(p.createdAt) &&
    isString(p.updatedAt) &&
    p.role === 'owner';
  return ok ? (p as unknown as Project) : null;
};

export function outcomeOfCreate(result: { data: unknown; status: number } | { error: unknown }): CreateOutcome {
  if ('data' in result) {
    const project = result.status === CREATE_CONTRACT.createdStatus ? asCreatedProject(result.data) : null;
    return project ? { kind: 'created', project } : { kind: 'unresolved' };
  }

  const { error } = result;
  if (!axios.isAxiosError(error) || !error.response) return { kind: 'unresolved' }; // no answer at all: it may have been made
  const { status, data } = error.response;

  if (status === 400 && CREATE_CONTRACT.validation.some((body) => isExactly(data, body))) {
    return { kind: 'refused', reason: 'invalid', message: (data as { message: string }).message };
  }
  if (status === 409 && isExactly(data, CREATE_CONTRACT.limit)) return { kind: 'refused', reason: 'limit', message: CREATE_CONTRACT.limit.message };
  if (status === 429 && isExactly(data, CREATE_CONTRACT.rateLimited)) return { kind: 'refused', reason: 'rate-limited', message: CREATE_CONTRACT.rateLimited.message };
  if (status === 404 && isExactly(data, CREATE_CONTRACT.routeMissing)) return { kind: 'refused', reason: 'unavailable', message: CREATE_CONTRACT.routeMissing.message };
  if (status === 503 && isExactly(data, ACTIVITY_BACKLOG)) return { kind: 'refused', reason: 'activity-backlog', message: ACTIVITY_BACKLOG.message };
  return { kind: 'unresolved' };
}

/**
 * After a lost or unreadable answer: does the re-read list show the project? A project that is NEW (not in the list from before
 * the request) and has the requested name counts as created. That is evidence, not proof of causality: a project with the same
 * name created concurrently (another tab or device of the same account) is indistinguishable and would be taken for this one.
 * A list that does NOT show it proves nothing (see CreateOutcome): the answer is `unresolved`, never "not created".
 */
export function outcomeOfReread(list: unknown, wanted: { name: string; known: ReadonlySet<string> }): { kind: 'created'; project: Project } | { kind: 'unresolved' } {
  if (!Array.isArray(list)) return { kind: 'unresolved' };
  const found = list.find((p): p is Project => isObject(p) && isString(p.id) && p.name === wanted.name && !wanted.known.has(p.id));
  return found ? { kind: 'created', project: found } : { kind: 'unresolved' };
}
