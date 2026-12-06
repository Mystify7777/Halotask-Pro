import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/projectMembership.json';
import { leaveOp, removeOp, transferOp } from './projectMemberOps';
import {
  asMembersView, isNoContent, LEAVE_PINS, MEMBER_NOT_FOUND, PROJECT_ARCHIVED, PROJECT_FORBIDDEN, PROJECT_NOT_FOUND, REMOVE_PINS,
  routeMissingMessage, TRANSACTIONS_UNAVAILABLE, TRANSFER_PINS, TRANSFER_VALIDATION_MESSAGES, type RefusalPin,
} from './projectResponses';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import { makeMember, PID, resetAuth, signIn } from './testSupport';
import type { WriteOp } from './useProjectWrite';

// The client against the REAL membership contract (halotasks-server/tests/contracts/projectMembership.json). The server tests, which run
// the real Express app, prove the server answers exactly that; this file proves (1) the client's production constants ARE that file, so a
// test is never stricter than production, and (2) the real client (apiClient, projectService, the operations) sends and reads exactly
// that. Only the network hop is replayed. Not proven here: a real server round trip against MongoDB (the owner's CI gate).
const contract = canonical as unknown as {
  urls: Record<string, string>;
  operations: Record<string, { method: string; bodyKeys: string[] }>;
  member: { keys: string[] };
  responses: Record<string, any>;
};
const r = contract.responses;
const UID = 'e'.repeat(24);
const fill = (template: string) => template.replace('{projectId}', encodeURIComponent(PID)).replace('{userId}', encodeURIComponent(UID));

let seen: InternalAxiosRequestConfig[] = [];
const replay = (status: number, data: unknown): AxiosAdapter => async (config) => {
  seen.push(config);
  const response = { data, status, statusText: '', headers: {}, config };
  if (status >= 200 && status < 300) return response;
  throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
};
let original: unknown;
beforeEach(() => {
  seen = [];
  original = apiClient.defaults.adapter;
  resetAuth();
  signIn('a');
});
afterEach(() => {
  apiClient.defaults.adapter = original as AxiosAdapter;
});

const handlers = { onDone: () => undefined, onRefused: () => undefined };
const ops: Array<[string, () => WriteOp<null>, string]> = [
  ['leave', () => leaveOp(PID, handlers), 'leave'],
  ['removeMember', () => removeOp(PID, UID, handlers), 'removeMember'],
  ['transfer', () => transferOp(PID, UID, handlers), 'transfer'],
];
/** What the operation makes of a reply, going through the real client first. */
const interpretReply = async (op: WriteOp<null>, status: number, data: unknown) => {
  apiClient.defaults.adapter = replay(status, data);
  const session = captureSession()!;
  try {
    return op.interpret(await op.send(session));
  } catch (error) {
    return op.interpret({ error });
  }
};

describe('the production constants are the canonical contract', () => {
  it('every body, message and template', () => {
    expect(PROJECT_NOT_FOUND).toEqual(r.notFound.body);
    expect(PROJECT_FORBIDDEN).toEqual(r.forbidden.body);
    expect(PROJECT_ARCHIVED).toEqual(r.archived.body);
    expect(MEMBER_NOT_FOUND).toEqual(r.memberNotFound.body);
    expect(TRANSACTIONS_UNAVAILABLE).toEqual(r.unavailable.body);
    expect([...TRANSFER_VALIDATION_MESSAGES]).toEqual(r.transferValidation.bodies.map((b: { message: string }) => b.message));
    expect(routeMissingMessage('{url}')).toBe(r.routeMissing.messageTemplate);
  });

  it('every pinned refusal is a canonical response: the same status and body, and no other', () => {
    const pinsByName: Record<string, RefusalPin> = Object.fromEntries([...LEAVE_PINS, ...REMOVE_PINS, ...TRANSFER_PINS].map((pin) => [pin.reason, pin]));
    const expected: Record<string, string> = {
      'owner-cannot-leave': 'ownerCannotLeave', 'cannot-remove-self': 'cannotRemoveSelf', 'already-owner': 'alreadyOwner',
      'member-not-found': 'memberNotFound', unavailable: 'unavailable',
    };
    expect(Object.keys(pinsByName).sort()).toEqual(Object.keys(expected).sort());
    for (const [reason, name] of Object.entries(expected)) {
      expect([pinsByName[reason].status, pinsByName[reason].body]).toEqual([r[name].status, r[name].body]);
    }
  });

  it('the URLs are the canonical ones', () => {
    expect(projectUrl('{projectId}', '/leave')).toBe(contract.urls.leave.replace('{projectId}', encodeURIComponent('{projectId}')));
    expect(projectUrl('{projectId}', '/members')).toBe(contract.urls.members.replace('{projectId}', encodeURIComponent('{projectId}')));
    expect(projectUrl('{projectId}', '/transfer-ownership')).toBe(contract.urls.transfer.replace('{projectId}', encodeURIComponent('{projectId}')));
  });
});

describe('the requests the real client sends', () => {
  it.each([
    ['leave', () => projectService.leave(PID, captureSession()!)],
    ['removeMember', () => projectService.removeMember(PID, UID, captureSession()!)],
    ['transfer', () => projectService.transferOwnership(PID, UID, captureSession()!)],
  ])('%s: the canonical method and path, only canonical body keys, the bearer of the bound session', async (operation, send) => {
    apiClient.defaults.adapter = replay(r.done.status, '');
    await send();
    const [config] = seen;
    const spec = contract.operations[operation];
    expect(config.method).toBe(spec.method.toLowerCase());
    expect(config.url).toBe(fill(contract.urls[operation]));
    const sent = config.data === undefined ? [] : Object.keys(JSON.parse(config.data));
    expect(sent.sort()).toEqual([...spec.bodyKeys].sort());
    expect(config.headers.Authorization).toBe('Bearer t-a');
  });

  it('the member list: the canonical URL, bound to the session, the whole response returned (envelope included)', async () => {
    const body = { members: [makeMember()], unexpected: true };
    apiClient.defaults.adapter = replay(r.members.status, body);
    expect(await projectService.membersAnswer(PID, captureSession()!)).toEqual({ status: 200, data: body });
    expect(seen[0].url).toBe(fill(contract.urls.members));
    expect(seen[0].headers.Authorization).toBe('Bearer t-a');
  });

  it('a write without a session sends nothing', async () => {
    apiClient.defaults.adapter = replay(204, '');
    await expect(projectService.leave(PID, null as never)).rejects.toThrow();
    await expect(projectService.removeMember(PID, UID, undefined as never)).rejects.toThrow();
    await expect(projectService.transferOwnership(PID, UID, null as never)).rejects.toThrow();
    expect(seen).toEqual([]);
  });
});

describe('what each operation makes of each canonical reply', () => {
  it.each(ops)('%s: a 204 with no body is done', async (_name, make) => {
    expect(await interpretReply(make(), r.done.status, '')).toEqual({ kind: 'done', value: null });
  });

  it.each(ops)('%s: a 200, a 202 or a 204 with a body is NOT the pinned success', async (_name, make) => {
    for (const [status, body] of [[200, ''], [200, { ok: true }], [202, ''], [204, { x: 1 }]] as const) {
      expect((await interpretReply(make(), status, body)).kind).toBe('unresolved');
    }
  });

  it.each(ops)('%s: the exact project 404 is gone; the exact 403 and 409 archived are refusals', async (_name, make) => {
    expect(await interpretReply(make(), r.notFound.status, r.notFound.body)).toEqual({ kind: 'gone' });
    expect(await interpretReply(make(), r.forbidden.status, r.forbidden.body)).toMatchObject({ kind: 'refused', reason: 'forbidden' });
    expect(await interpretReply(make(), r.archived.status, r.archived.body)).toMatchObject({ kind: 'refused', reason: 'archived' });
    expect(await interpretReply(make(), r.unavailable.status, r.unavailable.body)).toMatchObject({ kind: 'refused', reason: 'unavailable' });
  });

  it('leave: OWNER_CANNOT_LEAVE is a refusal; Member not found is not a leave answer at all', async () => {
    expect(await interpretReply(leaveOp(PID, handlers), r.ownerCannotLeave.status, r.ownerCannotLeave.body)).toMatchObject({ kind: 'refused', reason: 'owner-cannot-leave' });
    expect((await interpretReply(leaveOp(PID, handlers), r.memberNotFound.status, r.memberNotFound.body)).kind).toBe('unresolved');
  });

  it('remove: Member not found and CANNOT_REMOVE_SELF are refusals', async () => {
    expect(await interpretReply(removeOp(PID, UID, handlers), r.memberNotFound.status, r.memberNotFound.body)).toMatchObject({ kind: 'refused', reason: 'member-not-found' });
    expect(await interpretReply(removeOp(PID, UID, handlers), r.cannotRemoveSelf.status, r.cannotRemoveSelf.body)).toMatchObject({ kind: 'refused', reason: 'cannot-remove-self' });
    expect((await interpretReply(removeOp(PID, UID, handlers), r.alreadyOwner.status, r.alreadyOwner.body)).kind).toBe('unresolved');
  });

  it('transfer: Member not found, ALREADY_OWNER and every validation message are refusals', async () => {
    const op = () => transferOp(PID, UID, handlers);
    expect(await interpretReply(op(), r.memberNotFound.status, r.memberNotFound.body)).toMatchObject({ kind: 'refused', reason: 'member-not-found' });
    expect(await interpretReply(op(), r.alreadyOwner.status, r.alreadyOwner.body)).toMatchObject({ kind: 'refused', reason: 'already-owner' });
    for (const body of r.transferValidation.bodies) {
      expect(await interpretReply(op(), r.transferValidation.status, body)).toMatchObject({ kind: 'refused', reason: 'invalid', message: body.message });
    }
  });

  it.each(ops)('%s: anything off the contract is unresolved and never a refusal (extra key, other message, other status)', async (_name, make) => {
    for (const [status, body] of [
      [404, { message: 'Not found' }], [404, { ...r.memberNotFound.body, extra: 1 }], [403, { message: 'Forbidden' }],
      [409, { ...r.archived.body, extra: 1 }], [500, { message: 'boom' }], [429, { message: 'Too many requests. Please try again later.' }],
      [400, { message: 'something else' }], [503, { message: 'down' }],
    ] as const) {
      expect((await interpretReply(make(), status, body)).kind, `${status} ${JSON.stringify(body)}`).toBe('unresolved');
    }
  });

  it.each(ops)('%s: the route-missing answer for the URL that was sent is feature-off, for no other URL', async (_name, make) => {
    const url = { leave: projectUrl(PID, '/leave'), removeMember: projectUrl(PID, `/members/${UID}`), transfer: projectUrl(PID, '/transfer-ownership') }[_name as 'leave'];
    expect(await interpretReply(make(), 404, { message: routeMissingMessage(url) })).toEqual({ kind: 'feature-off' });
    expect((await interpretReply(make(), 404, { message: routeMissingMessage('/api/projects') })).kind).toBe('unresolved');
  });

  it('no answer at all (a network failure) is unresolved', async () => {
    apiClient.defaults.adapter = async () => { throw new AxiosError('Network Error', 'ERR_NETWORK'); };
    const op = leaveOp(PID, handlers);
    expect(op.interpret({ error: await op.send(captureSession()!).catch((e) => e) })).toEqual({ kind: 'unresolved' });
  });
});

describe('the member list as evidence', () => {
  const row = (over: Record<string, unknown> = {}) => ({ userId: 'u1', name: 'A', role: 'member', joinedAt: '2026-11-01T00:00:00.000Z', ...over });

  it('is believed only as 200 {members: rows of exactly the four canonical keys}', () => {
    expect(Object.keys(row()).sort()).toEqual(contract.member.keys);
    expect(asMembersView({ status: 200, data: { members: [row(), row({ userId: 'u2', role: 'owner' })] } })).toHaveLength(2);
    expect(asMembersView({ status: 200, data: { members: [] } })).toEqual([]);
  });

  it.each([
    ['another status', { status: 204, data: { members: [row()] } }],
    ['an extra outer key', { status: 200, data: { members: [row()], extra: 1 } }],
    ['no members key', { status: 200, data: [row()] }],
    ['members not an array', { status: 200, data: { members: {} } }],
    ['an extra key in a row', { status: 200, data: { members: [row({ email: 'x@y.z' })] } }],
    ['a missing key in a row', { status: 200, data: { members: [{ userId: 'u1', name: 'A', role: 'member' }] } }],
    ['an unknown role', { status: 200, data: { members: [row({ role: 'admin' })] } }],
    ['a non-string id', { status: 200, data: { members: [row({ userId: 5 })] } }],
    ['a row that is not an object', { status: 200, data: { members: [null] } }],
  ])('%s is not believed', (_label, answer) => {
    expect(asMembersView(answer)).toBeNull();
  });

  it('isNoContent: only 204 with nothing in it', () => {
    expect(isNoContent({ status: 204, data: '' })).toBe(true);
    expect(isNoContent({ status: 204, data: undefined })).toBe(true);
    expect(isNoContent({ status: 204, data: null })).toBe(true);
    expect(isNoContent({ status: 204, data: {} })).toBe(false);
    expect(isNoContent({ status: 200, data: '' })).toBe(false);
  });
});
