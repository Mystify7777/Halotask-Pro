import 'fake-indexeddb/auto';
import { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apiClient, captureSession } from '../services/api';
import { inviteOp, revokeOp } from './projectInvitationOps';
import { PID, resetAuth, signIn } from './testSupport';
import type { Invitation } from './types';

// The re-reads that settle an ambiguous invite / resend / revoke, through the real client with only the network hop replayed.
// invite: evidence is a row for the NORMALIZED ADDRESS that is new or has another id or another sentAt than the list at the click;
// anything else proves nothing. revoke: the id absent from a valid list is "no longer pending".
const ID1 = 'd'.repeat(24);
const ID2 = 'e'.repeat(24);
const row = (over: Partial<Invitation> = {}): Invitation => ({
  id: ID1, email: 'ada@x.test', status: 'pending', expired: false, invitedBy: 'a'.repeat(24),
  sentAt: '2026-12-01T10:00:00.000Z', expiresAt: '2026-12-08T10:00:00.000Z', ...over,
});
const LATER = '2026-12-01T11:00:00.000Z';

let seen: InternalAxiosRequestConfig[] = [];
const replay = (status: number, data: unknown): AxiosAdapter => async (config) => {
  seen.push(config);
  const response = { data, status, statusText: '', headers: {}, config };
  if (status >= 200 && status < 300) return response;
  throw new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {}, response);
};
const listIs = (rows: unknown[]) => { apiClient.defaults.adapter = replay(200, { invitations: rows }); };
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
const session = () => captureSession()!;

describe('invite / resend: the click-time baseline', () => {
  it('is NOT idempotent: it is never offered again by itself', () => {
    expect(inviteOp(PID, 'ada@x.test', [], handlers).idempotent).toBe(false);
  });

  it('no row at the click, a row for the address now: evidence it was made (reread, with the row)', async () => {
    listIs([row()]);
    expect(await inviteOp(PID, 'ada@x.test', [], handlers).verify(session())).toEqual({ kind: 'applied', value: { via: 'reread', invitation: row() } });
  });

  it('a row at the click, the same id and the same sentAt now: proves nothing (not applied, and the write stays unresolved)', async () => {
    listIs([row()]);
    expect(await inviteOp(PID, 'ada@x.test', [row()], handlers).verify(session())).toEqual({ kind: 'not-applied' });
  });

  it('a row at the click, the same id and another sentAt now: evidence (a resend rotated it)', async () => {
    listIs([row({ sentAt: LATER })]);
    const verdict = await inviteOp(PID, 'ada@x.test', [row()], handlers).verify(session());
    expect(verdict).toEqual({ kind: 'applied', value: { via: 'reread', invitation: row({ sentAt: LATER }) } });
  });

  it('a row at the click, ANOTHER id now (revoked and sent again elsewhere): evidence', async () => {
    listIs([row({ id: ID2, sentAt: LATER })]);
    expect((await inviteOp(PID, 'ada@x.test', [row()], handlers).verify(session())).kind).toBe('applied');
  });

  it('a row at the click, ANOTHER id now with the SAME sentAt: evidence too (the id alone says it is not the row we saw)', async () => {
    listIs([row({ id: ID2 })]);
    expect((await inviteOp(PID, 'ada@x.test', [row()], handlers).verify(session())).kind).toBe('applied');
  });

  it('a row at the click that has gone, and none now: proves nothing', async () => {
    listIs([]);
    expect(await inviteOp(PID, 'ada@x.test', [row()], handlers).verify(session())).toEqual({ kind: 'not-applied' });
  });

  it('no row at the click and none now: proves nothing', async () => {
    listIs([]);
    expect(await inviteOp(PID, 'ada@x.test', [], handlers).verify(session())).toEqual({ kind: 'not-applied' });
  });

  it('a row for ANOTHER address is not evidence for this one', async () => {
    listIs([row({ email: 'bo@x.test' })]);
    expect(await inviteOp(PID, 'ada@x.test', [], handlers).verify(session())).toEqual({ kind: 'not-applied' });
  });

  it('the address is compared as the server keeps it: trimmed and lower case, for the baseline and for the re-read', async () => {
    listIs([row({ sentAt: LATER })]);
    const op = inviteOp(PID, '  ADA@X.test ', [row()], handlers); // the baseline row is found despite the spelling
    expect((await op.verify(session())).kind).toBe('applied');
    listIs([row()]);
    expect(await inviteOp(PID, '  ADA@X.test ', [row()], handlers).verify(session())).toEqual({ kind: 'not-applied' });
  });

  it('an expired row is compared like any other (a resend of an expired invitation rotates it)', async () => {
    listIs([row({ expired: false, sentAt: LATER })]);
    expect((await inviteOp(PID, 'ada@x.test', [row({ expired: true })], handlers).verify(session())).kind).toBe('applied');
  });

  it('an exact "Project not found" on the re-read is gone', async () => {
    apiClient.defaults.adapter = replay(404, { message: 'Project not found' });
    expect(await inviteOp(PID, 'ada@x.test', [], handlers).verify(session())).toEqual({ kind: 'gone' });
  });

  it.each([
    ['another status', 202, { invitations: [row()] }],
    ['an extra outer key', 200, { invitations: [row()], extra: 1 }],
    ['an extra key in a row', 200, { invitations: [{ ...row(), tokenHash: 'x' }] }],
    ['a row that is not pending', 200, { invitations: [row({ status: 'revoked' as never })] }],
    ['the same address twice', 200, { invitations: [row(), row({ id: ID2, email: 'ADA@x.test' })] }],
    ['the 409 of an archived project', 409, { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' }],
    ['the 403 of a member', 403, { code: 'FORBIDDEN', message: 'You do not have permission to do that in this project' }],
    ['another 404', 404, { message: 'Not found' }],
    ['a 500', 500, { message: 'boom' }],
  ])('an unreadable re-read (%s) is no evidence: it throws, so the write stays unresolved', async (_label, status, body) => {
    apiClient.defaults.adapter = replay(status, body);
    await expect(inviteOp(PID, 'ada@x.test', [], handlers).verify(session())).rejects.toBeTruthy();
  });

  it('a re-read with no answer at all (a network failure) throws', async () => {
    apiClient.defaults.adapter = async () => { throw new AxiosError('Network Error', 'ERR_NETWORK'); };
    await expect(inviteOp(PID, 'ada@x.test', [], handlers).verify(session())).rejects.toBeTruthy();
  });

  it('the re-read is bound to the session that wrote', async () => {
    listIs([row()]);
    await inviteOp(PID, 'ada@x.test', [], handlers).verify(session());
    expect(seen[0].headers.Authorization).toBe('Bearer t-a');
  });
});

describe('revoke: "no longer pending"', () => {
  it('is idempotent (the server repeats it harmlessly)', () => {
    expect(revokeOp(PID, ID1, handlers).idempotent).toBe(true);
  });

  it('the id absent from a valid list: applied', async () => {
    listIs([row({ id: ID2, email: 'bo@x.test' })]);
    expect(await revokeOp(PID, ID1, handlers).verify(session())).toEqual({ kind: 'applied', value: null });
    listIs([]);
    expect(await revokeOp(PID, ID1, handlers).verify(session())).toEqual({ kind: 'applied', value: null });
  });

  it('the id still in a valid list: not applied (another try is safe)', async () => {
    listIs([row()]);
    expect(await revokeOp(PID, ID1, handlers).verify(session())).toEqual({ kind: 'not-applied' });
  });

  it('"Project not found" is gone; an unreadable list is no evidence (an absent row is NEVER read from an invalid list)', async () => {
    apiClient.defaults.adapter = replay(404, { message: 'Project not found' });
    expect(await revokeOp(PID, ID1, handlers).verify(session())).toEqual({ kind: 'gone' });
    for (const [status, body] of [[200, { invitations: [], extra: 1 }], [200, []], [409, { code: 'PROJECT_ARCHIVED', message: 'This project is archived and read only' }], [500, {}]] as const) {
      apiClient.defaults.adapter = replay(status, body);
      await expect(revokeOp(PID, ID1, handlers).verify(session())).rejects.toBeTruthy();
    }
  });
});
