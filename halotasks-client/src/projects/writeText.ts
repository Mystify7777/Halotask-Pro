import type { WritePhase } from './useProjectWrite';

/** What the person is told for each phase of a project write. One place, so every screen says the same thing. */
export const REFUSAL_TEXT = {
  forbidden: 'You no longer have permission to do that.',
  archived: 'This project is archived. Unarchive it first.',
  'member-not-found': 'That person is no longer a member of this project.',
  'owner-cannot-leave': 'Transfer ownership to another member before leaving.',
  'cannot-remove-self': "You can't remove yourself.",
  'already-owner': 'You already own this project.',
  unavailable: "This change isn't available on this server right now.",
  'invitation-not-found': 'That invitation is no longer pending.',
  'already-accepted': 'That invitation was already accepted.',
  'invite-limit': 'This project has 100 pending invitations. Revoke some first.',
  'invitations-unavailable': "Inviting isn't set up on this server.",
  'rate-limited': 'Too many invitations for now. Try again later.',
  'task-not-found': 'That task is no longer there.',
  'task-limit': 'This project has 500 open tasks. Close or delete some first.',
  'mutation-id-reused': 'That change was already sent in another form. Check the task and try again.',
  busy: 'The task kept changing, so nothing was changed. Try again.',
  'due-date-removed': 'Its due date was removed while you were editing. Nothing was changed.',
  conflict: 'Someone else changed this task while you were editing. Nothing was changed.',
  'assignee-not-member': 'Only a current member of this project can be assigned.',
  'assignee-limit': 'A task can have at most 20 assignees. Unassign someone first.',
  'assignee-not-found': "That person isn't assigned to this task any more.",
  'activity-backlog': 'Nothing was changed: the change could not be recorded right now. Try again in a moment.',
} as const;

export function writePhaseText(
  phase: WritePhase,
  words: { sending: string; done: string; gone?: string; notApplied?: string; refusals?: Partial<Record<keyof typeof REFUSAL_TEXT, string>>; unresolved?: { unread: string; differs: string } },
): string | null {
  switch (phase.kind) {
    case 'sending': return words.sending;
    case 'done': return words.done;
    case 'refused': return phase.reason === 'invalid' ? phase.message : words.refusals?.[phase.reason] ?? REFUSAL_TEXT[phase.reason];
    case 'gone': return words.gone ?? "You're no longer a member of this project.";
    case 'feature-off': return "Projects aren't available on this server.";
    case 'not-applied': return words.notApplied ?? "That change doesn't appear to have been made. You can try again.";
    case 'unresolved':
      return phase.seen === 'differs'
        ? words.unresolved?.differs ?? "We checked again and the project doesn't show the change yet, but it may still arrive. "
        : words.unresolved?.unread ?? "We couldn't confirm whether the change was made. ";
    default: return null;
  }
}
