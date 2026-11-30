#!/usr/bin/env node
'use strict';
// Team/Projects P3 changelog entry. Run once from the repository root, after applying issue-p3-code.patch:
//   node path/to/add-p3-changelog.js
// Idempotent: .logs and docs/logs.md are checked and updated separately, so a rerun (or a half-done run) is safe.
// .logs lastUpdated never moves backwards.
const fs = require('fs');
const path = require('path');

const root = process.cwd();
const logsPath = path.join(root, '.logs');
const markdownPath = path.join(root, 'docs/logs.md');
const { insertChangelogEntry } = require(path.join(root, 'scripts/changelog-markdown.js'));

const entry = {
  "date": "2026-11-30",
  "category": "Feature",
  "title": "Project invitations and membership lifecycle behind PROJECTS_ENABLED (Team/Projects P3)",
  "description": "Team/Projects P3. Server only, off unless PROJECTS_ENABLED=true. New ProjectInvite collection and routes to invite, list, revoke, accept, leave, remove a member and transfer ownership; no UI and no preview route. Send (including resend), revoke, accept, leave, remove and transfer are MongoDB transactions under one per-project lock with the permission check repeated inside, so they need a replica set (any Atlas cluster is one); a standalone mongod gets 503 TRANSACTIONS_UNAVAILABLE and nothing is written. Overlapping requests take effect in one order or the other; a send ordered after a revoke or removal is a new invitation. The invitation e-mail is sent only after the transaction commits; a failed or unknown delivery keeps the invitation. One active owner per project is also enforced by a partial unique index. Tokens are 32 random bytes, stored only as a SHA-256 hash, sent in the URL fragment, single use, valid 7 days. Only the account with the invited e-mail can accept, which replaces that part of D11; registration does not verify e-mail, so this does not protect an address that has no account yet. Leaving or removal revokes pending invitations, repeating a removal (also of someone who left) revokes any sent since, and an older invitation cannot bring the person back. Limits: 25 members and 100 unexpired pending invitations, both held under the lock, and new rate limits. Known edges, including rename/archive already in flight across an ownership transfer, are listed in docs/context.md. Tested locally: server suite 3308 passed, 256 skipped, 0 failed tests (90 files: 73 ran, 17 api.routes and real-MongoDB files could not start because the MongoDB download is blocked); server typechecks and build clean; client 107 files / 2134 tests and build clean; 45 mutation checks, 43 caught and 2 survivors that are each backed by a second guard. Not run here: projectInvitations.realmongo.test.ts (23 tests) and projectTransactions.standalone.realmongo.test.ts (1 test), typechecked only. They are the CI gate for transactions, the lock, concurrency and the unique indexes.",
  "files": [
    "docs/context.md",
    "halotasks-server/.env.example",
    "halotasks-server/src/app.ts",
    "halotasks-server/src/config/projectLimits.ts",
    "halotasks-server/src/config/rateLimits.ts",
    "halotasks-server/src/middleware/rateLimit.ts",
    "halotasks-server/src/middleware/rateLimiters.ts",
    "halotasks-server/src/models/Project.model.ts",
    "halotasks-server/src/models/ProjectMember.model.ts",
    "halotasks-server/src/routes/project.routes.ts",
    "halotasks-server/src/utils/projectPermissions.ts",
    "halotasks-server/src/utils/projectValidators.ts",
    "halotasks-server/tests/emailReminderBoundaries.test.ts",
    "halotasks-server/tests/helpers/projectDoubles.ts",
    "halotasks-server/tests/projects.flag.test.ts",
    "halotasks-server/tests/projects.routes.test.ts",
    "halotasks-server/tests/projects.structure.test.ts",
    "halotasks-server/src/controllers/projectMembership.controller.ts",
    "halotasks-server/src/models/ProjectInvite.model.ts",
    "halotasks-server/src/routes/invitation.routes.ts",
    "halotasks-server/src/services/membershipTransaction.ts",
    "halotasks-server/src/services/projectInvites.ts",
    "halotasks-server/src/services/projectMembership.ts",
    "halotasks-server/src/utils/invitationMessage.ts",
    "halotasks-server/src/utils/inviteToken.ts",
    "halotasks-server/tests/invitationMessage.test.ts",
    "halotasks-server/tests/projectInvitations.realmongo.test.ts",
    "halotasks-server/tests/projectInvitations.routes.test.ts",
    "halotasks-server/tests/projectTransactions.standalone.realmongo.test.ts"
  ],
  "priority": "high",
  "status": "completed"
};

// Read everything before writing anything.
const logsText = fs.readFileSync(logsPath, 'utf8');
const logs = JSON.parse(logsText);
const markdown = fs.readFileSync(markdownPath, 'utf8');

if (logs.entries.some((e) => e.title === entry.title)) {
  console.log('.logs: entry already present');
} else {
  logs.entries.unshift(entry);
  const previous = Date.parse(logs.lastUpdated) || 0;
  logs.lastUpdated = new Date(Math.max(previous, Date.now())).toISOString();
  fs.writeFileSync(logsPath, JSON.stringify(logs, null, 2) + (logsText.endsWith('\n') ? '\n' : ''));
  console.log('.logs: entry added');
}

if (markdown.split(/\r?\n/).includes(`#### ${entry.title}`)) {
  console.log('docs/logs.md: entry already present');
} else {
  fs.writeFileSync(markdownPath, insertChangelogEntry(markdown, entry));
  console.log('docs/logs.md: entry added');
}
