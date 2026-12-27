import { MongoMemoryReplSet, MongoMemoryServer } from 'mongodb-memory-server';
import { describe, expect, it, vi } from 'vitest';
import { MONGO_START_ATTEMPTS, createMongoMemoryReplSet, createMongoMemoryServer, isPortConflict, startWithPortRetry } from './helpers/mongoMemory';

vi.mock('mongodb-memory-server', () => ({
  MongoMemoryServer: { create: vi.fn() },
  MongoMemoryReplSet: { create: vi.fn() },
}));

// The real-MongoDB suites cannot prove their own startup helper (a port conflict cannot be produced on demand), so the retry rules are
// tested here with fake start functions.
const portError = () => new Error('Port "38640" already in use');
const noWait = vi.fn(async () => {});

describe('mongo memory startup helper', () => {
  it('recognises the port conflict messages and nothing else', () => {
    expect(isPortConflict(portError())).toBe(true);
    expect(isPortConflict(new Error('listen EADDRINUSE: address already in use :::1234'))).toBe(true);
    expect(isPortConflict(new Error('Max port tries exceeded'))).toBe(true);
    expect(isPortConflict(new Error('Instance failed to start within 10000ms'))).toBe(false);
    expect(isPortConflict(new Error('Download failed: 403'))).toBe(false);
    expect(isPortConflict('Port "1" already in use')).toBe(false);
    expect(isPortConflict(undefined)).toBe(false);
  });

  it('starts once and does not wait when the first attempt works', async () => {
    noWait.mockClear();
    const start = vi.fn(async () => 'server');
    await expect(startWithPortRetry(start, 5, noWait)).resolves.toBe('server');
    expect(start).toHaveBeenCalledTimes(1);
    expect(noWait).not.toHaveBeenCalled();
  });

  it('retries a port conflict and returns the first success', async () => {
    noWait.mockClear();
    const start = vi.fn().mockRejectedValueOnce(portError()).mockRejectedValueOnce(portError()).mockResolvedValue('server');
    await expect(startWithPortRetry(start, 5, noWait)).resolves.toBe('server');
    expect(start).toHaveBeenCalledTimes(3);
    expect(noWait).toHaveBeenCalledTimes(2);
  });

  it('waits a short random time between attempts', async () => {
    const waits: number[] = [];
    const start = vi.fn().mockRejectedValueOnce(portError()).mockRejectedValueOnce(portError()).mockResolvedValue('ok');
    await startWithPortRetry(start, 5, async (ms) => void waits.push(ms));
    expect(waits).toHaveLength(2);
    for (const ms of waits) {
      expect(ms).toBeGreaterThanOrEqual(50);
      expect(ms).toBeLessThan(300);
    }
  });

  it('throws any other error at once, without retrying', async () => {
    noWait.mockClear();
    const failure = new Error('Instance failed to start within 10000ms');
    const start = vi.fn().mockRejectedValue(failure);
    await expect(startWithPortRetry(start, 5, noWait)).rejects.toBe(failure);
    expect(start).toHaveBeenCalledTimes(1);
    expect(noWait).not.toHaveBeenCalled();
  });

  it('gives up after the attempt limit and throws the last port error', async () => {
    const last = portError();
    const start = vi.fn().mockRejectedValueOnce(portError()).mockRejectedValueOnce(portError()).mockRejectedValue(last);
    await expect(startWithPortRetry(start, 3, noWait)).rejects.toBe(last);
    expect(start).toHaveBeenCalledTimes(3);
  });

  it('defaults to five attempts', async () => {
    expect(MONGO_START_ATTEMPTS).toBe(5);
    const start = vi.fn().mockRejectedValue(portError());
    await expect(startWithPortRetry(start, undefined, noWait)).rejects.toThrow(/already in use/);
    expect(start).toHaveBeenCalledTimes(5);
  });

  it('createMongoMemoryServer forwards its options and retries a port conflict', async () => {
    const create = vi.mocked(MongoMemoryServer.create);
    create.mockReset();
    create.mockRejectedValueOnce(portError()).mockResolvedValueOnce({ id: 'server' } as never);
    const opts = { instance: { args: ['--setParameter', 'ttlMonitorSleepSecs=1'] } };
    await expect(createMongoMemoryServer(opts)).resolves.toEqual({ id: 'server' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenNthCalledWith(1, opts);
    expect(create).toHaveBeenNthCalledWith(2, opts);
  });

  it('createMongoMemoryReplSet forwards its options and retries a port conflict', async () => {
    const create = vi.mocked(MongoMemoryReplSet.create);
    create.mockReset();
    create.mockRejectedValueOnce(portError()).mockResolvedValueOnce({ id: 'replset' } as never);
    const opts = { replSet: { count: 1 } };
    await expect(createMongoMemoryReplSet(opts)).resolves.toEqual({ id: 'replset' });
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenNthCalledWith(2, opts);
  });
});
