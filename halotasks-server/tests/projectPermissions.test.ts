import { describe, expect, it } from 'vitest';
import { can, MEMBER_STATUSES, PROJECT_ACTIONS, PROJECT_ROLES, PROJECT_STATUSES, type ProjectAction } from '../src/utils/projectPermissions';

// Issue #70: every role x action x project status, written out by hand so a change to the rules has to change this table.

type Row = [ProjectAction, boolean, boolean, boolean, boolean];

//  action                   owner/active  owner/archived  member/active  member/archived
const TABLE: Row[] = [
  ['project.read',            true,  true,  true,  true],
  ['project.update',          true,  false, false, false],
  ['project.archive',         true,  true,  false, false],
  ['member.invite',           true,  false, false, false],
  ['member.remove',           true,  false, false, false],
  ['task.create',             true,  false, true,  false],
  ['task.update',             true,  false, true,  false],
  ['task.assign',             true,  false, true,  false],
  ['task.close',              true,  false, true,  false],
  ['assignment.update-own',   true,  false, true,  false],
  ['task.delete',             true,  false, true,  false],
  ['activity.read',           true,  true,  true,  true],
];

const CASES = TABLE.flatMap(([action, ownerActive, ownerArchived, memberActive, memberArchived]) => [
  ['owner', action, 'active', ownerActive],
  ['owner', action, 'archived', ownerArchived],
  ['member', action, 'active', memberActive],
  ['member', action, 'archived', memberArchived],
] as const);

describe('can()', () => {
  it('the table covers the whole action set, the two roles and the two statuses', () => {
    expect(TABLE.map(([action]) => action)).toEqual([...PROJECT_ACTIONS]);
    expect([...PROJECT_ROLES]).toEqual(['owner', 'member']);
    expect([...PROJECT_STATUSES]).toEqual(['active', 'archived']);
    expect([...MEMBER_STATUSES]).toEqual(['active', 'left', 'removed']);
    expect(CASES).toHaveLength(48);
  });

  it('has no hard-delete or purge action', () => {
    expect(PROJECT_ACTIONS.filter((a) => /project\.delete|purge/.test(a))).toEqual([]);
  });

  it.each(CASES)('%s %s on %s -> %s', (role, action, status, allowed) => {
    expect(can({ role }, action, { status })).toBe(allowed);
  });

  it.each(['admin', 'viewer', '', 'Owner', 'toString', '__proto__'])('unknown role %j may do nothing', (role) => {
    for (const action of PROJECT_ACTIONS) for (const status of PROJECT_STATUSES) expect(can({ role }, action, { status })).toBe(false);
  });

  it.each(['deleted', '', 'Active', undefined as unknown as string])('unknown project status %j allows nothing', (status) => {
    for (const role of PROJECT_ROLES) for (const action of PROJECT_ACTIONS) expect(can({ role }, action, { status })).toBe(false);
  });

  it('an unknown action is refused, even for an owner', () => {
    expect(can({ role: 'owner' }, 'project.delete' as ProjectAction, { status: 'active' })).toBe(false);
  });
});
