import { describe, expect, it } from 'vitest';
import { activityText, FORMER_PERSON } from './activityText';
import { ACTIVITY_TYPES } from './projectActivityReads';
import { makeEntry, PERSON_B } from './testActivity';

describe('one sentence per kind of entry', () => {
  it('every type has a sentence naming the actor', () => {
    for (const type of ACTIVITY_TYPES) expect(activityText(makeEntry(1, type, { target: PERSON_B }))).toMatch(/^Ann /);
  });
  it.each([
    ['task.created', 'Ann created “Write”'],
    ['task.edited', 'Ann edited “Write” (title)'],
    ['task.assigned', 'Ann assigned “Write” to Bob'],
    ['task.unassigned', 'Ann unassigned Bob from “Write”'],
    ['assignment.status', "Ann set Bob's status on “Write” to doing"],
    ['project.created', 'Ann created the project “Apollo”'],
    ['project.updated', 'Ann changed the project settings (name)'],
    ['invite.sent', 'Ann sent an invitation'],
    ['member.removed', 'Ann removed Bob from the project'],
    ['owner.transferred', 'Ann made Bob the owner'],
  ] as const)('%s', (type, text) => {
    expect(activityText(makeEntry(1, type, { target: PERSON_B }))).toBe(text);
  });
  it('a person who changed their own status', () => {
    expect(activityText(makeEntry(1, 'assignment.status'))).toBe('Ann marked “Write” as doing');
  });
  it('an account that no longer existed is a former member', () => {
    expect(activityText(makeEntry(1, 'member.left', { actor: { id: 'a'.repeat(24), name: '' } }))).toBe(`${FORMER_PERSON} left the project`);
  });
  it('shows no e-mail address and no changed value', () => {
    expect(activityText(makeEntry(1, 'invite.sent'))).not.toMatch(/@/);
  });
});
