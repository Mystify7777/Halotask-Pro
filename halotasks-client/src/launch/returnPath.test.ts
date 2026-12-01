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
