import { getEffectiveTimeZone } from '../utils/timeZone';

/**
 * "2 Nov" for a project's last update, in the person's own time zone (the saved preference, else the device's), with the year only
 * when it is not the current one: "2 Nov 2025". The locale is fixed so the text is the same on every machine. An unreadable date
 * gives '' (the card then shows no date rather than "Invalid Date").
 */
export function formatProjectDate(iso: string, now: number = Date.now()): string {
  const instant = new Date(iso);
  if (Number.isNaN(instant.getTime())) return '';
  const timeZone = getEffectiveTimeZone();
  const yearOf = (date: Date) => new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric' }).format(date);
  const sameYear = yearOf(instant) === yearOf(new Date(now));
  return new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(instant);
}
