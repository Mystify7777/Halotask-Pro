import type { ActivityEntry } from './types';

export const FORMER_PERSON = 'A former member';
const who = (person: { name: string }): string => (person.name === '' ? FORMER_PERSON : person.name);
const quoted = (title: string | undefined): string => `“${title ?? ''}”`;
const fieldList = (fields: string[] | undefined): string => (fields && fields.length > 0 ? ` (${fields.join(', ')})` : '');

/** One sentence per entry. Built only from what the entry carries (names as recorded, never an e-mail address or a changed value). */
export function activityText(entry: ActivityEntry): string {
  const actor = who(entry.actor);
  const target = entry.target ? who(entry.target) : null;
  const title = quoted(entry.data.title);
  switch (entry.type) {
    case 'task.created': return `${actor} created ${title}`;
    case 'task.edited': return `${actor} edited ${title}${fieldList(entry.data.fields)}`;
    case 'task.closed': return `${actor} closed ${title}`;
    case 'task.reopened': return `${actor} reopened ${title}`;
    case 'task.deleted': return `${actor} deleted ${title}`;
    case 'task.restored': return `${actor} restored ${title}`;
    case 'task.assigned': return `${actor} assigned ${title}${target ? ` to ${target}` : ''}`;
    case 'task.unassigned': return `${actor} unassigned ${target ?? 'someone'} from ${title}`;
    case 'assignment.status':
      return target && entry.target?.id !== entry.actor.id
        ? `${actor} set ${target}'s status on ${title} to ${entry.data.status}`
        : `${actor} marked ${title} as ${entry.data.status}`;
    case 'project.created': return `${actor} created the project “${entry.data.name ?? ''}”`;
    case 'project.updated': return `${actor} changed the project settings${fieldList(entry.data.fields)}`;
    case 'project.archived': return `${actor} archived the project`;
    case 'project.unarchived': return `${actor} unarchived the project`;
    case 'invite.sent': return `${actor} sent an invitation`;
    case 'invite.revoked': return `${actor} withdrew an invitation`;
    case 'member.joined': return `${actor} joined the project`;
    case 'member.left': return `${actor} left the project`;
    case 'member.removed': return `${actor} removed ${target ?? 'a member'} from the project`;
    case 'owner.transferred': return `${actor} made ${target ?? 'another member'} the owner`;
  }
}
