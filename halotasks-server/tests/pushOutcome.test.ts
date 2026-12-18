import { describe, expect, it } from 'vitest';
import { PUSH_STATUS_TABLE, aggregateOutcomes, classifyPushError, classifyPushStatus, classifyPushSuccess } from '../src/utils/pushOutcome';

// P8b, Q2: what a push service's answer is allowed to mean. The table is an allowlist grounded in RFC 8030 / RFC 8292; widening it is
// a reviewed change to THIS literal. Everything else is ambiguous and is never retried.

describe('PUSH_STATUS_TABLE', () => {
  it('is exactly these statuses and outcomes: widening it is a reviewed change', () => {
    expect(PUSH_STATUS_TABLE.map(({ status, outcome }) => [status, outcome])).toEqual([
      [201, 'accepted'],
      [202, 'accepted'],
      [404, 'gone'],
      [410, 'gone'],
      [401, 'rejected'],
      [403, 'rejected'],
    ]);
  });

  it('every row names its source, and 401/403 are recorded as PERMITTED, not mandated (RFC 8292: the rejection is the requirement)', () => {
    for (const rule of PUSH_STATUS_TABLE) expect(rule.source.length).toBeGreaterThan(20);
    const byStatus = new Map(PUSH_STATUS_TABLE.map((rule) => [rule.status, rule]));
    for (const status of [401, 403]) {
      expect(byStatus.get(status)?.statusRequired).toBe(false);
      expect(byStatus.get(status)?.source).toMatch(/MUST reject|mandatory/);
      expect(byStatus.get(status)?.source).toMatch(/PERMITTED|permitted/);
    }
    // the others do not claim to be "permitted only" codes
    for (const status of [201, 202, 404, 410]) expect(byStatus.get(status)?.statusRequired).toBeUndefined();
  });
});

describe('classifyPushStatus', () => {
  it.each([
    [201, 'accepted'],
    [202, 'accepted'],
    [404, 'gone'],
    [410, 'gone'],
    [401, 'rejected'],
    [403, 'rejected'],
  ] as const)('%i is %s', (status, outcome) => {
    expect(classifyPushStatus(status)).toBe(outcome);
  });

  it('400, 413 and 429 are NOT definite: the RFCs say nothing about whether the message was stored', () => {
    for (const status of [400, 413, 429]) expect(classifyPushStatus(status)).toBe('ambiguous');
  });

  it('every 5xx, every 3xx, every other 4xx and every other 2xx is ambiguous', () => {
    const listed = new Set(PUSH_STATUS_TABLE.map((rule) => rule.status));
    for (let status = 200; status < 600; status += 1) {
      if (listed.has(status)) continue;
      expect([status, classifyPushStatus(status)]).toEqual([status, 'ambiguous']);
    }
  });

  it('anything that is not a whole number is ambiguous', () => {
    for (const value of [undefined, null, '404', '201', Number.NaN, 404.5, Infinity, {}, [], true]) expect(classifyPushStatus(value)).toBe('ambiguous');
  });
});

describe('classifyPushSuccess / classifyPushError read the status from what web-push gives', () => {
  it('a resolved response carries statusCode; an error carries statusCode', () => {
    expect(classifyPushSuccess({ statusCode: 201 })).toBe('accepted');
    expect(classifyPushSuccess({ statusCode: 200 })).toBe('ambiguous'); // a 2xx that is not 201/202 is not proof of acceptance
    expect(classifyPushSuccess(undefined)).toBe('ambiguous');
    expect(classifyPushError({ statusCode: 410 })).toBe('gone');
    expect(classifyPushError({ statusCode: 503 })).toBe('ambiguous');
    expect(classifyPushError(Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }))).toBe('ambiguous'); // a timeout
    expect(classifyPushError(new Error('socket hang up'))).toBe('ambiguous'); // a reset
    expect(classifyPushError('boom')).toBe('ambiguous');
    expect(classifyPushError(null)).toBe('ambiguous');
  });
});

describe('aggregateOutcomes: one row = up to ten endpoints', () => {
  it('any accepted -> sent, whatever else happened', () => {
    expect(aggregateOutcomes(['accepted'])).toEqual({ state: 'sent' });
    expect(aggregateOutcomes(['gone', 'accepted', 'ambiguous', 'rejected'])).toEqual({ state: 'sent' });
  });

  it('no accepted and any ambiguous -> unknown', () => {
    expect(aggregateOutcomes(['ambiguous'])).toEqual({ state: 'unknown', code: 'ambiguous' });
    expect(aggregateOutcomes(['gone', 'ambiguous'])).toEqual({ state: 'unknown', code: 'ambiguous' });
    expect(aggregateOutcomes(['rejected', 'ambiguous', 'gone'])).toEqual({ state: 'unknown', code: 'ambiguous' });
  });

  it('every endpoint definite: all gone -> failed/all_gone; any rejected -> failed/rejected', () => {
    expect(aggregateOutcomes(['gone'])).toEqual({ state: 'failed', code: 'all_gone' });
    expect(aggregateOutcomes(['gone', 'gone', 'gone'])).toEqual({ state: 'failed', code: 'all_gone' });
    expect(aggregateOutcomes(['rejected'])).toEqual({ state: 'failed', code: 'rejected' });
    expect(aggregateOutcomes(['gone', 'rejected'])).toEqual({ state: 'failed', code: 'rejected' });
  });

  it('no attempt at all is never reported as delivered or as definitely failed', () => {
    expect(aggregateOutcomes([])).toEqual({ state: 'unknown', code: 'no_attempt' });
  });
});
