#!/usr/bin/env node
// Idempotent changelog entry for Issue #80. Run from the repo root: node /path/changelog-issue-80.js
// .logs and docs/logs.md are checked separately; lastUpdated never moves backwards.
const fs = require('fs');
const path = require('path');
const root = process.cwd();

const entry = {
  date: '2026-12-21',
  category: 'Frontend',
  title: 'Search box for the time zone selector (Issue #80)',
  description: 'The Settings time zone list holds every zone the runtime knows (about 420), grouped by region, which is hard to scan. A search box above the selector now narrows it as the person types, locally and with no request. A zone matches when every typed word appears in its identifier ("asia/kolkata"), its identifier with underscores read as spaces ("new york"), or the runtime\'s own long name ("india standard time", which is how "India" finds Asia/Kolkata); words match in any order and case is ignored. Many runtimes still list renamed zones (Asia/Calcutta, Europe/Kiev, Asia/Saigon and seven more), so a small table of modern spellings is added to the SEARCH text only (timeZone.ts MODERN_NAME_ALIASES): typing Kolkata finds the zone the list calls Calcutta, and what is listed, selected and saved is unchanged. The currently selected zone and the "Use this device" option always stay in the list, so filtering can never change or drop the choice; a draft picked from one search survives changing the search text. A polite live region says how many zones match, or that none do and the selection is unchanged. Clear and Escape restore the full list; the search box comes before the selector in tab order. New in utils/timeZone.ts: timeZoneSearchText and timeZoneMatchesQuery (cached per zone). Tests: components/settings/TimeZoneSetting.search.test.tsx (26 cases: identifier, city, country name, no match, selecting a filtered result and saving it, selection kept while filtering, clear restores, grouping, keyboard) and one existing accessibility test updated for the new tab order; 4 mutants run outside the repo, all caught. Client suite 173 files / 3646 tests passed, tsc clean, also run under two other process time zones. Not run here: a real browser, and the search is not wired into any selector other than Settings. Known limit: Intl.supportedValuesOf still lists the old spellings, so the list itself still shows "Asia/Calcutta" even when you search "Kolkata".',
  files: [
    'halotasks-client/src/components/settings/TimeZoneSetting.tsx',
    'halotasks-client/src/utils/timeZone.ts',
    'halotasks-client/src/styles/app.css',
    'halotasks-client/src/components/settings/TimeZoneSetting.search.test.tsx',
    'halotasks-client/src/components/settings/TimeZoneSetting.test.tsx'
  ],
  priority: 'low',
  status: 'completed'
};

const logsPath = path.join(root, '.logs');
const data = JSON.parse(fs.readFileSync(logsPath, 'utf8'));
if (data.entries.some((e) => e.title === entry.title)) {
  console.log('.logs: already has the entry');
} else {
  data.entries.unshift(entry);
  const now = new Date().toISOString();
  if (!data.lastUpdated || now > data.lastUpdated) data.lastUpdated = now;
  fs.writeFileSync(logsPath, JSON.stringify(data, null, 2));
  console.log('.logs: entry added');
}

const mdPath = path.join(root, 'docs/logs.md');
const md = fs.readFileSync(mdPath, 'utf8');
if (md.includes(entry.title)) {
  console.log('docs/logs.md: already has the entry');
} else {
  // Not insertChangelogEntry: main's logs.md already has 13 scattered "### December 2026" headings and no December
  // in the jump list, and that helper would rewrite the jump list. Put the entry at the top of the LAST December
  // section (where the newest entry, the PR 97 review, sits) and touch nothing else.
  const eol = md.includes('\r\n') ? '\r\n' : '\n';
  const lines = md.split(/\r?\n/);
  let idx = -1;
  lines.forEach((l, i) => { if (l.trim() === '### December 2026') idx = i; });
  if (idx === -1) throw new Error('no December 2026 heading in docs/logs.md');
  const block = [
    '#### ' + entry.title, '',
    `**${entry.date} · ${entry.category} · ${entry.status} · Priority: ${entry.priority}**`, '',
    entry.description, ''
  ];
  lines.splice(idx + 2, 0, ...block);
  fs.writeFileSync(mdPath, lines.join(eol));
  console.log('docs/logs.md: entry added');
}
