import { describe, expect, it } from 'vitest';
import { bucketWork, todayKey } from './myWorkBuckets';
import { day, makeWork, workId } from './testWork';

const ids = (items: { taskId: string }[]) => items.map((i) => i.taskId);

describe('the buckets are decided by the day only', () => {
  const due = [
    makeWork(1, { dueDate: day('2026-12-14') }),
    makeWork(2, { dueDate: day('2026-12-15'), dueTime: '00:00' }),
    makeWork(3, { dueDate: day('2026-12-15'), dueTime: '23:59' }),
    makeWork(4, { dueDate: day('2026-12-15') }),
    makeWork(5, { dueDate: day('2026-12-16') }),
    makeWork(6),
  ];

  it('before today is Overdue, today is Today, after is Upcoming, none is No date (server order kept)', () => {
    const b = bucketWork(due, '2026-12-15');
    expect(ids(b.overdue)).toEqual([workId(1)]);
    expect(ids(b.today)).toEqual([2, 3, 4].map(workId));
    expect(ids(b.upcoming)).toEqual([workId(5)]);
    expect(ids(b.none)).toEqual([workId(6)]);
  });

  it('a timed task due today whose time has passed STAYS in Today (no instant is built from a day and a time)', () => {
    // 2026-12-15T23:30 UTC in UTC: the 00:00 task's time is long past, the day is not over
    const now = Date.UTC(2026, 11, 15, 23, 30);
    expect(ids(bucketWork(due, todayKey(now, 'UTC')).today)).toEqual([2, 3, 4].map(workId));
  });

  it('the day turns at the viewer\'s midnight: Today becomes Overdue then, not before', () => {
    const before = Date.UTC(2026, 11, 15, 23, 59, 59);
    const after = Date.UTC(2026, 11, 16, 0, 0, 0);
    expect(ids(bucketWork(due, todayKey(before, 'UTC')).overdue)).toEqual([workId(1)]);
    expect(ids(bucketWork(due, todayKey(after, 'UTC')).overdue)).toEqual([1, 2, 3, 4].map(workId));
  });

  it('the same stored day lands by the VIEWER\'s zone, where the UTC day and the local day differ', () => {
    const task = [makeWork(1, { dueDate: day('2026-12-15') })];
    const now = Date.UTC(2026, 11, 15, 10, 0); // 12-15 in UTC, 12-16 in Kiritimati (+14), 12-14 in Pago Pago (-11)
    expect(ids(bucketWork(task, todayKey(now, 'UTC')).today)).toEqual([workId(1)]);
    expect(ids(bucketWork(task, todayKey(now, 'Pacific/Kiritimati')).overdue)).toEqual([workId(1)]);
    expect(ids(bucketWork(task, todayKey(now, 'Pacific/Pago_Pago')).upcoming)).toEqual([workId(1)]);
    expect(ids(bucketWork(task, todayKey(now, 'Asia/Calcutta')).today)).toEqual([workId(1)]);
  });

  it('nothing is dropped or duplicated', () => {
    const b = bucketWork(due, '2026-12-15');
    expect([...b.overdue, ...b.today, ...b.upcoming, ...b.none]).toHaveLength(due.length);
    expect(bucketWork([], '2026-12-15')).toEqual({ overdue: [], today: [], upcoming: [], none: [] });
  });

  it('todayKey is the viewer\'s calendar day of an instant', () => {
    expect(todayKey(Date.UTC(2026, 11, 15, 23, 30), 'UTC')).toBe('2026-12-15');
    expect(todayKey(Date.UTC(2026, 11, 15, 23, 30), 'Asia/Calcutta')).toBe('2026-12-16');
  });
});
