import { describe, expect, it } from 'vitest';
import { returnPathFrom } from './returnPath';

const from = (value: unknown) => returnPathFrom({ from: value });

describe('returnPathFrom', () => {
  it.each([
    ['/dashboard', '/dashboard'],
    ['/onboarding', '/onboarding'],
    ['/dashboard/settings', '/dashboard/settings'],
    ['/dashboard/settings/', '/dashboard/settings'],
    ['/dashboard/insights?range=30#week', '/dashboard/insights?range=30#week'],
    // A query or fragment that mentions another site is only data on an allowed page.
    ['/dashboard?next=https://evil.test', '/dashboard?next=https://evil.test'],
    ['/dashboard#//evil.test', '/dashboard#//evil.test'],
    // Dot segments are resolved before the allow-list is consulted.
    ['/dashboard/insights/../settings', '/dashboard/settings'],
    ['/projects', '/projects'],
    ['/invitations/accept', '/invitations/accept'],
    // Only the path: the invitation lives in session storage, and a token must never ride along in an address or state.
    ['/invitations/accept#token=abc', '/invitations/accept'],
    ['/invitations/accept?x=1#token=abc', '/invitations/accept'],
    ['/projects/', '/projects'],
    [`/projects/${'a1'.repeat(12)}`, `/projects/${'a1'.repeat(12)}`],
    [`/projects/${'A1'.repeat(12)}/members?x=1#top`, `/projects/${'A1'.repeat(12)}/members?x=1#top`],
  ])('allows %j', (value, expected) => {
    expect(from(value)).toBe(expected);
  });

  it.each([
    'https://evil.test/dashboard',
    'http://app.invalid/dashboard/settings',
    '//evil.test/dashboard',
    // Another origin is refused even when its path is an allowed page other than the fallback.
    '//evil.test/dashboard/settings',
    '///evil.test',
    '//app.invalid@evil.test/dashboard',
    '/\\evil.test/dashboard',
    '\\\\evil.test',
    '/\t/evil.test/dashboard',
    '/\n/evil.test',
    '//[',
    'javascript:alert(1)',
    'dashboard/settings',
    ' /dashboard/settings',
    '',
    '/',
    '/home',
    '/login',
    '/register',
    '/dashboard/unknown',
    // Projects: only the list, one project by id and its members. Never another shape or a project action.
    '/invitations',
    '/invitations/accept/extra',
    '/invitations/preview',
    '/projects/new',
    '/projects/abc',
    `/projects/${'a'.repeat(23)}`,
    `/projects/${'a'.repeat(25)}`,
    `/projects/${'g'.repeat(24)}`,
    `/projects/${'a'.repeat(24)}/invitations`,
    `/projects/${'a'.repeat(24)}/members/extra`,
    `/projects/${'a'.repeat(24)}/../../login`,
    '/projects/../login',
    '/projectsx',
    '//evil.test/projects',
    '/dashboard/settings/extra',
    '/dashboard/../login',
    '/dashboard/%2e%2e/login',
    '/dashboard%2Fsettings',
    '/Dashboard/Settings',
    '/dashboardx',
  ])('falls back to the dashboard for %j', (value) => {
    expect(from(value)).toBe('/dashboard');
  });

  it.each([undefined, null, 'text', 5, {}, { from: 5 }, { from: null }, { from: ['/dashboard/settings'] }, { from: { pathname: '/dashboard/settings' } }])(
    'falls back for the state %j',
    (state) => {
      expect(returnPathFrom(state)).toBe('/dashboard');
    },
  );
});
