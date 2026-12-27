import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createMongoMemoryServer } from './helpers/mongoMemory';
import Project from '../src/models/Project.model';
import { TransactionsUnavailableError, withProjectLock } from '../src/services/membershipTransaction';

// P3: what a REAL standalone mongod (no replica set) makes of a membership transaction. Only a database and the real driver
// can show the error's shape. Needs a MongoDB binary like the other *.realmongo tests.

let mongoServer: MongoMemoryServer;

beforeAll(async () => {
  mongoServer = await createMongoMemoryServer();
  await mongoose.connect(mongoServer.getUri());
  await Project.init();
}, 120_000);
afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer?.stop();
});

describe('real standalone MongoDB', () => {
  it('refuses a membership transaction as TransactionsUnavailableError, writing nothing', async () => {
    const project = await Project.create({ name: 'P', createdBy: new mongoose.Types.ObjectId() });
    let ran = false;
    await expect(
      withProjectLock(String(project._id), async () => {
        ran = true;
      }),
    ).rejects.toBeInstanceOf(TransactionsUnavailableError);
    expect(ran).toBe(false);
    expect((await Project.findById(project._id).lean())?.membershipRevision).toBe(0);
  });
});
