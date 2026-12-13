import { describe, expect, it } from 'vitest';
import { ACTIVITY_TYPES } from './projectActivityReads';
import { ACTIVITY_BACKLOG } from './projectResponses';

// The 503 body and the list of kinds also exist in the server SOURCE. The contract file pins the body and the kinds (and the server
// tests prove the real app matches the file); this reads the source as text so that a server change that skips the contract file fails
// here too. A drift guard, not a contract.
const events = import.meta.glob('../../../halotasks-server/src/utils/projectActivityEvents.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const types = import.meta.glob('../../../halotasks-server/src/utils/projectActivityTypes.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const eventsSource = Object.values(events)[0];
const typesSource = Object.values(types)[0];

describe('the pinned activity answers against the server source', () => {
  it('the server source is readable from here', () => {
    expect(eventsSource).toBeTruthy();
    expect(typesSource).toBeTruthy();
  });
  it('the backlog code and message are the server constants', () => {
    expect(eventsSource).toContain(`export const ACTIVITY_BACKLOG = '${ACTIVITY_BACKLOG.code}';`);
    expect(eventsSource).toContain(`export const ACTIVITY_BACKLOG_MESSAGE = '${ACTIVITY_BACKLOG.message}';`);
  });
  it('every kind the client knows is written in the server list, and the server lists no other', () => {
    const written = [...typesSource.matchAll(/'([a-z]+\.[a-z]+)'/g)].map((m) => m[1]);
    expect([...new Set(written)].sort()).toEqual([...ACTIVITY_TYPES].sort());
  });
});
