import { dueDayKey } from '../utils/deadline';
import { dateKeyInZone, getEffectiveTimeZone } from '../utils/timeZone';
import { type WorkItem } from './myWorkReads';

/**
 * Where each task sits (P7b, locked Q1): by the DAY only. `dueDayKey` is the stored calendar day; today is `dateKeyInZone(now, zone)`
 * for the viewer's zone. A due day before today is Overdue, the same day Today, a later day Upcoming, none No date. The day is never
 * passed through a time zone and no instant is built from a day and a time (R1): a task due today with a time that has passed stays
 * in Today until the day ends, and a time is shown as entered. Order within a bucket is the server's.
 */
export type WorkBuckets = { overdue: WorkItem[]; today: WorkItem[]; upcoming: WorkItem[]; none: WorkItem[] };

export const todayKey = (now: number = Date.now(), zone: string = getEffectiveTimeZone()): string => dateKeyInZone(now, zone);

export function bucketWork(work: readonly WorkItem[], today: string): WorkBuckets {
  const buckets: WorkBuckets = { overdue: [], today: [], upcoming: [], none: [] };
  for (const item of work) {
    const day = dueDayKey(item.dueDate);
    if (day === null) buckets.none.push(item);
    else if (day < today) buckets.overdue.push(item);
    else if (day === today) buckets.today.push(item);
    else buckets.upcoming.push(item);
  }
  return buckets;
}
