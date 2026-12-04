import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  afterRegistrationPath,
  clearPendingInvitation,
  getPendingInvitation,
  hasPendingInvitation,
  lastArrivalWasMalformed,
  looksLikeInvitationToken,
  setPendingInvitation,
  takeInvitationFromAddress,
} from './pendingInvitation';

// The held invitation token: its only home is sessionStorage, and it leaves the address bar when it arrives.
const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'; // 43 characters
const OTHER = 'ZYXWVUTSRQPONMLKJIHGFEDCBAzyxwvutsrqponmlkj';

const arrive = (hash: string, path = '/invitations/accept', search = '') => {
  window.history.replaceState({ idx: 3 }, '', `${path}${search}${hash}`);
};

beforeEach(() => {
  clearPendingInvitation();
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.restoreAllMocks());

describe('the token shape', () => {
  it('matches the server (43 base64url characters)', () => {
    expect(TOKEN).toHaveLength(43);
    expect(looksLikeInvitationToken(TOKEN)).toBe(true);
    for (const bad of ['', 'short', TOKEN + 'x', TOKEN.slice(1), `${TOKEN.slice(1)}+`, `${TOKEN.slice(1)}=`, null, undefined, 7]) {
      expect(looksLikeInvitationToken(bad)).toBe(false);
    }
  });
});

describe('arriving from the e-mail link', () => {
  it('moves the token into sessionStorage and scrubs it from the address, keeping the path, query and router state', () => {
    arrive(`#token=${TOKEN}`, '/invitations/accept', '?utm=x');
    expect(takeInvitationFromAddress()).toBe('stored');
    expect(getPendingInvitation()).toBe(TOKEN);
    expect(sessionStorage.getItem('halotasks_pending_invitation')).toBe(TOKEN);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname + window.location.search).toBe('/invitations/accept?utm=x');
    expect(window.history.state).toEqual({ idx: 3 });
    expect(window.location.href).not.toContain(TOKEN);
  });

  it.each([['/dashboard'], ['/projects'], ['/login'], ['/'], ['/invitations/accept/extra']])('a token fragment on %s is not taken and the address is left alone', (path) => {
    arrive(`#token=${TOKEN}`, path);
    const before = window.location.href;
    expect(takeInvitationFromAddress()).toBe('none');
    expect(hasPendingInvitation()).toBe(false);
    expect(window.location.href).toBe(before);
    expect(sessionStorage.length).toBe(0);
  });

  it('keeps it out of localStorage', () => {
    arrive(`#token=${TOKEN}`);
    takeInvitationFromAddress();
    expect(JSON.stringify({ ...localStorage })).not.toContain(TOKEN);
    expect(Object.keys(localStorage)).toEqual([]);
  });

  it('a newer link replaces an older token', () => {
    setPendingInvitation(OTHER);
    arrive(`#token=${TOKEN}`);
    takeInvitationFromAddress();
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it.each([['#token=short'], ['#token='], [`#token=${TOKEN}extra`], ['#token=a b']])(
    'a damaged fragment (%s) is scrubbed, stores nothing and is reported as damaged',
    (hash) => {
      arrive(hash);
      expect(takeInvitationFromAddress()).toBe('malformed');
      expect(getPendingInvitation()).toBeNull();
      expect(window.location.hash).toBe('');
      expect(lastArrivalWasMalformed()).toBe(true);
    },
  );

  it('a damaged link does not discard an invitation already held', () => {
    setPendingInvitation(TOKEN);
    arrive('#token=short');
    takeInvitationFromAddress();
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it.each([[''], ['#'], ['#section'], ['#other=1']])('no token fragment (%s) changes nothing and leaves the address alone', (hash) => {
    arrive(hash);
    const before = window.location.href;
    expect(takeInvitationFromAddress()).toBe('none');
    expect(window.location.href).toBe(before);
    expect(hasPendingInvitation()).toBe(false);
  });

  it('a later visit with no fragment keeps the held token (sign-in returns without one)', () => {
    arrive(`#token=${TOKEN}`);
    takeInvitationFromAddress();
    arrive('');
    expect(takeInvitationFromAddress()).toBe('none');
    expect(getPendingInvitation()).toBe(TOKEN);
  });

  it('never writes the token to the console', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
    arrive(`#token=${TOKEN}`);
    takeInvitationFromAddress();
    clearPendingInvitation();
    expect(spies.flatMap((spy) => spy.mock.calls).flat().join(' ')).not.toContain(TOKEN);
  });
});

describe('clearing', () => {
  it('removes it from sessionStorage and memory', () => {
    setPendingInvitation(TOKEN);
    clearPendingInvitation();
    expect(getPendingInvitation()).toBeNull();
    expect(sessionStorage.getItem('halotasks_pending_invitation')).toBeNull();
  });

  it('a value in sessionStorage that is not a token is not used', () => {
    sessionStorage.setItem('halotasks_pending_invitation', 'not-a-token');
    expect(getPendingInvitation()).toBeNull();
  });
});

describe('when sessionStorage is unavailable', () => {
  it('holds the token in memory for the page', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    arrive(`#token=${TOKEN}`);
    expect(takeInvitationFromAddress()).toBe('stored');
    expect(getPendingInvitation()).toBe(TOKEN);
    expect(window.location.hash).toBe('');
    clearPendingInvitation();
    expect(getPendingInvitation()).toBeNull();
  });
});

describe('after creating an account', () => {
  it('goes to the invitation first when one is held, else wherever registration went', () => {
    expect(afterRegistrationPath('/onboarding')).toBe('/onboarding');
    setPendingInvitation(TOKEN);
    expect(afterRegistrationPath('/onboarding')).toBe('/invitations/accept');
  });
});
