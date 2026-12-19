import { beforeEach, describe, expect, it, vi } from 'vitest';

// P8b: the notification ledger, claim, recheck, cap, settlement and triggers (services/projectNotifications.ts) against strict
// in-memory models that emulate ONLY the operations the code is expected to issue (anything else throws). Push delivery and the
// read helpers are replaced by controllable stand-ins here; tests/pushDelivery.test.ts covers the sender itself.
// What this CANNOT prove (unique indexes, atomic claims and counters under real concurrency): tests/projectNotifications.realmongo.test.ts (CI only).

type Row = Record<string, any>;

const h = vi.hoisted(() => {
  const db = {
    notifications: [] as Row[],
    counters: [] as Row[],
    activity: [] as Row[],
    projects: new Map<string, Row>(),
    users: new Map<string, Row>(),
    calls: [] as string[],
  };
  const faults = {
    /** Make the next upsert of a notification throw a duplicate key (another worker created it first). */
    duplicateOnUpsert: 0,
    claim: false,
    settleThrowsOnce: false,
    counterCreateRace: false,
    updateMany: false,
  };
  const sim = {
    ownedSubscriptions: null as null | ((userId: string) => Promise<Row[]>),
    sendToSubscriptions: null as null | ((userId: string, subscriptions: Row[], payload: string) => Promise<string[]>),
    findAssignment: null as null | ((projectId: string, taskId: string, userId: string) => Promise<Row | null>),
    activeMemberIds: null as null | ((projectId: string) => Promise<Set<string>>),
    readTask: null as null | ((ctx: { projectId: string }, taskId: string) => Promise<Row | null>),
    vapid: true,
  };
  return { db, faults, sim };
});

const { db, faults, sim } = h;

const sameValue = (a: unknown, b: unknown) => (a instanceof Date || b instanceof Date ? new Date(a as Date).getTime() === new Date(b as Date).getTime() : String(a) === String(b));
function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return (cond as Row[]).some((alternative) => matches(row, alternative));
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date) && Object.keys(cond).some((k) => k.startsWith('$'))) {
      return Object.entries(cond as Row).every(([op, operand]) => {
        const a = value instanceof Date ? value.getTime() : value;
        const b = operand instanceof Date ? operand.getTime() : operand;
        if (op === '$gte') return a >= b;
        if (op === '$lt') return a < b;
        if (op === '$lte') return a <= b;
        throw new Error(`unexpected operator ${op}`);
      });
    }
    return sameValue(value, cond);
  });
}
const chain = <T,>(run: (state: { sort: Row | null; limit: number | null }) => T) => {
  const state = { sort: null as Row | null, limit: null as number | null };
  const q = {
    select: () => q,
    sort: (s: Row) => ((state.sort = s), q),
    limit: (n: number) => ((state.limit = n), q),
    lean: async () => {
      await Promise.resolve();
      return run(state);
    },
  };
  return q;
};
const order = (rows: Row[], sort: Row | null) =>
  sort
    ? [...rows].sort((a, b) => {
        for (const [key, dir] of Object.entries(sort)) {
          const x = a[key] instanceof Date ? a[key].getTime() : a[key];
          const y = b[key] instanceof Date ? b[key].getTime() : b[key];
          if (x < y) return -1 * (dir as number);
          if (x > y) return 1 * (dir as number);
        }
        return 0;
      })
    : rows;

let idCounter = 0;
const nextId = () => `n${String((idCounter += 1)).padStart(23, '0')}`;

vi.mock('../src/models/ProjectNotification.model', () => ({
  notificationExpiry: (now: Date) => new Date(now.getTime() + 30 * 86_400_000),
  default: {
    updateOne: async (filter: Row, update: Row, options: Row = {}) => {
      await Promise.resolve();
      db.calls.push('notification.updateOne');
      if (options.upsert) {
        if (Object.keys(update).join() !== '$setOnInsert') throw new Error('unexpected upsert update');
        if (faults.duplicateOnUpsert > 0) {
          faults.duplicateOnUpsert -= 1;
          throw Object.assign(new Error('E11000'), { code: 11000 });
        }
        const existing = db.notifications.find((row) => matches(row, filter));
        if (existing) return { upsertedCount: 0, matchedCount: 1, modifiedCount: 0 };
        db.notifications.push({ _id: nextId(), ...filter, ...update.$setOnInsert });
        return { upsertedCount: 1, matchedCount: 0, modifiedCount: 0 };
      }
      // settle: only while still claimed
      const keys = Object.keys(update).join();
      if (keys !== '$set' && keys !== '$set,$unset') throw new Error('unexpected update');
      if (faults.settleThrowsOnce) {
        faults.settleThrowsOnce = false;
        throw new Error('database down while settling');
      }
      const row = db.notifications.find((r) => matches(r, filter));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      Object.assign(row, update.$set);
      for (const key of Object.keys(update.$unset ?? {})) delete row[key];
      return { matchedCount: 1, modifiedCount: 1 };
    },
    updateMany: async (filter: Row, update: Row) => {
      await Promise.resolve();
      db.calls.push('notification.updateMany');
      if (faults.updateMany) throw new Error('database down during housekeeping');
      const rows = db.notifications.filter((row) => matches(row, filter));
      for (const row of rows) Object.assign(row, update.$set);
      return { matchedCount: rows.length, modifiedCount: rows.length };
    },
    findOneAndUpdate: (filter: Row, update: Row, options: Row) =>
      chain(() => {
        db.calls.push('notification.claim');
        if (options.returnDocument !== 'after' || Object.keys(update).join() !== '$set') throw new Error('unexpected claim');
        if (faults.claim) throw new Error('database down while claiming');
        const row = db.notifications.find((r) => matches(r, filter));
        if (!row) return null;
        Object.assign(row, update.$set);
        return { ...row };
      }),
    find: (filter: Row) =>
      chain(({ sort, limit }) => {
        db.calls.push('notification.find');
        return order(db.notifications.filter((row) => matches(row, filter)), sort).slice(0, limit ?? undefined).map((row) => ({ ...row }));
      }),
  },
}));

vi.mock('../src/models/NotificationCounter.model', () => ({
  counterExpiry: (bucket: Date) => new Date(bucket.getTime() + 2 * 86_400_000),
  default: {
    findOneAndUpdate: (filter: Row, update: Row, options: Row) =>
      chain(() => {
        db.calls.push('counter.increment');
        if (JSON.stringify(update) !== '{"$inc":{"count":1}}' || options.returnDocument !== 'after' || options.upsert) throw new Error('unexpected counter update');
        const row = db.counters.find((r) => matches(r, filter));
        if (!row) return null;
        row.count += 1;
        return { ...row };
      }),
    create: async (doc: Row) => {
      await Promise.resolve();
      db.calls.push('counter.create');
      if (faults.counterCreateRace) {
        // another worker creates the bucket first, with room still left
        faults.counterCreateRace = false;
        db.counters.push({ userId: doc.userId, bucket: doc.bucket, count: 1, expireAt: doc.expireAt });
        throw Object.assign(new Error('E11000'), { code: 11000 });
      }
      if (db.counters.some((r) => matches(r, { userId: doc.userId, bucket: doc.bucket }))) throw Object.assign(new Error('E11000'), { code: 11000 });
      db.counters.push({ ...doc });
      return doc;
    },
  },
}));

vi.mock('../src/models/ProjectActivity.model', () => ({
  default: {
    find: (filter: Row) =>
      chain(({ sort, limit }) => {
        db.calls.push('activity.find');
        return order(db.activity.filter((row) => matches(row, filter)), sort).slice(0, limit ?? undefined).map((row) => ({ ...row }));
      }),
    findOne: (filter: Row) =>
      chain(() => {
        db.calls.push('activity.findOne');
        const row = db.activity.find((r) => matches(r, filter));
        return row ? { ...row } : null;
      }),
  },
}));
vi.mock('../src/models/Project.model', () => ({
  default: { findOne: (filter: Row) => chain(() => ((db.projects.get(String(filter._id)) as Row | undefined) ?? null)) },
}));
vi.mock('../src/models/User.model', () => ({
  default: { findById: (id: string) => chain(() => ((db.users.get(id) as Row | undefined) ?? null)) },
}));
vi.mock('../src/services/projectAssignmentReads', () => ({
  findAssignment: (...args: [string, string, string]) => (sim.findAssignment as NonNullable<typeof sim.findAssignment>)(...args),
  activeMemberIds: (projectId: string) => (sim.activeMemberIds as NonNullable<typeof sim.activeMemberIds>)(projectId),
}));
vi.mock('../src/services/projectTasks', () => ({
  readTask: (ctx: { projectId: string }, taskId: string) => (sim.readTask as NonNullable<typeof sim.readTask>)(ctx, taskId),
}));
vi.mock('../src/services/pushDelivery', () => ({
  vapidConfigured: () => sim.vapid,
  ownedSubscriptions: (userId: string) => (sim.ownedSubscriptions as NonNullable<typeof sim.ownedSubscriptions>)(userId),
  sendToSubscriptions: (userId: string, subscriptions: Row[], payload: string) => (sim.sendToSubscriptions as NonNullable<typeof sim.sendToSubscriptions>)(userId, subscriptions, payload),
}));

import { NOTIFY_WINDOW_MS, PUSH_CAP_PER_HOUR, NOTIFICATION_LEASE_MS, MATERIALIZE_PAGE, MAX_LOOKUP_ATTEMPTS } from '../src/config/projectNotifications';
import * as service from '../src/services/projectNotifications';

// -- fixtures ---------------------------------------------------------------------------------------------------------------

const NOW = new Date('2026-12-18T10:00:00.000Z');
const P = 'p0000000000000000000000a';
const T = 't0000000000000000000000a';
const ACTOR = 'u0000000000000000000000a';
const ME = 'u0000000000000000000000b';
const MIN = 60_000;

const sends: { userId: string; payload: Record<string, any>; raw: string; count: number }[] = [];
let outcomes: string[] = ['accepted'];
let assignment: Row | null;
let task: Row | null;
let members: Set<string>;

const addEntry = (extra: Row = {}): Row => {
  const entry: Row = { _id: nextId(), eventId: `e${String(db.activity.length + 1).padStart(23, '0')}`, type: 'task.assigned', projectId: P, taskId: T, actorId: ACTOR, actorName: 'Ada', targetUserId: ME, at: new Date(NOW.getTime() - 5 * MIN), ...extra };
  db.activity.push(entry);
  return entry;
};
const rows = () => db.notifications;
const only = () => {
  expect(rows()).toHaveLength(1);
  return rows()[0];
};
const run = (options: Parameters<typeof service.runNotificationPass>[0] = {}) => service.runNotificationPass(options);
/** The assignment row as it stands for `entry`: assigned by exactly that event. */
const assignedBy = (entry: Row) => {
  assignment = { userId: ME, removedAt: null, status: 'todo', assignedEventId: entry.eventId };
};

beforeEach(() => {
  db.notifications.length = 0;
  db.counters.length = 0;
  db.activity.length = 0;
  db.projects.clear();
  db.users.clear();
  db.calls.length = 0;
  sends.length = 0;
  Object.assign(faults, { duplicateOnUpsert: 0, claim: false, settleThrowsOnce: false, counterCreateRace: false, updateMany: false });
  outcomes = ['accepted'];
  sim.vapid = true;
  assignment = null;
  task = { _id: T, title: 'Write the report', status: 'open', deletedAt: null };
  members = new Set([ME, ACTOR]);
  db.projects.set(P, { _id: P, name: 'Apollo', status: 'active' });
  db.users.set(ME, { _id: ME, projectNotifications: { push: true } });
  vi.spyOn(service.notificationClock, 'clock').mockReturnValue(NOW);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  sim.findAssignment = async () => (assignment ? { ...assignment } : null);
  sim.activeMemberIds = async () => new Set(members);
  sim.readTask = async () => (task ? { ...task } : null);
  sim.ownedSubscriptions = async () => [{ endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } }];
  sim.sendToSubscriptions = async (userId, subscriptions, payload) => {
    sends.push({ userId, payload: JSON.parse(payload), raw: payload, count: subscriptions.length });
    return outcomes.slice(0, Math.max(subscriptions.length, outcomes.length));
  };
});

// -- materialization --------------------------------------------------------------------------------------------------------

describe('materialization from durable activity entries', () => {
  it('creates one pending-then-delivered row per assignment event, for the TARGET, from the entry alone', async () => {
    const entry = addEntry();
    assignedBy(entry);
    const summary = await run();
    expect(summary).toMatchObject({ enabled: true, materialized: 1, sent: 1, complete: true });
    expect(only()).toMatchObject({ userId: ME, eventId: entry.eventId, channel: 'push', state: 'sent', actorId: ACTOR, projectId: P, taskId: T });
  });

  it('holds ids, state and times only: no title, no names, no endpoint, no provider text', async () => {
    assignedBy(addEntry());
    await run();
    expect(Object.keys(only()).sort()).toEqual(['_id', 'actorId', 'channel', 'claimedAt', 'eventAt', 'eventId', 'expireAt', 'leaseUntil', 'projectId', 'settledAt', 'state', 'taskId', 'userId']);
    expect(JSON.stringify(only())).not.toMatch(/Write the report|Apollo|Ada|push\.example/);
  });

  it('a repeated, overlapping or concurrent pass still yields ONE row and ONE delivery', async () => {
    assignedBy(addEntry());
    await Promise.all([run(), run(), run(), run(), run()]);
    await run();
    expect(rows()).toHaveLength(1);
    expect(sends).toHaveLength(1);
    expect(only().state).toBe('sent');
  });

  it('a duplicate key on the upsert (another worker created the row first) is "already materialized", not an error', async () => {
    assignedBy(addEntry());
    faults.duplicateOnUpsert = 1;
    const summary = await run();
    expect(summary.errors).toBe(0);
    expect(summary.materialized).toBe(0);
    // the next pass creates it, once
    await run();
    expect(rows()).toHaveLength(1);
  });

  it('self-assignment is not notified: no row at all', async () => {
    addEntry({ targetUserId: ACTOR });
    const summary = await run();
    expect(rows()).toEqual([]);
    expect(summary.materialized).toBe(0);
    expect(sends).toEqual([]);
  });

  it('only task.assigned entries are read: other activity never notifies', async () => {
    for (const type of ['task.unassigned', 'assignment.status', 'task.closed', 'task.reopened', 'task.edited', 'task.created']) addEntry({ type });
    await run();
    expect(rows()).toEqual([]);
  });

  it('an entry older than the window is not materialized; the boundary is the window itself', async () => {
    const old = addEntry({ at: new Date(NOW.getTime() - NOTIFY_WINDOW_MS - 1) });
    const edge = addEntry({ at: new Date(NOW.getTime() - NOTIFY_WINDOW_MS) });
    assignedBy(edge);
    await run();
    expect(rows().map((r) => r.eventId)).toEqual([edge.eventId]);
    expect(rows().some((r) => r.eventId === old.eventId)).toBe(false);
  });

  it('a crash between projection and materialization loses nothing: the next pass finds the entry and notifies', async () => {
    const entry = addEntry({ at: new Date(NOW.getTime() - 5 * 60 * MIN) });
    assignedBy(entry);
    expect(rows()).toEqual([]); // the detached call never ran
    await run();
    expect(only().state).toBe('sent');
  });

  it('pages through the window: more entries than one page are all materialized', async () => {
    const total = MATERIALIZE_PAGE * 2 + 50;
    for (let i = 0; i < total; i += 1) addEntry({ targetUserId: `u${String(i).padStart(23, '0')}`, at: new Date(NOW.getTime() - (i % 7) * MIN - MIN) });
    const summary = await service.materialize({}, NOW, Date.now() + 60_000);
    expect(summary).toEqual({ created: total, complete: true });
    expect(rows()).toHaveLength(total);
  });

  it('entries that share one timestamp are never skipped at a page boundary', async () => {
    const at = new Date(NOW.getTime() - MIN);
    const total = MATERIALIZE_PAGE + 30;
    for (let i = 0; i < total; i += 1) addEntry({ targetUserId: `u${String(i).padStart(23, '0')}`, at });
    const summary = await service.materialize({}, NOW, Date.now() + 60_000);
    expect(summary.created).toBe(total);
  });

  it('stops at its time budget and says so; the next run continues', async () => {
    for (let i = 0; i < 3; i += 1) addEntry({ targetUserId: `u${String(i).padStart(23, '0')}` });
    const summary = await service.materialize({}, NOW, Date.now() - 1);
    expect(summary).toEqual({ created: 0, complete: false });
    expect((await service.materialize({}, NOW, Date.now() + 60_000)).created).toBe(3);
  });

  it('a scoped pass reads only that task and target', async () => {
    const mine = addEntry();
    addEntry({ taskId: 't0000000000000000000000b' });
    addEntry({ targetUserId: 'u0000000000000000000000c' });
    assignedBy(mine);
    await run({ scope: { projectId: P, taskId: T, targetUserId: ME }, housekeeping: false });
    expect(rows().map((r) => r.eventId)).toEqual([mine.eventId]);
  });
});

// -- the send-time recheck --------------------------------------------------------------------------------------------------

describe('send-time recheck: every term is read at delivery time and a miss settles `skipped` with its code', () => {
  const cases: [string, () => void, string][] = [
    ['the assignment was removed', () => (assignment = { ...assignment!, removedAt: new Date() }), 'unassigned'],
    ['there is no assignment row', () => (assignment = null), 'unassigned'],
    ['the assignee already marked it done', () => (assignment = { ...assignment!, status: 'done' }), 'done'],
    ['a later event assigned it again (the E1/E2 case)', () => (assignment = { ...assignment!, assignedEventId: 'someotherevent' }), 'superseded'],
    ['the assignment predates assignedEventId', () => (assignment = { ...assignment!, assignedEventId: undefined }), 'superseded'],
    ['the task was deleted', () => (task = { ...task!, deletedAt: new Date() }), 'task_gone'],
    ['the task no longer exists', () => (task = null), 'task_gone'],
    ['the task was closed', () => (task = { ...task!, status: 'closed' }), 'task_closed'],
    ['the project was archived', () => db.projects.set(P, { _id: P, name: 'Apollo', status: 'archived' }), 'project_archived'],
    ['the project does not exist', () => db.projects.delete(P), 'project_archived'],
    ['the recipient left the project', () => members.delete(ME), 'not_a_member'],
    ['the recipient switched the preference off', () => db.users.set(ME, { _id: ME, projectNotifications: { push: false } }), 'preference_off'],
    ['the preference was never set (default off)', () => db.users.set(ME, { _id: ME }), 'preference_off'],
    ['the account no longer exists', () => db.users.delete(ME), 'preference_off'],
    ['the recipient has no endpoint they own', () => (sim.ownedSubscriptions = async () => []), 'no_endpoint'],
  ];

  it.each(cases)('%s -> skipped (%s)', async (_name, change, code) => {
    const entry = addEntry();
    assignedBy(entry);
    change();
    await run();
    expect(only()).toMatchObject({ state: 'skipped', code });
    expect(sends).toEqual([]);
    expect(db.counters).toEqual([]); // a skipped row spends no push budget
  });

  it('a row whose recipient is the actor (never produced by the materializer) is still refused', async () => {
    rows().push({ _id: nextId(), userId: ACTOR, eventId: 'selfevent', channel: 'push', projectId: P, taskId: T, actorId: ACTOR, eventAt: new Date(NOW.getTime() - MIN), state: 'pending' });
    await run();
    expect(only()).toMatchObject({ state: 'skipped', code: 'self' });
  });

  it('assigned, removed and assigned again before delivery: only the SECOND event is delivered', async () => {
    const first = addEntry({ at: new Date(NOW.getTime() - 30 * MIN) });
    const second = addEntry({ at: new Date(NOW.getTime() - 5 * MIN) });
    assignedBy(second); // the revive overwrote assignedEventId
    await run();
    const byEvent = Object.fromEntries(rows().map((r) => [r.eventId, r]));
    expect(byEvent[first.eventId]).toMatchObject({ state: 'skipped', code: 'superseded' });
    expect(byEvent[second.eventId]).toMatchObject({ state: 'sent' });
    expect(sends).toHaveLength(1);
  });

  it('the recheck runs only after the claim: a row somebody else holds is not even read', async () => {
    const entry = addEntry();
    assignedBy(entry);
    await service.materialize({}, NOW, Date.now() + 60_000);
    Object.assign(only(), { state: 'claimed' });
    const read = vi.spyOn(sim, 'findAssignment' as never);
    expect(await service.deliver({ ...only(), state: 'pending' }, NOW)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});

// -- the push content -------------------------------------------------------------------------------------------------------

describe('the push content (Q4, Q5)', () => {
  it('title, body, tag and same-origin path', async () => {
    const entry = addEntry();
    assignedBy(entry);
    await run();
    expect(sends[0].payload).toEqual({ title: 'Assigned to you', body: 'Ada assigned you "Write the report" in Apollo', tag: `halotask-assigned-${T}`, url: `/projects/${P}/tasks`, renotify: true });
  });

  it('goes only to the recipient the event names', async () => {
    assignedBy(addEntry());
    await run();
    expect(sends.map((s) => s.userId)).toEqual([ME]);
  });

  it('names written by other members are flattened to one line, stripped of control and bidi characters, and cut', async () => {
    const entry = addEntry({ actorName: 'Eve\n\u202Egnp.exe\u0000 \t Mallory' });
    assignedBy(entry);
    task = { ...task!, title: `Line one\r\nLine two ${'x'.repeat(300)}` };
    db.projects.set(P, { _id: P, name: 'Pro\u200Bject\nName', status: 'active' });
    await run();
    const { body } = sends[0].payload;
    expect(body).not.toMatch(/[\u0000-\u001f\u007f\u202e\u200b]/);
    expect(body.startsWith('Eve gnp.exe Mallory assigned you "Line one Line two x')).toBe(true);
    expect(body).toContain('in Project Name');
    expect(Array.from(body.split('"')[1]).length).toBeLessThanOrEqual(100);
    expect(body.length).toBeLessThanOrEqual(500);
  });

  it('a missing or blank name falls back to a plain word instead of an empty string', async () => {
    const entry = addEntry({ actorName: '   ' });
    assignedBy(entry);
    task = { ...task!, title: '' };
    db.projects.set(P, { _id: P, name: '', status: 'active' });
    await run();
    expect(sends[0].payload.body).toBe('Someone assigned you "a task" in a project');
  });

  it('the serialised payload is within the Web Push byte limit even with multi-byte names', async () => {
    const entry = addEntry({ actorName: '😀'.repeat(200) });
    assignedBy(entry);
    task = { ...task!, title: '😀'.repeat(300) };
    db.projects.set(P, { _id: P, name: '😀'.repeat(300), status: 'active' });
    await run();
    expect(Buffer.byteLength(sends[0].raw, 'utf8')).toBeLessThanOrEqual(3993);
  });
});

// -- settlement -------------------------------------------------------------------------------------------------------------

describe('settlement: every settled state is terminal and nothing is ever retried', () => {
  const settled: [string, string[], string, string | undefined][] = [
    ['accepted', ['accepted'], 'sent', undefined],
    ['mixed accept and reject across endpoints', ['gone', 'accepted', 'rejected'], 'sent', undefined],
    ['mixed accept and ambiguous', ['ambiguous', 'accepted'], 'sent', undefined],
    ['all gone (404/410)', ['gone', 'gone'], 'failed', 'all_gone'],
    ['all rejected (401/403)', ['rejected'], 'failed', 'rejected'],
    ['gone and rejected', ['gone', 'rejected'], 'failed', 'rejected'],
    ['ambiguous (5xx, 429, timeout, reset)', ['ambiguous'], 'unknown', 'ambiguous'],
    ['ambiguous with a definite rejection', ['rejected', 'ambiguous'], 'unknown', 'ambiguous'],
  ];

  it.each(settled)('%s -> %s', async (_name, result, state, code) => {
    const entry = addEntry();
    assignedBy(entry);
    outcomes = result;
    sim.ownedSubscriptions = async () => result.map((_, i) => ({ endpoint: `https://push.example/${i}`, keys: { p256dh: 'k', auth: 'a' } }));
    await run();
    expect(only().state).toBe(state);
    expect(only().code).toBe(code);

    // terminal: no later pass, trigger or repeated call sends again or leaves the state
    const attempts = sends.length;
    await run();
    await run({ scope: { projectId: P, taskId: T, targetUserId: ME } });
    expect(await service.deliver({ ...only(), state: 'pending' }, NOW)).toBeNull(); // not claimable: the stored state is not pending
    expect(sends).toHaveLength(attempts);
    expect(only().state).toBe(state);
  });

  it('one reservation per delivery attempt, whatever the number of endpoints', async () => {
    assignedBy(addEntry());
    sim.ownedSubscriptions = async () => [1, 2, 3].map((i) => ({ endpoint: `https://push.example/${i}`, keys: { p256dh: 'k', auth: 'a' } }));
    outcomes = ['accepted', 'accepted', 'accepted'];
    await run();
    expect(db.counters[0].count).toBe(1);
    expect(sends[0].count).toBe(3);
  });

  it('a send machinery failure settles `unknown`: whether anything was accepted cannot be known', async () => {
    assignedBy(addEntry());
    sim.sendToSubscriptions = async () => {
      throw new Error('boom');
    };
    await run();
    expect(only()).toMatchObject({ state: 'unknown', code: 'send_error' });
  });

  const lookupFailures = [
    ['assignment lookup', () => (sim.findAssignment = async () => { throw new Error('db'); })],
    ['task lookup', () => (sim.readTask = async () => { throw new Error('db'); })],
    ['membership lookup', () => (sim.activeMemberIds = async () => { throw new Error('db'); })],
    ['ownership lookup (fail closed)', () => (sim.ownedSubscriptions = async () => { throw new Error('db'); })],
  ] as const;
  const heal = () => {
    sim.findAssignment = async () => (assignment ? { ...assignment } : null);
    sim.readTask = async () => (task ? { ...task } : null);
    sim.activeMemberIds = async () => new Set(members);
    sim.ownedSubscriptions = async () => [{ endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } }];
  };

  it('a lookup that fails BEFORE the send goes back to pending (nothing was sent) and is delivered by a later pass once the fault clears', async () => {
    for (const [name, fail] of lookupFailures) {
      db.notifications.length = 0;
      db.activity.length = 0;
      sends.length = 0;
      assignedBy(addEntry());
      fail();
      await run();
      expect([name, only().state, only().attempts, only().claimedAt, only().leaseUntil, sends.length]).toEqual([name, 'pending', 1, undefined, undefined, 0]);
      await run(); // fault still there: attempt 2
      expect([name, only().state, only().attempts]).toEqual([name, 'pending', 2]);
      heal();
      await run();
      expect([name, only().state, sends.length]).toEqual([name, 'sent', 1]);
      await run();
      expect(sends).toHaveLength(1); // and never twice
    }
  });

  it('within ONE pass a failing row is tried once (no hot loop), and the retry waits for the next trigger', async () => {
    assignedBy(addEntry());
    let calls = 0;
    sim.findAssignment = async () => {
      calls += 1;
      throw new Error('db');
    };
    await run();
    expect(calls).toBe(1);
    expect(only().attempts).toBe(1);
  });

  it('a PERSISTENT pre-send failure is bounded: after MAX_LOOKUP_ATTEMPTS it settles skipped/lookup_failed and stays there', async () => {
    assignedBy(addEntry());
    sim.ownedSubscriptions = async () => {
      throw new Error('db');
    };
    for (let i = 0; i < MAX_LOOKUP_ATTEMPTS - 1; i += 1) {
      await run();
      expect(only().state).toBe('pending');
    }
    await run();
    expect(only()).toMatchObject({ state: 'skipped', code: 'lookup_failed' });
    heal();
    await run();
    expect(only()).toMatchObject({ state: 'skipped', code: 'lookup_failed' });
    expect(sends).toEqual([]);
  });

  it('a failure AFTER the send may have started is never retried (unknown stays terminal)', async () => {
    assignedBy(addEntry());
    sim.sendToSubscriptions = async () => {
      throw new Error('boom');
    };
    await run();
    sim.sendToSubscriptions = async () => ['accepted'];
    await run();
    await run();
    expect(only()).toMatchObject({ state: 'unknown', code: 'send_error' });
  });

  it('a release never reverts a row that is no longer claimed (housekeeping settled it unknown during the failing lookup)', async () => {
    assignedBy(addEntry());
    sim.findAssignment = async () => {
      Object.assign(db.notifications[0], { state: 'unknown', code: 'lease_expired' });
      throw new Error('db');
    };
    await run();
    expect(only()).toMatchObject({ state: 'unknown', code: 'lease_expired' });
    expect(only().attempts).toBeUndefined();
  });

  it('if the release write itself fails nothing throws out of the pass: the row stays claimed and the lease settles it unknown', async () => {
    assignedBy(addEntry());
    sim.findAssignment = async () => {
      faults.settleThrowsOnce = true; // the next ledger write (the release) fails
      throw new Error('db');
    };
    const summary = await run();
    expect(summary.errors).toBe(0);
    expect(only().state).toBe('claimed');
    heal();
    vi.spyOn(service.notificationClock, 'clock').mockReturnValue(new Date(NOW.getTime() + NOTIFICATION_LEASE_MS + 1));
    await run();
    expect(only()).toMatchObject({ state: 'unknown', code: 'lease_expired' });
    expect(sends).toEqual([]);
  });

  it('a retried row whose assignment changed meanwhile is rechecked and skipped, not sent', async () => {
    assignedBy(addEntry());
    sim.findAssignment = async () => {
      throw new Error('db');
    };
    await run();
    heal();
    assignment = { ...assignment, assignedEventId: 'a-newer-event' } as typeof assignment;
    await run();
    expect(only()).toMatchObject({ state: 'skipped', code: 'superseded' });
    expect(sends).toEqual([]);
  });

  it('a crash after the push service accepted and before `sent` was recorded settles `unknown` once the lease ends, and is never sent again', async () => {
    assignedBy(addEntry());
    faults.settleThrowsOnce = true;
    const summary = await run();
    expect(summary.errors).toBe(1);
    expect(sends).toHaveLength(1);
    expect(only().state).toBe('claimed'); // the worker "died" here
    const later = new Date(NOW.getTime() + NOTIFICATION_LEASE_MS + 1);
    vi.spyOn(service.notificationClock, 'clock').mockReturnValue(later);
    await run();
    expect(only()).toMatchObject({ state: 'unknown', code: 'lease_expired' });
    await run();
    expect(sends).toHaveLength(1);
  });
});

// -- claims, leases, expiry -------------------------------------------------------------------------------------------------

describe('claims, leases and expiry', () => {
  it('two workers on one pending row: exactly one claims and sends', async () => {
    assignedBy(addEntry());
    await service.materialize({}, NOW, Date.now() + 60_000);
    const pending = { ...only() };
    const results = await Promise.all([service.deliver(pending, NOW), service.deliver(pending, NOW), service.deliver(pending, NOW)]);
    expect(results.filter((r) => r !== null)).toEqual(['sent']);
    expect(sends).toHaveLength(1);
  });

  it('a claim inside its lease is left alone; one past its lease becomes `unknown` and is never sent', async () => {
    assignedBy(addEntry());
    await service.materialize({}, NOW, Date.now() + 60_000);
    Object.assign(only(), { state: 'claimed', claimedAt: NOW, leaseUntil: new Date(NOW.getTime() + NOTIFICATION_LEASE_MS) });
    await run();
    expect(only().state).toBe('claimed');
    vi.spyOn(service.notificationClock, 'clock').mockReturnValue(new Date(NOW.getTime() + NOTIFICATION_LEASE_MS + 1));
    await run();
    expect(only()).toMatchObject({ state: 'unknown', code: 'lease_expired' });
    expect(sends).toEqual([]);
  });

  it('a settle only changes a row that is still `claimed`: a lease that already expired stays `unknown`', async () => {
    assignedBy(addEntry());
    await service.materialize({}, NOW, Date.now() + 60_000);
    const claimed = { ...only() };
    sim.sendToSubscriptions = async () => {
      // while this worker was sending, a sweep expired its lease
      Object.assign(only(), { state: 'unknown', code: 'lease_expired' });
      return ['accepted'];
    };
    await service.deliver(claimed, NOW);
    expect(only()).toMatchObject({ state: 'unknown', code: 'lease_expired' });
  });

  it('a pending row older than the window is skipped as expired, never sent (the housekeeping and the claim both enforce it)', async () => {
    rows().push({ _id: nextId(), userId: ME, eventId: 'old', channel: 'push', projectId: P, taskId: T, actorId: ACTOR, eventAt: new Date(NOW.getTime() - NOTIFY_WINDOW_MS - MIN), state: 'pending' });
    const summary = await run();
    expect(only()).toMatchObject({ state: 'skipped', code: 'expired' });
    expect(summary.expired).toBe(1);
    expect(sends).toEqual([]);

    rows().length = 0;
    rows().push({ _id: nextId(), userId: ME, eventId: 'old2', channel: 'push', projectId: P, taskId: T, actorId: ACTOR, eventAt: new Date(NOW.getTime() - NOTIFY_WINDOW_MS - MIN), state: 'pending' });
    expect(await service.deliver({ ...only() }, NOW)).toBe('skipped'); // claimed by a worker that skipped housekeeping
    expect(only().code).toBe('expired');
  });

  it('the scoped (detached) pass does no housekeeping; the sweeps do', async () => {
    await run({ scope: { projectId: P, taskId: T, targetUserId: ME }, housekeeping: false });
    expect(db.calls).not.toContain('notification.updateMany');
    await run();
    expect(db.calls).toContain('notification.updateMany');
  });

  it('a row whose claim write keeps failing is tried once per pass: the loop ends and the error is counted', async () => {
    assignedBy(addEntry());
    faults.claim = true;
    const summary = await run();
    expect(summary.errors).toBe(1);
    expect(sends).toEqual([]);
    expect(only().state).toBe('pending'); // untouched: the next pass is its first real attempt
    faults.claim = false;
    await run();
    expect(only().state).toBe('sent');
  });

  it('a row that was never claimed (a crash before the claim) is delivered by the next pass: that is its first attempt, not a retry', async () => {
    assignedBy(addEntry());
    await service.materialize({}, NOW, Date.now() + 60_000);
    expect(only().state).toBe('pending');
    await run();
    expect(only().state).toBe('sent');
    expect(only().claimedAt).toBeInstanceOf(Date);
  });
});

// -- the cap ----------------------------------------------------------------------------------------------------------------

describe('the hourly cap (Q3)', () => {
  const user = 'u0000000000000000000000d';
  const hour = (d: Date) => new Date(Math.floor(d.getTime() / 3_600_000) * 3_600_000);

  it('reserves up to the cap, then refuses', async () => {
    const results: boolean[] = [];
    for (let i = 0; i < PUSH_CAP_PER_HOUR + 3; i += 1) results.push(await service.reservePush(user, NOW));
    expect(results.filter(Boolean)).toHaveLength(PUSH_CAP_PER_HOUR);
    expect(results.slice(PUSH_CAP_PER_HOUR)).toEqual([false, false, false]);
    expect(db.counters).toHaveLength(1);
    expect(db.counters[0]).toMatchObject({ count: PUSH_CAP_PER_HOUR });
    expect(new Date(db.counters[0].bucket).getTime()).toBe(hour(NOW).getTime());
  });

  it('a new clock hour starts a new bucket', async () => {
    for (let i = 0; i < PUSH_CAP_PER_HOUR; i += 1) await service.reservePush(user, NOW);
    expect(await service.reservePush(user, NOW)).toBe(false);
    expect(await service.reservePush(user, new Date(NOW.getTime() + 3_600_000))).toBe(true);
  });

  it('is per recipient', async () => {
    for (let i = 0; i < PUSH_CAP_PER_HOUR; i += 1) await service.reservePush(user, NOW);
    expect(await service.reservePush('u0000000000000000000000e', NOW)).toBe(true);
  });

  it('CONCURRENT first reservations in a new bucket: none of N <= cap is wrongly refused, even when the creation collides', async () => {
    const results = await Promise.all(Array.from({ length: PUSH_CAP_PER_HOUR }, () => service.reservePush(user, NOW)));
    expect(results.every(Boolean)).toBe(true);
    expect(db.counters).toHaveLength(1);
    expect(db.counters[0].count).toBe(PUSH_CAP_PER_HOUR);
  });

  it('a duplicate key on the initial insert is NOT "capped": the increment is tried again and succeeds while there is room', async () => {
    faults.counterCreateRace = true;
    expect(await service.reservePush(user, NOW)).toBe(true);
    expect(db.counters[0].count).toBe(2);
    expect(db.calls.filter((c) => c === 'counter.increment')).toHaveLength(2);
  });

  it('a duplicate key against a bucket that IS full is capped', async () => {
    db.counters.push({ userId: user, bucket: hour(NOW), count: PUSH_CAP_PER_HOUR });
    expect(await service.reservePush(user, NOW)).toBe(false);
  });

  it('N + 1 concurrent reservations at the last slot: exactly one is refused, the count never exceeds the cap', async () => {
    db.counters.push({ userId: user, bucket: hour(NOW), count: PUSH_CAP_PER_HOUR - 4 });
    const results = await Promise.all(Array.from({ length: 5 }, () => service.reservePush(user, NOW)));
    expect(results.filter(Boolean)).toHaveLength(4);
    expect(results.filter((r) => !r)).toHaveLength(1);
    expect(db.counters[0].count).toBe(PUSH_CAP_PER_HOUR);
  });

  it('through delivery: the (cap+1)th notification inside one hour settles skipped/capped and sends nothing', async () => {
    for (let i = 0; i < PUSH_CAP_PER_HOUR + 1; i += 1) {
      const entry = addEntry({ taskId: `t${String(i).padStart(23, '0')}` });
      void entry;
    }
    task = { ...task!, status: 'open' };
    sim.findAssignment = async (_p, _t, _u) => ({ userId: ME, removedAt: null, status: 'todo', assignedEventId: db.activity.find((a) => String(a.taskId) === String(_t))?.eventId });
    await run();
    expect(rows().filter((r) => r.state === 'sent')).toHaveLength(PUSH_CAP_PER_HOUR);
    expect(rows().filter((r) => r.state === 'skipped' && r.code === 'capped')).toHaveLength(1);
    expect(sends).toHaveLength(PUSH_CAP_PER_HOUR);
  });

  it('a reservation whose send then fails is not given back: the cap bounds attempts', async () => {
    assignedBy(addEntry());
    outcomes = ['ambiguous'];
    await run();
    expect(db.counters[0].count).toBe(1);
  });
});

// -- triggers ---------------------------------------------------------------------------------------------------------------

describe('triggers', () => {
  it('without VAPID keys the pass touches nothing: no read, no write, no send', async () => {
    sim.vapid = false;
    addEntry();
    const summary = await run();
    expect(summary).toMatchObject({ enabled: false, materialized: 0, sent: 0 });
    expect(db.calls).toEqual([]);
  });

  it('the detached trigger is deferred, never runs inline, and does nothing without VAPID keys', async () => {
    const deferred: (() => void)[] = [];
    vi.spyOn(service.detached, 'defer').mockImplementation((fn) => void deferred.push(fn));
    const entry = addEntry();
    assignedBy(entry);
    service.scheduleAssignmentNotification({ projectId: P, taskId: T, targetUserId: ME });
    expect(deferred).toHaveLength(1);
    expect(rows()).toEqual([]); // the request does not wait for, and never starts, notification work inline
    deferred[0]();
    await vi.waitFor(() => expect(only().state).toBe('sent'));

    deferred.length = 0;
    sim.vapid = false;
    service.scheduleAssignmentNotification({ projectId: P, taskId: T, targetUserId: ME });
    expect(deferred).toEqual([]);
  });

  it('the detached trigger can never throw into its caller, whatever fails', async () => {
    const deferred: (() => void)[] = [];
    vi.spyOn(service.detached, 'defer').mockImplementation((fn) => void deferred.push(fn));
    sim.vapid = true;
    expect(() => service.scheduleAssignmentNotification({ projectId: P, taskId: T, targetUserId: ME })).not.toThrow();
    sim.findAssignment = async () => {
      throw new Error('down');
    };
    addEntry();
    expect(() => deferred[0]()).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 10)); // an unhandled rejection here would fail the run
    expect(sends).toEqual([]);
    // and a throw in the deferring itself cannot escape either: the caller only ever sees a returned void
    vi.spyOn(service.detached, 'defer').mockImplementation(() => {
      throw new Error('cannot schedule');
    });
    expect(service.scheduleAssignmentNotification({ projectId: P, taskId: T, targetUserId: ME })).toBeUndefined();
  });

  it('the startup pass logs counts only and never throws', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    assignedBy(addEntry());
    await expect(service.runStartupNotificationPass()).resolves.toBeUndefined();
    expect(log.mock.calls.flat().join(' ')).toMatch(/1 materialized, 1 sent/);
    expect(log.mock.calls.flat().join(' ')).not.toMatch(/Apollo|Write the report|push\.example|Ada/);
    sim.vapid = false;
    log.mockClear();
    await service.runStartupNotificationPass();
    expect(log).not.toHaveBeenCalled();
  });

  it('a pass whose housekeeping throws reports the error, says it is incomplete, and does not throw', async () => {
    faults.updateMany = true;
    assignedBy(addEntry());
    const summary = await run();
    expect(summary).toMatchObject({ errors: 1, complete: false });
    expect(sends).toEqual([]); // nothing was delivered after the failure: the next trigger does it
    faults.updateMany = false;
    await run();
    expect(only().state).toBe('sent');
  });
});
