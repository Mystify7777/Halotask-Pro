import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import canonical from '../../../halotasks-server/tests/contracts/projectInvitations.json';
import { inviteOp, revokeOp } from './projectInvitationOps';
import {
  asInvitation, asInvitationList, asInviteAnswer, DELIVERIES, INVITATION_KEYS, INVITATION_NOT_FOUND, INVITE_PINS, INVITE_VALIDATION_MESSAGES,
  PROJECT_ARCHIVED, PROJECT_FORBIDDEN, PROJECT_NOT_FOUND, REVOKE_PINS, routeMissingMessage, TRANSACTIONS_UNAVAILABLE, type RefusalPin,
} from './projectResponses';
import { projectService } from './projectService';
import { projectUrl } from './projectUrls';
import { PID, resetAuth, signIn } from './testSupport';
import type { WriteOp } from './useProjectWrite';

// The client against the REAL invitation contract (halotasks-server/tests/contracts/projectInvitations.json). The server tests, which
// run the real Express app, prove the server answers exactly that; this file proves (1) the client's production constants ARE that
// file, so a test is never stricter than production, and (2) the real client (apiClient, projectService, the operations) sends and
// reads exactly that. Only the network hop is replayed. Not proven here: a real server round trip against MongoDB or a real mailer.
const contract = canonical as unknown as {
  urls: Record<string, string>;
  operations: Record<string, { method: string; bodyKeys: string[] }>;
  invitation: { keys: string[] };
  responses: Record<string, any>;
};
const r = contract.responses;
const INVITE_ID = 'd'.repeat(24);
const fill = (template: string) => template.replace('{projectId}', encodeURIComponent(PID)).replace('{inviteId}', encodeURIComponent(INVITE_ID));
const row = (over: Record<string, unknown> = {}) => ({
  id: INVITE_ID, email: 'ada@x.test', status: 'pending', expired: false, invitedBy: 'a'.repeat(24),
  sentAt: '2026-12-01T10:00:00.000Z', expiresAt: '2026-12-08T10:00:00.000Z', ...over,
});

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
const interpretReply = async <V,>(op: WriteOp<V>, status: number, data: unknown) => {
  apiClient.defaults.adapter = replay(status, data);
  const session = captureSession()!;
  try {
    return op.interpret(await op.send(session));
  } catch (error) {
    return op.interpret({ error });
  }
};
const invite = () => inviteOp(PID, 'ada@x.test', [], handlers);
const revoke = () => revokeOp(PID, INVITE_ID, handlers);

describe('the production constants are the canonical contract', () => {
  it('every body, message, key and template', () => {
    expect(PROJECT_NOT_FOUND).toEqual(r.notFound.body);
    expect(PROJECT_FORBIDDEN).toEqual(r.forbidden.body);
    expect(PROJECT_ARCHIVED).toEqual(r.archived.body);
    expect(INVITATION_NOT_FOUND).toEqual(r.invitationNotFound.body);
    expect(TRANSACTIONS_UNAVAILABLE).toEqual(r.unavailable.body);
    expect([...INVITE_VALIDATION_MESSAGES]).toEqual(r.inviteValidation.bodies.map((b: { message: string }) => b.message));
    expect([...INVITATION_KEYS].sort()).toEqual(contract.invitation.keys);
    expect([...DELIVERIES].sort()).toEqual([...r.invited.deliveries].sort());
    expect(routeMissingMessage('{url}')).toBe(r.routeMissing.messageTemplate);
  });

  it('every pinned refusal is a canonical response: the same status and body, and no other', () => {
    const check = (pins: readonly RefusalPin[], expected: Record<string, string>) => {
      const byReason: Record<string, RefusalPin> = Object.fromEntries(pins.map((pin) => [pin.reason, pin]));
      expect(Object.keys(byReason).sort()).toEqual(Object.keys(expected).sort());
      for (const [reason, name] of Object.entries(expected)) expect([byReason[reason].status, byReason[reason].body]).toEqual([r[name].status, r[name].body]);
    };
    check(INVITE_PINS, { 'invite-limit': 'inviteLimit', 'invitations-unavailable': 'invitationsUnavailable', unavailable: 'unavailable', 'rate-limited': 'rateLimited' });
    check(REVOKE_PINS, { 'invitation-not-found': 'invitationNotFound', 'already-accepted': 'alreadyAccepted', unavailable: 'unavailable' });
  });

  it('the URLs are the canonical ones', () => {
    const swap = (template: string) => template.replace('{projectId}', encodeURIComponent('{projectId}')).replace('{inviteId}', encodeURIComponent('{inviteId}'));
    expect(projectUrl('{projectId}', '/invitations')).toBe(swap(contract.urls.invite));
    expect(projectUrl('{projectId}', '/invitations')).toBe(swap(contract.urls.list));
    expect(projectUrl('{projectId}', `/invitations/${encodeURIComponent('{inviteId}')}`)).toBe(swap(contract.urls.revoke));
  });
});

describe('the requests the real client sends', () => {
  it('invite (also resend): the canonical method and path, only the canonical body key, the bearer of the bound session', async () => {
    apiClient.defaults.adapter = replay(201, {});
    await projectService.invite(PID, 'ada@x.test', captureSession()!);
    const [config] = seen;
    const spec = contract.operations.invite;
    expect(config.method).toBe(spec.method.toLowerCase());
    expect(config.url).toBe(fill(contract.urls.invite));
    expect(Object.keys(JSON.parse(config.data)).sort()).toEqual([...spec.bodyKeys].sort());
    expect(config.headers.Authorization).toBe('Bearer t-a');
    expect(config.url).not.toContain('ada'); // the address travels in the body, never in a URL
  });

  it('list: the canonical URL, bound to the session, the whole response returned (envelope included)', async () => {
    const body = { invitations: [row()], unexpected: true };
    apiClient.defaults.adapter = replay(r.list.status, body);
    expect(await projectService.invitationsAnswer(PID, captureSession()!)).toEqual({ status: 200, data: body });
    expect(seen[0].method).toBe(contract.operations.list.method.toLowerCase());
    expect(seen[0].url).toBe(fill(contract.urls.list));
    expect(seen[0].headers.Authorization).toBe('Bearer t-a');
  });

  it('revoke: the canonical method and path, no body, bound to the session', async () => {
    apiClient.defaults.adapter = replay(r.done.status, '');
    await projectService.revokeInvitation(PID, INVITE_ID, captureSession()!);
    expect(seen[0].method).toBe(contract.operations.revoke.method.toLowerCase());
    expect(seen[0].url).toBe(fill(contract.urls.revoke));
    expect(seen[0].data).toBeUndefined();
    expect(seen[0].headers.Authorization).toBe('Bearer t-a');
  });

  it('a write without a session sends nothing', async () => {
    apiClient.defaults.adapter = replay(201, {});
    await expect(projectService.invite(PID, 'a@x.test', null as never)).rejects.toThrow();
    await expect(projectService.revokeInvitation(PID, INVITE_ID, undefined as never)).rejects.toThrow();
    await expect(projectService.invitationsAnswer(PID, null as never)).rejects.toThrow();
    expect(seen).toEqual([]);
  });

  it('the address is trimmed and nothing else is changed before it is sent', async () => {
    apiClient.defaults.adapter = replay(201, {});
    await inviteOp(PID, '  Ada@X.test  ', [], handlers).send(captureSession()!);
    expect(JSON.parse(seen[0].data)).toEqual({ email: 'Ada@X.test' });
  });
});

describe('what invite makes of each canonical reply', () => {
  it.each(r.invited.deliveries as string[])('201 with delivery %s is done, by the server\'s own answer', async (delivery) => {
    const result = await interpretReply(invite(), r.invited.status, { invitation: row(), delivery });
    expect(result).toEqual({ kind: 'done', value: { via: 'answer', invitation: row(), delivery } });
  });

  it('the keys of an invitation are the canonical ones', () => {
    expect(Object.keys(row()).sort()).toEqual(contract.invitation.keys);
    expect(Object.keys({ invitation: row(), delivery: 'sent' }).sort()).toEqual(r.invited.bodyKeys);
  });

  it.each([
    ['a 200', 200, { invitation: row(), delivery: 'sent' }],
    ['a 202', 202, { invitation: row(), delivery: 'sent' }],
    ['an extra outer key', 201, { invitation: row(), delivery: 'sent', extra: 1 }],
    ['no delivery', 201, { invitation: row() }],
    ['an unknown delivery', 201, { invitation: row(), delivery: 'queued' }],
    ['an extra key in the invitation', 201, { invitation: row({ token: 'x' }), delivery: 'sent' }],
    ['an invitation for another address', 201, { invitation: row({ email: 'other@x.test' }), delivery: 'sent' }],
    ['an invitation that is not pending', 201, { invitation: row({ status: 'accepted' }), delivery: 'sent' }],
    ['an id that is not an id', 201, { invitation: row({ id: 'nope' }), delivery: 'sent' }],
    ['a date that is not a date', 201, { invitation: row({ sentAt: 'yesterday' }), delivery: 'sent' }],
    ['an invitation that is not an object', 201, { invitation: [], delivery: 'sent' }],
    ['an empty body', 201, ''],
  ])('%s is NOT the pinned success: unresolved', async (_label, status, body) => {
    expect((await interpretReply(invite(), status, body)).kind).toBe('unresolved');
  });

  it('the address is compared as the server keeps it (trimmed, lower case)', async () => {
    const op = inviteOp(PID, '  ADA@x.TEST ', [], handlers);
    expect((await interpretReply(op, 201, { invitation: row(), delivery: 'sent' })).kind).toBe('done');
  });

  it('the exact project 404 is gone; the exact 403 and archived 409 are refusals', async () => {
    expect(await interpretReply(invite(), r.notFound.status, r.notFound.body)).toEqual({ kind: 'gone' });
    expect(await interpretReply(invite(), r.forbidden.status, r.forbidden.body)).toMatchObject({ kind: 'refused', reason: 'forbidden' });
    expect(await interpretReply(invite(), r.archived.status, r.archived.body)).toMatchObject({ kind: 'refused', reason: 'archived' });
  });

  it.each([
    ['inviteLimit', 'invite-limit'],
    ['invitationsUnavailable', 'invitations-unavailable'],
    ['unavailable', 'unavailable'],
    ['rateLimited', 'rate-limited'],
  ])('%s is a refusal (%s): nothing was created', async (name, reason) => {
    expect(await interpretReply(invite(), r[name].status, r[name].body)).toMatchObject({ kind: 'refused', reason });
  });

  it('every validation message is a refusal carrying the server\'s own message', async () => {
    for (const body of r.inviteValidation.bodies) {
      expect(await interpretReply(invite(), r.inviteValidation.status, body)).toMatchObject({ kind: 'refused', reason: 'invalid', message: body.message });
    }
  });

  it.each([
    [404, { message: 'Not found' }], [404, { ...r.notFound.body, extra: 1 }], [404, r.invitationNotFound.body], [403, { message: 'Forbidden' }],
    [409, { ...r.archived.body, extra: 1 }], [409, r.alreadyAccepted.body], [500, { message: 'boom' }], [502, ''],
    [429, { message: 'Slow down' }], [429, { ...r.rateLimited.body, extra: 1 }], [400, { message: 'something else' }], [503, { message: 'down' }],
  ])('anything off the contract is unresolved and never a refusal: %j %j', async (status, body) => {
    expect((await interpretReply(invite(), status as number, body)).kind).toBe('unresolved');
  });

  it('the route-missing answer for the URL that was sent is feature-off, for no other URL', async () => {
    expect(await interpretReply(invite(), 404, { message: routeMissingMessage(projectUrl(PID, '/invitations')) })).toEqual({ kind: 'feature-off' });
    expect((await interpretReply(invite(), 404, { message: routeMissingMessage('/api/projects') })).kind).toBe('unresolved');
  });

  it('no answer at all (a network failure) is unresolved', async () => {
    apiClient.defaults.adapter = async () => { throw new AxiosError('Network Error', 'ERR_NETWORK'); };
    const op = invite();
    expect(op.interpret({ error: await op.send(captureSession()!).catch((e) => e) })).toEqual({ kind: 'unresolved' });
  });
});

describe('what revoke makes of each canonical reply', () => {
  it('a 204 with no body is done', async () => {
    expect(await interpretReply(revoke(), r.done.status, '')).toEqual({ kind: 'done', value: null });
  });

  it('a 200, a 202 or a 204 with a body is NOT the pinned success', async () => {
    for (const [status, body] of [[200, ''], [200, { ok: true }], [202, ''], [204, { x: 1 }]] as const) {
      expect((await interpretReply(revoke(), status, body)).kind).toBe('unresolved');
    }
  });

  it('Invitation not found and already accepted are refusals; the project 404 is gone; 403 and archived are refusals', async () => {
    expect(await interpretReply(revoke(), r.invitationNotFound.status, r.invitationNotFound.body)).toMatchObject({ kind: 'refused', reason: 'invitation-not-found' });
    expect(await interpretReply(revoke(), r.alreadyAccepted.status, r.alreadyAccepted.body)).toMatchObject({ kind: 'refused', reason: 'already-accepted' });
    expect(await interpretReply(revoke(), r.unavailable.status, r.unavailable.body)).toMatchObject({ kind: 'refused', reason: 'unavailable' });
    expect(await interpretReply(revoke(), r.notFound.status, r.notFound.body)).toEqual({ kind: 'gone' });
    expect(await interpretReply(revoke(), r.forbidden.status, r.forbidden.body)).toMatchObject({ kind: 'refused', reason: 'forbidden' });
    expect(await interpretReply(revoke(), r.archived.status, r.archived.body)).toMatchObject({ kind: 'refused', reason: 'archived' });
  });

  it('an invite-only answer (limit, rate limit, mail unavailable, a Member not found) is not a revoke answer at all', async () => {
    for (const body of [r.inviteLimit, r.rateLimited, r.invitationsUnavailable, { status: 404, body: { message: 'Member not found' } }]) {
      expect((await interpretReply(revoke(), body.status, body.body)).kind).toBe('unresolved');
    }
  });
});

describe('the pending list as evidence', () => {
  it('is believed only as 200 {invitations: rows of exactly the canonical keys}', () => {
    expect(asInvitationList({ status: 200, data: { invitations: [row(), row({ id: 'e'.repeat(24), email: 'bo@x.test', expired: true })] } })).toHaveLength(2);
    expect(asInvitationList({ status: 200, data: { invitations: [] } })).toEqual([]);
    expect(asInvitation(row())).toEqual(row());
  });

  it.each([
    ['another status', { status: 204, data: { invitations: [row()] } }],
    ['an extra outer key', { status: 200, data: { invitations: [row()], extra: 1 } }],
    ['no invitations key', { status: 200, data: [row()] }],
    ['invitations not an array', { status: 200, data: { invitations: {} } }],
    ['an extra key in a row', { status: 200, data: { invitations: [row({ tokenHash: 'x' })] } }],
    ['a missing key in a row', { status: 200, data: { invitations: [(({ expired, ...rest }) => rest)(row())] } }],
    ['a status that is not pending', { status: 200, data: { invitations: [row({ status: 'revoked' })] } }],
    ['expired not a boolean', { status: 200, data: { invitations: [row({ expired: 'no' })] } }],
    ['an id that is not an id', { status: 200, data: { invitations: [row({ id: 'x' })] } }],
    ['an empty address', { status: 200, data: { invitations: [row({ email: '' })] } }],
    ['a row that is not an object', { status: 200, data: { invitations: [null] } }],
    ['the same id twice', { status: 200, data: { invitations: [row(), row({ email: 'bo@x.test' })] } }],
    ['the same address twice (any spelling)', { status: 200, data: { invitations: [row(), row({ id: 'e'.repeat(24), email: 'ADA@x.test' })] } }],
  ])('%s is not believed', (_label, answer) => {
    expect(asInvitationList(answer)).toBeNull();
  });

  it('asInviteAnswer needs the address that was asked for', () => {
    expect(asInviteAnswer({ status: 201, data: { invitation: row(), delivery: 'sent' } }, 'ada@x.test')).not.toBeNull();
    expect(asInviteAnswer({ status: 201, data: { invitation: row(), delivery: 'sent' } }, 'bo@x.test')).toBeNull();
  });
});
