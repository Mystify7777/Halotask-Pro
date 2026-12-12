#!/usr/bin/env node
/**
 * Adds the P5e (project tasks, client assignments) changelog entry to .logs and docs/logs.md.
 * Run from the repository root AFTER applying p5e-client-assignments.patch:  node add-p5e-changelog.js
 * Idempotent: each file is checked separately (an entry with this title is never added twice), and `.logs` lastUpdated never
 * moves backwards. Figures are from the final run of the patch on origin/main 07a135b.
 */
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const { insertChangelogEntry } = require(path.join(root, 'scripts', 'changelog-markdown'));

const entry = {
  date: '2026-12-12',
  category: 'Feature',
  title: 'Project tasks, client assignments: assign, unassign, own status, everyone-done hint (Team/Projects P5e)',
  description:
    "Client only; no server change. Assign, unassign and set an assignee's own status on the open tasks of a project, plus a read-time 'everyone is done' hint (D5.6). No restore UI (Q7). Controls appear only when the open list, the project answer and the members list are all fresh server answers of this session, the project is not archived, the browser is online and no write is in flight or unconfirmed; closed tasks and saved copies show who is assigned but offer no controls. Writes are the contract's target-state routes (PUT and DELETE with no body, PATCH with exactly {status}), no mutation id, all idempotent: after an unknown outcome a whole-response re-read of the task shows whether the person is assigned / not assigned / has that status, and 'not applied' offers a manual retry of the exact same request. The P5d follow-up lock applies: while an attempt is unconfirmed every other write control is locked, so two different assignment writes cannot reorder. A 200 counts only as exactly {task} for this project, not deleted, showing the wanted state for that person. Pinned refusals from the contract: 400 ASSIGNEE_NOT_A_MEMBER, 409 ASSIGNEE_LIMIT_REACHED, 404 Assignee not found, plus the shared task not found, busy, rate limit, forbidden, archived and project gone; anything else is an unknown outcome. The picker lists fresh members minus those already assigned; an assignee changes their own status, an Owner anyone's. The hint is computed when the task is shown, never stored or sent, and closes nothing. Known limits: assignments are read-only on closed tasks in the UI (the server allows a status change there, D5.3); the same-person-twice race is a harmless no-op; Chromium only; the assignee list order is the server's. Verification: client suite 146 files / 3,213 tests passed on a clean export of origin/main 07a135b with the case-collision fix (p5d-fix-case-collision-taskform.patch) and this patch; tsc --noEmit and the production build passed; 33 mutation checks, 30 caught (3 after new tests) and 3 equivalent (UI-unreachable defensive guards inside the page's assigned() helper); real Chromium against a faked API on the production build: 13 of 13 checks (assign, unassign, own and owner status, hint, refusal, lost-but-applied with one PUT, lost-and-locked with same-request retry, offline, archived, only project and health requests). Mocked: the HTTP service in page tests (the contract test replays through the real apiClient). Not run in a browser: the dev server and the 45 s poll. Needs a real server: nothing new (CI covers the server contract and real MongoDB).",
  files: [
    'docs/context.md',
    'halotasks-client/src/projects/ProjectTasksPage.assign.test.tsx',
    'halotasks-client/src/projects/ProjectTasksPage.test.tsx',
    'halotasks-client/src/projects/ProjectTasksPage.tsx',
    'halotasks-client/src/projects/assignmentResponses.ts',
    'halotasks-client/src/projects/projectAssignmentOps.test.ts',
    'halotasks-client/src/projects/projectAssignmentOps.ts',
    'halotasks-client/src/projects/projectAssignments.contract.test.ts',
    'halotasks-client/src/projects/projectResponses.ts',
    'halotasks-client/src/projects/projectService.ts',
    'halotasks-client/src/projects/projectTaskOps.ts',
    'halotasks-client/src/projects/projectTaskWrites.structure.test.ts',
    'halotasks-client/src/projects/projectUrls.ts',
    'halotasks-client/src/projects/writeText.ts',
  ],
  priority: 'high',
  status: 'completed',
};

const logsPath = path.join(root, '.logs');
const markdownPath = path.join(root, 'docs', 'logs.md');
const logs = JSON.parse(fs.readFileSync(logsPath, 'utf8'));
const markdown = fs.existsSync(markdownPath) ? fs.readFileSync(markdownPath, 'utf8') : null;

let changed = false;
if (logs.entries.some((e) => e.title === entry.title)) {
  console.log('.logs: entry already present, left as is');
} else {
  logs.entries.unshift(entry);
  const now = new Date().toISOString();
  if (!logs.lastUpdated || now > logs.lastUpdated) logs.lastUpdated = now; // never backwards
  fs.writeFileSync(logsPath, JSON.stringify(logs, null, 2));
  console.log('.logs: entry added');
  changed = true;
}

if (markdown === null) {
  console.log('docs/logs.md: not found, skipped');
} else if (markdown.includes(entry.title)) {
  console.log('docs/logs.md: entry already present, left as is');
} else {
  fs.writeFileSync(markdownPath, insertChangelogEntry(markdown, entry));
  console.log('docs/logs.md: entry added');
  changed = true;
}
console.log(changed ? 'Done.' : 'Nothing to do.');
