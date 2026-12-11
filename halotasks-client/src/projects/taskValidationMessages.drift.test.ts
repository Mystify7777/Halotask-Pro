import { describe, expect, it } from 'vitest';
import { TASK_DUE_DATE_REMOVED, TASK_VALIDATION_MESSAGES } from './taskWriteResponses';

// The client pins the server's task validation messages and the due-date-removed message from the server SOURCE (they are not in the
// contract file yet). This reads that source as text, so a changed, added or removed message fails here instead of silently turning a
// proven refusal into an "unknown outcome". It is a drift guard, not a contract: the real fix is to put the messages in
// halotasks-server/tests/contracts/projectTasks.json (a server change, later).
const validators = import.meta.glob('../../../halotasks-server/src/utils/projectTaskValidators.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const service = import.meta.glob('../../../halotasks-server/src/services/projectTasks.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const body = import.meta.glob('../../../halotasks-server/src/utils/requestBody.ts', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const source = Object.values(validators)[0];
const bodySource = Object.values(body)[0];
const serviceSource = Object.values(service)[0];

// Numbers and template pieces are compared as "#": the server writes `${TITLE_MAX_LENGTH}`, the client pins 200.
const norm = (text: string) => text.replace(/\$\{[^}]+\}|\d+/g, '#');
// Messages that come from lists of keys, or from another message, are not literals; the client pins their resolved forms.
const COMPUTED = /\$\{(list|key|parsedBase)|parsedBase\.message/;
// Query-string messages of the LIST route, which no write sends.
const QUERY_ONLY = /^(status must|known |The open list)/;

describe('the pinned task validation messages against the server source', () => {
  it('the server source is readable from here', () => {
    expect(source).toBeTruthy();
    expect(serviceSource).toBeTruthy();
    expect(bodySource).toBeTruthy();
  });

  it('every static message the server can give for a task body is pinned', () => {
    const literals = new Set<string>();
    for (const m of source.matchAll(/message: (['"`])((?:(?!\1)[^\\]|\\.)*)\1/g)) literals.add(m[2]);
    for (const m of source.matchAll(/^(?:export )?const [A-Z_]+ = (['"`])((?:(?!\1)[^\\]|\\.)*)\1;/gm)) literals.add(m[2]);
    const pinned = new Set(TASK_VALIDATION_MESSAGES.map(norm));
    const missing = [...literals].filter((text) => !COMPUTED.test(text) && !QUERY_ONLY.test(text) && !/^(\^|\\)/.test(text) && /[a-z ]{6,}/.test(text)).filter((text) => !pinned.has(norm(text)));
    // Anything left over is either a new server message (pin it) or a non-message constant (name it here on purpose).
    expect(missing.sort()).toEqual([]);
  });

  it('every static message the client pins is still in the server source', () => {
    // 'Request body must be a JSON object.' is the shared requestBody constant; 'Invalid task data' comes from the service.
    const text = norm(`${source}\n${bodySource}\n${serviceSource}`);
    const gone = TASK_VALIDATION_MESSAGES.filter((m) => !/^(Only |Provide at least)/.test(m)).filter((m) => !text.includes(norm(m)));
    expect(gone).toEqual([]);
  });

  it('the key lists inside the "Only ... can be sent" and "Provide at least" messages are the ones the client names', () => {
    expect(source).toMatch(/PROJECT_TASK_FIELDS = \[\s*'title',\s*'description',\s*'priority',\s*'tags',\s*'dueDate',\s*'dueTime'\s*\]/);
    expect(source).toMatch(/`Only \$\{list\(allowed\)\} can be sent`/);
    expect(source).toMatch(/`Provide at least one of \$\{list\(PROJECT_TASK_FIELDS\)\}`/);
  });

  it('the due-date-removed message is still the one the server sends', () => {
    expect(serviceSource).toContain(`message: '${TASK_DUE_DATE_REMOVED.message}'`);
    expect(serviceSource).toMatch(/code: TASK_DUE_DATE_REMOVED/);
  });
});
