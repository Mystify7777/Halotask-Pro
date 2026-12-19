#!/usr/bin/env node
/**
 * Adds the P8a ordering changelog entry to .logs and docs/logs.md.
 * Run from the repository root AFTER applying p8a-ordering.patch:  node add-p8a-ordering-changelog.js
 * Idempotent: each file is checked separately; `.logs` lastUpdated never moves backwards.
 */
const fs = require('fs');
const path = require('path');
const root = process.cwd();
const { insertChangelogEntry } = require(path.join(root, 'scripts', 'changelog-markdown'));

const entry = {
  date: '2026-12-19',
  category: 'Security',
  title: 'Push endpoint ordering by client sequence, with a release tombstone (P8a follow-up)',
  description:
    "Closes the documented residual of the P8a sign-out release: a subscribe request that outlasted the 4 s bound was still applied by the server after the release gave up, leaving the signed-out account the owner of the endpoint. Every /api/push/subscribe and /api/push/unsubscribe the client sends now carries seq (wall-clock milliseconds made strictly increasing per tab; the sign-out release takes its seq when sign-out starts, so every subscribe of the ending session is lower). The server applies an operation on an endpoint only if it is newer: PushEndpointOwner keeps the seq of the request that set it and an owner write only matches an older record (otherwise the unique index rejects it: stale), and a release writes a tombstone, the new PushEndpointRelease collection (one document per endpoint hash and account, highest seq via $max, unique, TTL 7 days), BEFORE it deletes the owner record, so a subscribe of that account with a seq not above it is ignored even when there was no record to delete. A subscribe re-reads the tombstone after its owner write and undoes itself (record and stored copy) if a release landed in between, so every arrival order ends in the state the sequences dictate. A stale request is answered 200 { ok: true, applied: false }. seq is optional: a request without one behaves exactly as before; a malformed or more-than-a-day-ahead seq is a 400. Because the server orders, the client release no longer waits for in-flight subscribe requests (the pendingSubscribePosts set and wait loop are removed) and is sent at once, so the 4 s bound can no longer drop it. Not changed: the cross-tab policy (sign-out releases server-side only), the relay, project delivery. Tests: ordering route tests against in-memory doubles (every order of subscribe, release and another account's subscribe, the in-between interleavings, legacy requests, validation), sequence validator, client sequence and release tests (the old wait tests rewritten), a real-MongoDB suite (CI-gated: indexes, all permutations, concurrent runs). 24 mutants run outside the repo, 22 caught, 2 equivalent (the subscribe pre-check is redundant with the post-write re-check by design). Known limits: the real-MongoDB suite could not run in the authoring sandbox (MongoDB download blocked); a release that never reaches the server (offline, tab killed) is still never recorded; two tabs creating a request in the same millisecond can tie (first to arrive wins); a client clock set far back loses to older records of its own browser until it catches up.",
  files: [
    'docs/context.md',
    'halotasks-client/src/hooks/usePushSubscription.ts',
    'halotasks-server/src/controllers/push.controller.ts',
    'halotasks-server/src/models/PushEndpointRelease.model.ts',
    'halotasks-server/src/utils/pushOwnership.ts',
    'halotasks-server/src/utils/pushSequence.ts',
  ],
  priority: 'high',
  status: 'completed',
};

const logsPath = path.join(root, '.logs');
const markdownPath = path.join(root, 'docs', 'logs.md');
const logs = JSON.parse(fs.readFileSync(logsPath, 'utf8'));
const markdown = fs.existsSync(markdownPath) ? fs.readFileSync(markdownPath, 'utf8') : null;
let changed = false;
if (logs.entries.some((e) => e.title === entry.title)) console.log('.logs: entry already present, left as is');
else {
  logs.entries.unshift(entry);
  const now = new Date().toISOString();
  if (!logs.lastUpdated || now > logs.lastUpdated) logs.lastUpdated = now;
  fs.writeFileSync(logsPath, JSON.stringify(logs, null, 2));
  console.log('.logs: entry added');
  changed = true;
}
if (markdown === null) console.log('docs/logs.md: not found, skipped');
else if (markdown.includes(entry.title)) console.log('docs/logs.md: entry already present, left as is');
else {
  fs.writeFileSync(markdownPath, insertChangelogEntry(markdown, entry));
  console.log('docs/logs.md: entry added');
  changed = true;
}
console.log(changed ? 'Done.' : 'Nothing to do.');
