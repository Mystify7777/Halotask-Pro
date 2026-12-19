import { describe, expect, it } from 'vitest';
import { PUSH_SEQUENCE_MAX_AHEAD_MS, parsePushSequence } from '../src/utils/pushSequence';

const NOW = Date.parse('2030-01-01T00:00:00Z');

describe('parsePushSequence', () => {
  it('no sequence is allowed (an older client): null', () => {
    expect(parsePushSequence({}, NOW)).toEqual({ ok: true, value: null });
    expect(parsePushSequence(undefined, NOW)).toEqual({ ok: true, value: null });
  });
  it('accepts a positive safe integer up to a day ahead of the server clock', () => {
    expect(parsePushSequence({ seq: 1 }, NOW)).toEqual({ ok: true, value: 1 });
    expect(parsePushSequence({ seq: NOW }, NOW)).toEqual({ ok: true, value: NOW });
    expect(parsePushSequence({ seq: NOW + PUSH_SEQUENCE_MAX_AHEAD_MS }, NOW)).toEqual({ ok: true, value: NOW + PUSH_SEQUENCE_MAX_AHEAD_MS });
  });
  it.each([[0], [-5], [1.5], [NaN], [Infinity], ['7'], [null], [true], [[1]], [{ $gt: 0 }], [NOW + PUSH_SEQUENCE_MAX_AHEAD_MS + 1], [Number.MAX_SAFE_INTEGER + 2]])('rejects %j', (seq) => {
    expect(parsePushSequence({ seq }, NOW).ok).toBe(false);
  });
});
