import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import NotificationCounter from '../src/models/NotificationCounter.model';
import ProjectActivity from '../src/models/ProjectActivity.model';
import ProjectNotification, { NOTIFICATION_STATES } from '../src/models/ProjectNotification.model';
import TaskAssignment from '../src/models/TaskAssignment.model';
import User from '../src/models/User.model';

// P8b: the schemas and indexes the ledger, the cap and the preference rely on, and the small structural rules around them.
// That the database ENFORCES them is proved by tests/projectNotifications.realmongo.test.ts (CI only).

const src = path.join(__dirname, '..', 'src');
// Paths are compared with forward slashes on every platform (readdirSync returns backslashes on Windows).
const sourceFiles = (): string[] => fs.readdirSync(src, { recursive: true, encoding: 'utf8' }).map((file) => file.split(path.sep).join('/'));
const code = (file: string) => fs.readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const indexes = (schema: { indexes: () => [Record<string, unknown>, Record<string, unknown>][] }) => schema.indexes().map(([keys, options]) => ({ keys: Object.entries(keys), options }));

describe('ProjectNotification', () => {
  it('is unique per (recipient, event, channel): the database decides that an event is materialized once', () => {
    const unique = indexes(ProjectNotification.schema as never).find((i) => i.options.unique);
    expect(unique?.keys).toEqual([['userId', 1], ['eventId', 1], ['channel', 1]]);
  });

  it('finds rows by state and event time, and expires by itself', () => {
    const all = indexes(ProjectNotification.schema as never);
    expect(all.some((i) => JSON.stringify(i.keys) === JSON.stringify([['state', 1], ['eventAt', 1]]))).toBe(true);
    expect(all.find((i) => JSON.stringify(i.keys) === JSON.stringify([['expireAt', 1]]))?.options.expireAfterSeconds).toBe(0);
  });

  it('has exactly these fields: ids, state and times, never a title, a name, an endpoint or provider text', () => {
    expect(Object.keys(ProjectNotification.schema.paths).sort()).toEqual(['__v', '_id', 'actorId', 'attempts', 'channel', 'claimedAt', 'code', 'createdAt', 'eventAt', 'eventId', 'expireAt', 'leaseUntil', 'projectId', 'settledAt', 'state', 'taskId', 'updatedAt', 'userId']);
  });

  it('the states are exactly these, push is the only channel, and a new row is pending', () => {
    expect([...NOTIFICATION_STATES]).toEqual(['pending', 'claimed', 'sent', 'failed', 'unknown', 'skipped']);
    expect((ProjectNotification.schema.path('channel') as unknown as { enumValues: string[] }).enumValues).toEqual(['push']);
    expect(ProjectNotification.schema.path('state').options.default).toBe('pending');
  });

  it('identity fields cannot be changed after creation', () => {
    for (const field of ['userId', 'eventId', 'channel', 'projectId', 'taskId', 'actorId', 'eventAt']) expect([field, ProjectNotification.schema.path(field).options.immutable]).toEqual([field, true]);
  });
});

describe('NotificationCounter', () => {
  it('is unique per (user, bucket) and expires by itself', () => {
    const all = indexes(NotificationCounter.schema as never);
    expect(all.find((i) => i.options.unique)?.keys).toEqual([['userId', 1], ['bucket', 1]]);
    expect(all.find((i) => JSON.stringify(i.keys) === JSON.stringify([['expireAt', 1]]))?.options.expireAfterSeconds).toBe(0);
    expect(Object.keys(NotificationCounter.schema.paths).sort()).toEqual(['__v', '_id', 'bucket', 'count', 'expireAt', 'userId']);
  });
});

describe('the new index on ProjectActivity and the new fields', () => {
  it('typeAt: type, then time newest first, then _id for an exact page boundary', () => {
    const found = ProjectActivity.schema.indexes().find(([, options]) => (options as { name?: string }).name === 'typeAt');
    expect(Object.entries(found?.[0] ?? {})).toEqual([['type', 1], ['at', -1], ['_id', -1]]);
  });

  it('User.projectNotifications.push is optional with NO default: absent reads as off', () => {
    const path = User.schema.path('projectNotifications.push');
    expect(path).toBeDefined();
    expect(path.options.default).toBeUndefined();
    expect(new User({ name: 'x', email: 'x@y.z', passwordHash: 'h' }).toObject().projectNotifications?.push).toBeUndefined();
  });

  it('TaskAssignment.assignedEventId is an optional string', () => {
    expect(TaskAssignment.schema.path('assignedEventId').instance).toBe('String');
    expect(TaskAssignment.schema.path('assignedEventId').isRequired).toBeFalsy();
  });
});

describe('who writes what (P8b)', () => {
  const writes = /\b(ProjectNotification|NotificationCounter)\s*\.\s*(create|insertMany|bulkWrite|updateOne|updateMany|replaceOne|findOneAndUpdate|findOneAndReplace|findOneAndDelete|deleteOne|deleteMany)\b|new\s+(ProjectNotification|NotificationCounter)\b/;

  it('only the notification service writes the ledger and the counter', () => {
    const offenders = sourceFiles()
      .filter((file) => file.endsWith('.ts') && !file.includes('models/'))
      .filter((file) => writes.test(code(file)));
    expect(offenders).toEqual(['services/projectNotifications.ts']);
  });

  it('only the notification service and the models import the ledger and the counter', () => {
    const importers = sourceFiles()
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => /models\/(ProjectNotification|NotificationCounter)\.model/.test(fs.readFileSync(path.join(src, file), 'utf8')));
    expect(importers.sort()).toEqual(['services/projectNotifications.ts']);
  });

  it('the preference is written only by its controller', () => {
    const offenders = sourceFiles()
      .filter((file) => file.endsWith('.ts'))
      .filter((file) => /projectNotifications\.push/.test(code(file)));
    expect(offenders).toEqual(['controllers/projectNotificationPrefs.controller.ts']);
  });

  it('there is no e-mail code in the notification files (P8d)', () => {
    for (const file of ['services/projectNotifications.ts', 'services/pushDelivery.ts', 'utils/pushOutcome.ts', 'controllers/projectNotificationPrefs.controller.ts', 'models/ProjectNotification.model.ts']) {
      expect([file, /nodemailer|emailService|sendMail|smtp|brevo|resend/i.test(code(file))]).toEqual([file, false]);
    }
    expect((ProjectNotification.schema.path('channel') as unknown as { enumValues: string[] }).enumValues).not.toContain('email');
  });

  it('P6 is untouched: the drain, outbox, sweeper and activity writer do not know about notifications', () => {
    for (const file of ['services/projectActivityOutbox.ts', 'services/projectActivitySweeper.ts', 'services/projectActivity.ts', 'utils/projectActivityEvents.ts']) {
      if (!fs.existsSync(path.join(src, file))) continue;
      expect([file, /notif/i.test(code(file))]).toEqual([file, false]);
    }
  });

  it('the notification pass is never awaited by the assignment request path', () => {
    for (const file of ['services/projectAssignments.ts', 'services/projectTaskWrites.ts', 'controllers/projectAssignment.controller.ts']) {
      if (!fs.existsSync(path.join(src, file))) continue;
      expect([file, /await\s+(scheduleAssignmentNotification|runNotificationPass|materialize|deliver)\b/.test(code(file))]).toEqual([file, false]);
    }
  });
});
