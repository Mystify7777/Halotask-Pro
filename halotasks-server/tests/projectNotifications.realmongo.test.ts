import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMongoMemoryServer } from './helpers/mongoMemory';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// P8b against a REAL MongoDB (MongoMemoryServer): what only the database can prove. The unique indexes exist and reject a
// duplicate; SIMULTANEOUS materializations of one event leave one row; SIMULTANEOUS workers on one pending row produce exactly one
// claim and one send; the hourly counter never exceeds the cap at the last slot and never wrongly refuses concurrent first
// reservations in a new bucket; a settle only touches a still-claimed row. tests/projectNotifications.test.ts covers the rules
// against in-memory doubles. Push delivery and the read helpers are stand-ins here (tests/pushDelivery.test.ts covers the sender).
// ProjectActivity has a create-only model guard (no Mongoose delete/update, by design): this suite creates and clears entries with the native
// collection, as the other projectActivity*.realmongo tests do, and the production guard is not touched.
// Needs a MongoDB binary (like the other *.realmongo tests); it is not skipped without one. Dates are relative to now: the activity
// feed has a TTL index, and a fixed date in the past would be deleted by the monitor mid-test.

type Row = Record<string, any>;
const h = vi.hoisted(() => {
  process.env.VAPID_PUBLIC_KEY = 'pub';
  process.env.VAPID_PRIVATE_KEY = 'priv';
  return { sends: [] as string[], assignedEventId: undefined as string | undefined, findAssignmentFails: false };
});

vi.mock('../src/services/projectAssignmentReads', () => ({
  findAssignment: async () => {
    if (h.findAssignmentFails) throw new Error('db');
    return { userId: 'x', removedAt: null, status: 'todo', assignedEventId: h.assignedEventId };
  },
  activeMemberIds: async () => ({ has: () => true }),
}));
vi.mock('../src/services/projectTasks', () => ({ readTask: async () => ({ title: 'Task', status: 'open', deletedAt: null }) }));
vi.mock('../src/services/pushDelivery', () => ({
  vapidConfigured: () => true,
  ownedSubscriptions: async () => [{ endpoint: 'https://push.example/1', keys: { p256dh: 'k', auth: 'a' } }],
  sendToSubscriptions: async (userId: string) => {
    h.sends.push(userId);
    return ['accepted'];
  },
}));

import { NOTIFICATION_LEASE_MS, PUSH_CAP_PER_HOUR } from '../src/config/projectNotifications';
import NotificationCounter from '../src/models/NotificationCounter.model';
import Project from '../src/models/Project.model';
import ProjectActivity from '../src/models/ProjectActivity.model';
import ProjectNotification from '../src/models/ProjectNotification.model';
import User from '../src/models/User.model';
import { deliver, materialize, reservePush, runNotificationPass, settleExpired } from '../src/services/projectNotifications';

let mongoServer: MongoMemoryServer;
const oid = () => new mongoose.Types.ObjectId();
const MIN = 60_000;

let project: mongoose.Types.ObjectId;
let task: mongoose.Types.ObjectId;
let actor: mongoose.Types.ObjectId;
let recipient: mongoose.Types.ObjectId;

const entry = async (extra: Row = {}) => {
  const eventId = new mongoose.Types.ObjectId().toString();
  await ProjectActivity.collection.insertOne({ eventId, projectId: project, type: 'task.assigned', at: new Date(Date.now() - 5 * MIN), actorId: actor, actorName: 'Ada', taskId: task, targetUserId: recipient, ...extra });
  return eventId;
};

beforeAll(async () => {
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await Promise.all([ProjectNotification.init(), NotificationCounter.init(), ProjectActivity.init()]);
});
beforeEach(async () => {
  await Promise.all([ProjectNotification.deleteMany({}), NotificationCounter.deleteMany({}), ProjectActivity.collection.deleteMany({}), Project.deleteMany({}), User.deleteMany({})]);
  h.sends.length = 0;
  h.assignedEventId = undefined;
  h.findAssignmentFails = false;
  project = oid();
  task = oid();
  actor = oid();
  recipient = oid();
  await Project.collection.insertOne({ _id: project, name: 'Apollo', status: 'active' });
  await User.collection.insertOne({ _id: recipient, name: 'R', email: `r-${recipient}@mail.com`, passwordHash: 'x', tokenVersion: 0, projectNotifications: { push: true } });
});
afterAll(async () => {
  try {
    await mongoose.disconnect();
  } finally {
    await mongoServer?.stop();
  }
});

describe('the indexes', () => {
  it('the ledger is unique per (recipient, event, channel) and expires by TTL; the counter is unique per (user, bucket) and expires', async () => {
    const ledger = await ProjectNotification.collection.indexes();
    expect(ledger.find((i) => JSON.stringify(i.key) === JSON.stringify({ userId: 1, eventId: 1, channel: 1 }))?.unique).toBe(true);
    expect(ledger.find((i) => JSON.stringify(i.key) === JSON.stringify({ expireAt: 1 }))?.expireAfterSeconds).toBe(0);
    const counters = await NotificationCounter.collection.indexes();
    expect(counters.find((i) => JSON.stringify(i.key) === JSON.stringify({ userId: 1, bucket: 1 }))?.unique).toBe(true);
    expect(counters.find((i) => JSON.stringify(i.key) === JSON.stringify({ expireAt: 1 }))?.expireAfterSeconds).toBe(0);
    const activity = await ProjectActivity.collection.indexes();
    expect(activity.some((i) => i.name === 'typeAt' && JSON.stringify(i.key) === JSON.stringify({ type: 1, at: -1, _id: -1 }))).toBe(true);
  });

  it('a second row for the same (recipient, event, channel) is rejected by the database', async () => {
    const doc = { userId: recipient, eventId: 'e1', channel: 'push', projectId: project, taskId: task, actorId: actor, eventAt: new Date(), state: 'pending', expireAt: new Date(Date.now() + 1e9) };
    await ProjectNotification.collection.insertOne({ ...doc });
    await expect(ProjectNotification.collection.insertOne({ ...doc })).rejects.toMatchObject({ code: 11000 });
  });

  it('the typeAt index serves the materializer query (no collection scan)', async () => {
    for (let i = 0; i < 20; i += 1) await entry({ type: i % 2 ? 'task.assigned' : 'task.closed' });
    const plan = await ProjectActivity.collection.find({ type: 'task.assigned', at: { $gte: new Date(Date.now() - 6 * 60 * MIN) } }).sort({ at: -1, _id: -1 }).limit(200).explain('queryPlanner');
    const text = JSON.stringify(plan.queryPlanner.winningPlan);
    expect(text).toContain('IXSCAN');
    expect(text).toContain('typeAt');
    expect(text).not.toContain('COLLSCAN');
  });
});

describe('materialization under concurrency', () => {
  it('many simultaneous passes over one event leave exactly one row, repeated so a lost race would show', async () => {
    for (let round = 0; round < 20; round += 1) {
      await ProjectNotification.deleteMany({});
      await entry();
      const results = await Promise.all(Array.from({ length: 8 }, () => materialize({}, new Date(), Date.now() + 30_000)));
      expect(await ProjectNotification.countDocuments({})).toBe(1);
      expect(results.reduce((total, r) => total + r.created, 0)).toBe(1); // exactly one caller created it
      await ProjectActivity.collection.deleteMany({});
    }
  });

  it('pages exactly across a boundary of equal timestamps, in the real index order', async () => {
    const at = new Date(Date.now() - MIN);
    for (let i = 0; i < 230; i += 1) await entry({ at, targetUserId: oid() });
    const result = await materialize({}, new Date(), Date.now() + 60_000);
    expect(result).toEqual({ created: 230, complete: true });
    expect(await ProjectNotification.countDocuments({})).toBe(230);
  });
});

describe('claims', () => {
  it('simultaneous workers on one pending row: exactly one claims and sends, repeated', async () => {
    for (let round = 0; round < 20; round += 1) {
      await Promise.all([ProjectNotification.deleteMany({}), ProjectActivity.collection.deleteMany({}), NotificationCounter.deleteMany({})]);
      h.sends.length = 0;
      const eventId = await entry();
      h.assignedEventId = eventId;
      await materialize({}, new Date(), Date.now() + 30_000);
      const row = (await ProjectNotification.findOne({}).lean()) as Row;
      const results = await Promise.all(Array.from({ length: 8 }, () => deliver(row, new Date())));
      expect(results.filter((r) => r !== null)).toEqual(['sent']);
      expect(h.sends).toHaveLength(1);
      expect((await ProjectNotification.findOne({}).lean())?.state).toBe('sent');
    }
  });

  it('a settle changes only a row that is still claimed', async () => {
    const eventId = await entry();
    h.assignedEventId = eventId;
    await materialize({}, new Date(), Date.now() + 30_000);
    const row = (await ProjectNotification.findOne({}).lean()) as Row;
    // a worker claims, then its lease expires and a sweep settles it unknown while it was still sending
    await ProjectNotification.updateOne({ _id: row._id }, { $set: { state: 'claimed', claimedAt: new Date(Date.now() - NOTIFICATION_LEASE_MS * 2), leaseUntil: new Date(Date.now() - NOTIFICATION_LEASE_MS) } });
    expect(await settleExpired(new Date())).toBe(1);
    expect((await ProjectNotification.findOne({}).lean())?.state).toBe('unknown');
    const result = await ProjectNotification.updateOne({ _id: row._id, state: 'claimed' }, { $set: { state: 'sent' } });
    expect(result.matchedCount).toBe(0);
    expect((await ProjectNotification.findOne({}).lean())?.state).toBe('unknown');
  });

  it('a pre-send failure releases the claim back to pending with the attempt counted, and a later pass delivers exactly once', async () => {
    const eventId = await entry();
    h.assignedEventId = eventId;
    h.findAssignmentFails = true;
    await runNotificationPass();
    const released = (await ProjectNotification.findOne({}).lean()) as Row;
    expect(released).toMatchObject({ state: 'pending', attempts: 1 });
    expect(released.claimedAt).toBeUndefined();
    expect(released.leaseUntil).toBeUndefined();
    expect(h.sends).toHaveLength(0);
    h.findAssignmentFails = false;
    await Promise.all([runNotificationPass(), runNotificationPass(), runNotificationPass()]);
    expect(h.sends).toHaveLength(1);
    expect((await ProjectNotification.findOne({}).lean())?.state).toBe('sent');
  });

  it('a release never touches a row that is no longer claimed (its lease ran out and it was settled unknown)', async () => {
    const eventId = await entry();
    h.assignedEventId = eventId;
    await materialize({}, new Date(), Date.now() + 30_000);
    await ProjectNotification.updateOne({}, { $set: { state: 'unknown', code: 'lease_expired' } });
    const result = await ProjectNotification.updateOne({ state: 'claimed' }, { $set: { state: 'pending', attempts: 1 }, $unset: { claimedAt: 1, leaseUntil: 1 } });
    expect(result.matchedCount).toBe(0);
    expect((await ProjectNotification.findOne({}).lean())?.state).toBe('unknown');
  });

  it('a full pass delivers once and a second pass, run simultaneously with the first, never sends again', async () => {
    const eventId = await entry();
    h.assignedEventId = eventId;
    await Promise.all([runNotificationPass(), runNotificationPass(), runNotificationPass()]);
    await runNotificationPass();
    expect(h.sends).toHaveLength(1);
    expect((await ProjectNotification.findOne({}).lean())?.state).toBe('sent');
  });
});

describe('the hourly counter', () => {
  it('concurrent FIRST reservations in a new bucket: none of N <= cap is wrongly refused, repeated', async () => {
    for (let round = 0; round < 15; round += 1) {
      await NotificationCounter.deleteMany({});
      const now = new Date();
      const results = await Promise.all(Array.from({ length: PUSH_CAP_PER_HOUR }, () => reservePush(String(recipient), now)));
      expect(results.every(Boolean)).toBe(true);
      expect((await NotificationCounter.findOne({}).lean())?.count).toBe(PUSH_CAP_PER_HOUR);
      expect(await NotificationCounter.countDocuments({})).toBe(1);
    }
  });

  it('N + 1 concurrent reservations at the last slots: exactly the free ones succeed and the count never passes the cap, repeated', async () => {
    for (let round = 0; round < 15; round += 1) {
      await NotificationCounter.deleteMany({});
      const now = new Date();
      for (let i = 0; i < PUSH_CAP_PER_HOUR - 3; i += 1) await reservePush(String(recipient), now);
      const results = await Promise.all(Array.from({ length: 8 }, () => reservePush(String(recipient), now)));
      expect(results.filter(Boolean)).toHaveLength(3);
      expect((await NotificationCounter.findOne({}).lean())?.count).toBe(PUSH_CAP_PER_HOUR);
    }
  });

  it('a different hour is a different bucket', async () => {
    const now = new Date();
    for (let i = 0; i < PUSH_CAP_PER_HOUR; i += 1) await reservePush(String(recipient), now);
    expect(await reservePush(String(recipient), now)).toBe(false);
    expect(await reservePush(String(recipient), new Date(now.getTime() + 3_600_000))).toBe(true);
  });
});
