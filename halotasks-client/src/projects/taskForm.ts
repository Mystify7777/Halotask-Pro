import type { TaskCreateBody, TaskUpdateBody } from './projectService';
import { TASK_LIMITS } from './projectTaskReads';
import type { ProjectTask, TaskPriority } from './types';

/** What the task form holds as typed text, and how it becomes a request (P5d). Pure: no clock, no zone, no Date anywhere. */
export type TaskDraft = { title: string; description: string; priority: TaskPriority; tags: string; dueDate: string; dueTime: string };

export const EMPTY_DRAFT: TaskDraft = { title: '', description: '', priority: 'medium', tags: '', dueDate: '', dueTime: '' };

export const draftOf = (task: ProjectTask): TaskDraft => ({
  title: task.title,
  description: task.description,
  priority: task.priority,
  tags: task.tags.join(', '),
  dueDate: task.dueDate === null ? '' : task.dueDate.slice(0, 10),
  dueTime: task.dueTime ?? '',
});

/** `a, b ,,c` -> ['a','b','c'] (blank entries dropped, duplicates kept out, order kept). */
export const parseTags = (text: string): string[] => {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of text.split(',')) {
    const tag = part.trim();
    if (tag !== '' && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const realDay = (text: string): boolean => {
  if (!DAY.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const longest = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return m >= 1 && m <= 12 && d >= 1 && d <= longest;
};

/** The first thing wrong with the draft, in words, or null. The server checks the same rules again. */
export function draftProblem(draft: TaskDraft): string | null {
  const title = draft.title.trim();
  if (title === '') return 'Give the task a title.';
  if (title.length > TASK_LIMITS.titleMaxLength) return `The title can be at most ${TASK_LIMITS.titleMaxLength} characters.`;
  if (draft.description.trim().length > TASK_LIMITS.descriptionMaxLength) return `The description can be at most ${TASK_LIMITS.descriptionMaxLength} characters.`;
  const tags = parseTags(draft.tags);
  if (tags.length > TASK_LIMITS.tagsMaxCount) return `A task can have at most ${TASK_LIMITS.tagsMaxCount} tags.`;
  if (tags.some((tag) => tag.length > TASK_LIMITS.tagMaxLength)) return `A tag can be at most ${TASK_LIMITS.tagMaxLength} characters.`;
  if (draft.dueDate !== '' && !realDay(draft.dueDate)) return 'Enter the due date as a real day.';
  if (draft.dueTime !== '' && !TIME.test(draft.dueTime)) return 'Enter the due time as hours and minutes.';
  if (draft.dueTime !== '' && draft.dueDate === '') return 'A due time needs a due date.';
  return null;
}

/** The create request: the title always, every other field only when it was set. */
export function createBody(draft: TaskDraft, mutationId: string): TaskCreateBody {
  const description = draft.description.trim();
  const tags = parseTags(draft.tags);
  return {
    mutationId,
    title: draft.title.trim(),
    ...(description !== '' ? { description } : {}),
    priority: draft.priority,
    ...(tags.length > 0 ? { tags } : {}),
    ...(draft.dueDate !== '' ? { dueDate: draft.dueDate } : {}),
    ...(draft.dueDate !== '' && draft.dueTime !== '' ? { dueTime: draft.dueTime } : {}),
  };
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((tag, i) => tag === b[i]);

/**
 * The edit request for `task` (the task as it was when the person began editing): only the fields that changed, and `base` holding
 * what each of those fields was then (#62), so the server can tell whether someone else changed the same field since. A cleared due
 * date or time is sent as null. Null when nothing changed.
 */
export function updateBody(task: ProjectTask, draft: TaskDraft, mutationId: string): TaskUpdateBody | null {
  const body: TaskUpdateBody = { mutationId };
  const base: Record<string, unknown> = {};
  const was = draftOf(task);
  const title = draft.title.trim();
  const description = draft.description.trim();
  const tags = parseTags(draft.tags);
  if (title !== task.title) { body.title = title; base.title = task.title; }
  if (description !== task.description) { body.description = description; base.description = task.description; }
  if (draft.priority !== task.priority) { body.priority = draft.priority; base.priority = task.priority; }
  if (!sameList(tags, task.tags)) { body.tags = tags; base.tags = [...task.tags]; }
  if (draft.dueDate !== was.dueDate) { body.dueDate = draft.dueDate === '' ? null : draft.dueDate; base.dueDate = was.dueDate === '' ? null : was.dueDate; }
  const timeWanted = draft.dueDate === '' ? '' : draft.dueTime;
  if (timeWanted !== was.dueTime) { body.dueTime = timeWanted === '' ? null : timeWanted; base.dueTime = was.dueTime === '' ? null : was.dueTime; }
  if (Object.keys(base).length === 0) return null;
  return { ...body, base };
}

/** A conflicting value in words. Dates are the day as entered; times as entered. */
export function showValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '(none)';
  if (Array.isArray(value)) return value.length === 0 ? '(none)' : value.join(', ');
  if (field === 'dueDate' && typeof value === 'string') return value.slice(0, 10);
  return String(value);
}
