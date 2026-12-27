import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';

// mongodb-memory-server chooses a free port by briefly listening on port 0 and starts mongod a moment later. Its guard against two
// instances getting the same port is a cache inside ONE process, and vitest runs every test file in its own worker process, so when
// many *.realmongo.test.ts files start at once two of them can be given the same port and the loser fails with
// `Port "NNNNN" already in use`. The library does not retry. These helpers retry, and only for that error: any other startup
// failure (a missing binary, a bad option, a timeout) is thrown at once so a real problem is never hidden behind a retry.

const PORT_CONFLICT = /already in use|EADDRINUSE|Max port tries exceeded/i;

export const MONGO_START_ATTEMPTS = 5;

export const isPortConflict = (error: unknown): boolean => error instanceof Error && PORT_CONFLICT.test(error.message);

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs `start`, retrying a port conflict up to `attempts` times in total. Exported for its own test. */
export async function startWithPortRetry<T>(start: () => Promise<T>, attempts = MONGO_START_ATTEMPTS, wait: (ms: number) => Promise<void> = pause): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await start();
    } catch (error) {
      if (!isPortConflict(error) || attempt >= attempts) throw error;
      // A random pause so that two files that collided do not pick a port again at the same moment.
      await wait(50 + Math.floor(Math.random() * 250));
    }
  }
}

export const createMongoMemoryServer = (opts?: Parameters<typeof MongoMemoryServer.create>[0]) =>
  startWithPortRetry(() => MongoMemoryServer.create(opts));

export const createMongoMemoryReplSet = (opts?: Parameters<typeof MongoMemoryReplSet.create>[0]) =>
  startWithPortRetry(() => MongoMemoryReplSet.create(opts));
