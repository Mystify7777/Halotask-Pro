import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// P8b: the server-initiated sender (services/pushDelivery.ts): it sends only to endpoints the recipient OWNS (P8a records), classifies
// each answer, prunes only what is gone, and never creates ownership. web-push, the user model and the ownership module are
// replaced; tests/pushOwnership.routes.test.ts and the realmongo files cover ownership itself.

type Row = Record<string, any>;
const h = vi.hoisted(() => ({
  user: { pushSubscriptions: [] as Row[] } as Row | null,
  owned: new Set<string>(),
  ownedThrows: false,
  responses: new Map<string, Row | Error>(),
  sendOptions: [] as Row[],
  pulls: [] as Row[],
  pullThrows: false,
  released: [] as { userId: string; endpoints: string[] }[],
  releaseThrows: false,
  claimed: [] as string[],
}));

vi.mock('web-push', () => ({
  default: {
    sendNotification: async (subscription: Row, _payload: string, options: Row) => {
      h.sendOptions.push(options);
      const response = h.responses.get(subscription.endpoint) ?? { statusCode: 201 };
      if (response instanceof Error) throw response;
      return response;
    },
  },
}));
vi.mock('../src/models/User.model', () => ({
  default: {
    findById: () => ({ select: () => ({ lean: async () => h.user }) }),
    findByIdAndUpdate: async (_id: string, update: Row) => {
      if (h.pullThrows) throw new Error('db down');
      h.pulls.push(update);
    },
  },
}));
vi.mock('../src/utils/pushOwnership', () => ({
  ownedEndpoints: async (_userId: string, endpoints: string[]) => {
    if (h.ownedThrows) throw new Error('db down');
    return new Set(endpoints.filter((endpoint) => h.owned.has(endpoint)));
  },
  releaseIfOwner: async (userId: string, endpoints: string[]) => {
    if (h.releaseThrows) throw new Error('db down');
    h.released.push({ userId, endpoints });
  },
  takeOwnership: async (_u: string, e: string) => void h.claimed.push(e),
}));

import { PUSH_MESSAGE_TTL_SECONDS } from '../src/config/projectNotifications';
import * as delivery from '../src/services/pushDelivery';

const sub = (id: number) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, expirationTime: null, keys: { p256dh: 'k', auth: 'a' } });
const U = 'u0000000000000000000000a';

beforeEach(() => {
  h.user = { pushSubscriptions: [sub(1), sub(2), sub(3)] };
  h.owned = new Set([sub(1).endpoint, sub(2).endpoint]);
  h.ownedThrows = false;
  h.responses.clear();
  h.sendOptions.length = 0;
  h.pulls.length = 0;
  h.pullThrows = false;
  h.released.length = 0;
  h.releaseThrows = false;
  h.claimed.length = 0;
  process.env.VAPID_PUBLIC_KEY = 'pub';
  process.env.VAPID_PRIVATE_KEY = 'priv';
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('ownedSubscriptions', () => {
  it('returns only stored subscriptions whose ownership record names the recipient (a legacy or foreign endpoint is not sent to)', async () => {
    expect((await delivery.ownedSubscriptions(U)).map((s) => s.endpoint)).toEqual([sub(1).endpoint, sub(2).endpoint]);
  });

  it('nothing stored, or nothing owned, is an empty list, and an unknown user too', async () => {
    h.owned.clear();
    expect(await delivery.ownedSubscriptions(U)).toEqual([]);
    h.user = { pushSubscriptions: [] };
    expect(await delivery.ownedSubscriptions(U)).toEqual([]);
    h.user = null;
    expect(await delivery.ownedSubscriptions(U)).toEqual([]);
  });

  it('fails CLOSED: a failed ownership lookup throws, so nothing is sent', async () => {
    h.ownedThrows = true;
    await expect(delivery.ownedSubscriptions(U)).rejects.toThrow('db down');
  });

  it('never creates or claims an ownership record', async () => {
    await delivery.ownedSubscriptions(U);
    await delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), '{}');
    expect(h.claimed).toEqual([]);
  });
});

describe('sendToSubscriptions', () => {
  it('sends every endpoint with the TTL, the 10 s timeout, the guarded agent and its own VAPID details, and reports one outcome each', async () => {
    const subs = await delivery.ownedSubscriptions(U);
    const outcomes = await delivery.sendToSubscriptions(U, subs, '{"x":1}');
    expect(outcomes).toEqual(['accepted', 'accepted']);
    expect(h.sendOptions).toHaveLength(2);
    for (const options of h.sendOptions) {
      expect(options.TTL).toBe(PUSH_MESSAGE_TTL_SECONDS);
      expect(options.timeout).toBe(delivery.PUSH_DELIVERY_TIMEOUT_MS);
      expect(options.agent).toBeDefined();
      expect(options.vapidDetails).toMatchObject({ publicKey: 'pub', privateKey: 'priv' });
    }
    expect(delivery.PUSH_DELIVERY_TIMEOUT_MS).toBe(10_000);
  });

  it.each([
    [404, 'gone'],
    [410, 'gone'],
    [401, 'rejected'],
    [403, 'rejected'],
    [429, 'ambiguous'],
    [500, 'ambiguous'],
    [400, 'ambiguous'],
    [413, 'ambiguous'],
  ] as const)('status %i is %s', async (statusCode, outcome) => {
    h.responses.set(sub(1).endpoint, Object.assign(new Error('x'), { statusCode }));
    const outcomes = await delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), '{}');
    expect(outcomes).toEqual([outcome, 'accepted']);
  });

  it('a timeout, a reset and a thrown non-error are ambiguous; a 200 is not proof of acceptance', async () => {
    h.responses.set(sub(1).endpoint, Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    h.responses.set(sub(2).endpoint, { statusCode: 200 });
    expect(await delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), '{}')).toEqual(['ambiguous', 'ambiguous']);
  });

  it('prunes ONLY the gone endpoints from the recipient array, then releases only those ownership records', async () => {
    h.responses.set(sub(1).endpoint, Object.assign(new Error('gone'), { statusCode: 410 }));
    await delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), '{}');
    expect(h.pulls).toEqual([{ $pull: { pushSubscriptions: { endpoint: { $in: [sub(1).endpoint] } } } }]);
    expect(h.released).toEqual([{ userId: U, endpoints: [sub(1).endpoint] }]);
  });

  it('rejected and ambiguous endpoints are NOT pruned', async () => {
    h.responses.set(sub(1).endpoint, Object.assign(new Error('forbidden'), { statusCode: 403 }));
    h.responses.set(sub(2).endpoint, Object.assign(new Error('busy'), { statusCode: 503 }));
    await delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), '{}');
    expect(h.pulls).toEqual([]);
    expect(h.released).toEqual([]);
  });

  it('a failed prune releases nothing (so it is retried by the next gone answer) and never changes the outcomes', async () => {
    h.responses.set(sub(1).endpoint, Object.assign(new Error('gone'), { statusCode: 404 }));
    h.pullThrows = true;
    expect(await delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), '{}')).toEqual(['gone', 'accepted']);
    expect(h.released).toEqual([]);
  });

  it('a failed release never changes the outcomes or throws', async () => {
    h.responses.set(sub(1).endpoint, Object.assign(new Error('gone'), { statusCode: 404 }));
    h.releaseThrows = true;
    await expect(delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), '{}')).resolves.toEqual(['gone', 'accepted']);
  });

  it('logs the push service HOST and a short status, never an endpoint, a key or the payload', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    h.responses.set(sub(1).endpoint, Object.assign(new Error('boom https://fcm.googleapis.com/fcm/send/1 SECRETPAYLOAD'), { statusCode: 503 }));
    await delivery.sendToSubscriptions(U, await delivery.ownedSubscriptions(U), 'SECRETPAYLOAD');
    const text = warn.mock.calls.flat().join(' ');
    expect(text).toContain('fcm.googleapis.com');
    expect(text).toContain('503');
    expect(text).not.toMatch(/fcm\/send|SECRETPAYLOAD|keys|p256dh/);
  });
});

describe('vapidConfigured', () => {
  it('needs both keys', () => {
    expect(delivery.vapidConfigured()).toBe(true);
    delete process.env.VAPID_PRIVATE_KEY;
    expect(delivery.vapidConfigured()).toBe(false);
    process.env.VAPID_PRIVATE_KEY = 'priv';
    delete process.env.VAPID_PUBLIC_KEY;
    expect(delivery.vapidConfigured()).toBe(false);
  });
});

// -- drift: the copy and the original must keep the same guard (Q7) ---------------------------------------------------------

describe('the personal relay and the project sender stay in step (copy-then-unify)', () => {
  const read = (file: string) => readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
  const personal = read('controllers/push.controller.ts');
  const project = read('services/pushDelivery.ts');

  it('both use the SSRF-guarded agent and the same 10 s timeout', () => {
    expect(personal).toMatch(/createPushAgent\(\)/);
    expect(project).toMatch(/createPushAgent\(\)/);
    expect(personal).toMatch(/10_000/);
    expect(project).toMatch(/PUSH_DELIVERY_TIMEOUT_MS = 10_000/);
    expect(project).toMatch(/agent: pushAgent/);
  });

  it('both prune on 404 and 410, owner-checked, and neither prunes on anything else', () => {
    expect(personal).toMatch(/404/);
    expect(personal).toMatch(/410/);
    expect(read('utils/pushOutcome.ts')).toMatch(/status: 404, outcome: 'gone'/);
    expect(read('utils/pushOutcome.ts')).toMatch(/status: 410, outcome: 'gone'/);
    expect(personal).toMatch(/releaseIfOwner/);
    expect(project).toMatch(/releaseIfOwner/);
  });

  it('neither logs an endpoint, a key or a payload', () => {
    for (const text of [personal, project]) {
      // the project sender reports only the push service's host, through hostOf(): that call is the one allowed mention
      const logging = text.split('\n').filter((line) => /console\.(log|warn|error|info)/.test(line)).join('\n').replace(/hostOf\(subscription\.endpoint\)/g, 'HOST');
      expect(logging).not.toMatch(/\.endpoint|\.keys|p256dh|payload|subscription\b/);
    }
  });

  it('the project payload limit is the personal one', async () => {
    const { NOTIFICATION_PAYLOAD_MAX_BYTES } = await import('../src/config/projectNotifications.js');
    const { PUSH_PAYLOAD_MAX_BYTES } = await import('../src/utils/pushValidators.js');
    expect(NOTIFICATION_PAYLOAD_MAX_BYTES).toBe(PUSH_PAYLOAD_MAX_BYTES);
  });

  it('the project sender never creates ownership', () => {
    expect(project).not.toMatch(/takeOwnership/);
  });
});
