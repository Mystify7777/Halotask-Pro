import { afterEach, describe, expect, it } from 'vitest';
import { setPreferredTimeZone } from '../utils/timeZone';
import { formatActivityTime, formatProjectDate } from './projectDates';

// "Now" is pinned (2026-12-15 10:00 UTC) and the zone is set explicitly: neither the machine's clock nor its zone may matter.
const NOW = Date.UTC(2026, 11, 15, 10, 0);
afterEach(() => setPreferredTimeZone(null));

describe('formatProjectDate', () => {
  it('shows day and short month, without the year, in the current year', () => {
    setPreferredTimeZone('UTC');
    expect(formatProjectDate('2026-11-02T08:00:00.000Z', NOW)).toBe('2 Nov');
    expect(formatProjectDate('2026-01-01T00:00:00.000Z', NOW)).toBe('1 Jan');
  });

  it('adds the year when it is not the current one', () => {
    setPreferredTimeZone('UTC');
    expect(formatProjectDate('2025-11-02T08:00:00.000Z', NOW)).toBe('2 Nov 2025');
    expect(formatProjectDate('2027-02-03T08:00:00.000Z', NOW)).toBe('3 Feb 2027');
  });

  it("uses the person's time zone for the day", () => {
    const instant = '2026-11-01T23:30:00.000Z';
    setPreferredTimeZone('UTC');
    expect(formatProjectDate(instant, NOW)).toBe('1 Nov');
    setPreferredTimeZone('Asia/Kolkata');
    expect(formatProjectDate(instant, NOW)).toBe('2 Nov');
    setPreferredTimeZone('America/Los_Angeles');
    expect(formatProjectDate(instant, NOW)).toBe('1 Nov');
  });

  it('decides "this year" in that zone too: 31 Dec in one zone is already next year in another', () => {
    const instant = '2026-12-31T20:00:00.000Z';
    setPreferredTimeZone('UTC');
    expect(formatProjectDate(instant, NOW)).toBe('31 Dec');
    setPreferredTimeZone('Asia/Kolkata');
    expect(formatProjectDate(instant, NOW)).toBe('1 Jan 2027');
  });

  it('gives an empty string for an unreadable date', () => {
    expect(formatProjectDate('', NOW)).toBe('');
    expect(formatProjectDate('not a date', NOW)).toBe('');
  });
});

describe('formatActivityTime', () => {
  it('shows day, month and the 24-hour time in the person\'s zone, with the year only when it is not the current one', () => {
    setPreferredTimeZone('UTC');
    expect(formatActivityTime('2026-11-02T08:05:00.000Z', NOW)).toBe('2 Nov, 08:05');
    expect(formatActivityTime('2025-11-02T18:30:00.000Z', NOW)).toBe('2 Nov 2025, 18:30');
    setPreferredTimeZone('Asia/Kolkata');
    expect(formatActivityTime('2026-11-01T23:30:00.000Z', NOW)).toBe('2 Nov, 05:00');
  });

  it('gives nothing for an unreadable date', () => {
    expect(formatActivityTime('not a date', NOW)).toBe('');
  });
});
