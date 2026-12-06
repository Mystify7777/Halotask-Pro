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
} as const;

export function writePhaseText(phase: WritePhase, words: { sending: string; done: string; gone?: string }): string | null {
  switch (phase.kind) {
    case 'sending': return words.sending;
    case 'done': return words.done;
    case 'refused': return phase.reason === 'invalid' ? phase.message : REFUSAL_TEXT[phase.reason];
    case 'gone': return words.gone ?? "You're no longer a member of this project.";
    case 'feature-off': return "Projects aren't available on this server.";
    case 'not-applied': return "That change doesn't appear to have been made. You can try again.";
    case 'unresolved':
      return phase.seen === 'differs'
        ? "We checked again and the project doesn't show the change yet, but it may still arrive. "
        : "We couldn't confirm whether the change was made. ";
    default: return null;
  }
}
