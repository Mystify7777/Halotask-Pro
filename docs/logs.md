# HaloTaskPro Changelog & Logs

## ℹ️ Automated Changelog System

All changelog entries are tracked in **`.logs`** (machine-readable JSON format) and synced to this guide.

### 📝 Adding Entries

**Recommended method:**
```bash
node scripts/add-changelog.js
```

The generator adds the entry to `.logs` and inserts a matching, month-grouped entry in this Markdown file.

**Manual method:**
- If editing `.logs` directly, update this file as well. Direct JSON edits do not trigger a sync.
- Keep both files aligned: `.logs` is the machine-readable record; this file is the human-readable changelog.

---

## Format

Each Markdown entry uses:
- A level-four heading for the title.
- A metadata line in the form `YYYY-MM-DD · Category · status · Priority: value`.
- The description below the metadata, split into paragraphs when that improves readability.

Entries are grouped by month and sorted newest first, both by month and within each month. The generator preserves this format when adding new entries.

---

## Recent Updates

Entries are listed newest first. Each update has its own heading; date, category, status, and priority are separated from the description to make changes easier to scan.

### Jump to month

- [November 2026](#november-2026)
- [October 2026](#october-2026)
- [September 2026](#september-2026)
- [May 2026](#may-2026)

### November 2026

#### Server typecheck and concurrency test fixes after dependency refresh

**2026-11-27 · Bugfix · completed · Priority: medium**

Aligned the password-change concurrency test with the per-user limit of five requests, narrowed `ParsedTaskBody.priority` to `TaskPriority`, and preserved literal enum types in the completion migration fixture. Verification: server typecheck passed, full server suite passed (81 files; 3,005 tests passed, one todo), and server build passed.

#### Refreshed dependency lockfiles

**2026-11-27 · Config · completed · Priority: medium**

Updated the client and server package-lock files while leaving package.json declarations unchanged. Notable resolved versions include client Vite 8.0.8 to 8.4.0, Vitest 5.0.2 to 5.1.2, React Router 7.14.1 to 7.18.7 and Axios 1.15.0 to 1.21.1; server Mongoose 9.4.1 to 9.13.1, MongoDB driver 7.1.1 to 7.9.1 and Vitest 4.1.4 to 4.1.12. This records the refreshed dependency graph so installs remain reproducible under the existing declared version ranges. Verification: client tests (107 files / 2,134 tests) and build passed. Server tests: 80 files / 3,004 passed, one failed, one todo. The failure is the real-MongoDB password-change concurrency test: it sends 8 simultaneous requests through a per-user limiter capped at 5, so over-limit requests return 429 rather than the expected CAS 409/401. Server typecheck and build also fail under the refreshed lock because Mongoose 9.13.1's inferred schema enum types reject broad strings for task priority and completion source; the task._id errors cascade from the failed Task.create overload. Test typecheck reports these source issues plus two completion-migration fixtures with broad string source values. Changelog formatting tests passed.

#### Email reminders and digest as a server delivery channel (Issue #29)

**2026-11-17 · Feature · completed · Priority: high**

Issue #29. Opt-in email reminders (start-time, due-soon, overdue, work-session) and an opt-in daily digest, delivered by an external cron calling an authenticated, replay-safe POST /api/internal/email-reminders/run (EMAIL_REMINDER_CRON_SECRET, 32+ chars; unset = 404). Flow: pure engine (same semantics as the browser, parity vectors on both sides) -> preferences, quiet hours and a per-user 24 h cap -> durable EmailDelivery ledger claim -> emailService (SMTP -> Brevo) -> settle. Delivery is at-most-once after an ambiguous outcome (not exactly-once): a fallback happens only after a definite pre-acceptance failure; an ambiguous failure or an expired lease is recorded as unknown and never resent. Resend is replaced by Brevo; password reset keeps its any-failure fallback. Preferences are server-side (GET/PUT /api/user/email-reminders) with the account time zone by default and an explicit email zone override. Email never touches task CRUD (source-guarded) and logs carry only masked recipients and short codes. Client: EmailReminderSettings on the Reminders page. Fixed on the way: the EmailDelivery model re-registered when tests reload the app. Verification: full server suite without the MongoDB suites 61 files / 2596 tests, client suite 79 files / 1722 tests, both typechecks clean, 19 mutation checks, all killed (one survivor, the empty-messageId case, got a test). Review corrective: the daily cap is now enforced after the claim against the durable ledger (over-cap claims are released unsent, so the cap holds across server instances and never over-sends), and the delivery contract is worded as at-most-once after an ambiguous outcome, not exactly-once, with a Guaranteed / Not guaranteed list in docs/context.md. Not run here: the real-MongoDB ledger suite (typechecked only), real SMTP and Brevo delivery; run both in CI and staging.

#### Growth Tree: an offline completion keeps the day the user acted (Issue #24, G1)

**2026-11-16 · Bugfix · completed · Priority: high**

Issue #24 audit finding G1. The award was recorded under the server's receipt day, so tasks completed offline on Monday and Tuesday and delivered on Wednesday gave one active day and a streak of 1 (XP was right, the streak and health were wrong for exactly the offline-first user). Now `awardDayFor(completedAt, now)` (`utils/treeRules.ts`) picks the UTC day an award is recorded under from the completion event the server has already validated on PUT /api/tasks/:id and POST /api/tasks: the event's own day when it lies from 7 UTC days before today up to today, otherwise today (no event, a future or skewed event, or an event older than the window). The 7-day Growth Tree window is deliberately narrower than the CompletionRecord history window (90 days); a completion outside it is still a valid history record. The day is threaded through `awardTaskCompletion` into the atomic award, the capacity filter, the legacy-adoption reservation and the history_full check. XP (+10), the ledger, the caps, idempotency by task id, the standalone orphan endpoint (never awards) and the client are unchanged (the client's offline preview is computed at completion time, so its day already equals the event day; it stays display-only and the server's answer still replaces it). Documented in docs/context.md: the server-authoritative rule, the bounded window, no daily reward cap, orphaned completions earn no XP. Verification: focused Growth Tree and task tests 463 (43 new), full server suite without the MongoDB suites 49 files / 2325 tests, server typecheck (src and tests) clean, 15 mutation checks all killed. The real-MongoDB suites (a new case block in treeAward.realmongo.test.ts) were typechecked only: MongoDB cannot be downloaded in the sandbox, so run them in CI.

#### Cold-start game on the sign-in pages opens only on request

**2026-11-15 · Bugfix · completed · Priority: high**

Issue #49 follow-up, audit of the fresh/incognito path. A visitor with no session is the sign-in flow in every server state by the launch design (not the waiting room), so /login, /register, /forgot-password and /reset-password reach BackendWarmup, which opened the Task Tapper by itself at the first failed probe and was the only place that said the server was waking. Now BackendWarmup shows a calm 'server is waking' notice in an always-mounted polite live region with 'Play while you wait' (the shared usePlayWhileYouWait), and the game opens only from that button. A healthy server shows nothing; a real recovery while it is open gives the ready beat and closes it; a failure closes it quietly and the existing alert takes over; a re-check leaves it open; a closed game never reopens. The waiting-room routing, readiness probing and the form are unchanged. 25 net new tests (all four routes x server unavailable / slow / ready / checking, explicit launch, Escape and focus, recovery, flicker, trusted session down and ready, a stronger ownership guard), 6 mutation checks all killed, browser check on a fresh context, axe clean. Client suite 77 files / 1683 tests, typecheck clean.

#### Cold-start game review fixes (source guard, recovery-count tests, stale #12 note)

**2026-11-15 · Bugfix · completed · Priority: medium**

Review fixes on the cold-start game patch. The source guard now looks for the component's name instead of one import syntax, so double quotes, import()/lazy(), require and re-exports are all caught, and the overlay folder may not grow a barrel; a test pins the forms it must catch. Two explicit LaunchStatusLine tests: with the game open, the status flickers to checking-server and back with the recovery count unmoved and the game stays open (30 s each way); and a healthy-looking status with the count unmoved neither claims ready nor closes it. The stale #12 line saying forgot/reset are not wired now says Issue #49 wired them. The recovery rule is unchanged and stays in LaunchStatusLine, not in usePlayWhileYouWait. 4 net new tests, 2 mutation checks killed (a double-quoted import in DashboardPage; ready decided by the status instead of the count). Client suite 77 files / 1658 tests, typecheck clean.

#### Cold-start game opens only on request (dashboard auto-open removed)

**2026-11-15 · Bugfix · completed · Priority: high**

Issue #49 follow-up: the cold-start game no longer opens by itself on the working dashboard. The dashboard's own trigger (a 3 s timer in useDashboardSync that made DashboardPage open the Task Tapper) is removed; it fired even when the server was healthy (slow queue), contradicted the status line's 'you can keep working', and could reopen after being closed when the recovery reload restarted the timer. The game is now opened only by 'Play while you wait', added to the status line; the open/close/focus rule is shared (usePlayWhileYouWait) with the waiting room, whose behaviour is unchanged. If the server recovers while the game is open it closes with the 'ready' beat (a real recovery only); a closed game never reopens. The sign-in pages (Issue #12) are unchanged. 21 net new tests including the real DashboardPage in the real launch provider (the first three fail on the old code), a source guard on who may import the overlay, 12 mutation checks (all killed), browser check. Client suite 77 files / 1654 tests, typecheck clean.

#### Issue #48 phase 48D: Insights polish (pattern rules, accessibility, layout)

**2026-11-15 · Frontend · completed · Priority: medium**

Phase 48D of the Insights redesign: polish. (1) Weekday pattern rules: a best weekday is claimed only when it is clear, i.e. at least 4 known days per weekday, an average of at least 1, no more than 3 weekdays tied, and at least 1.5x the average of the other weekdays; a steady week no longer produces 'most tasks on every day'. The sentence now says how many known days of history it rests on and that it does not follow the chosen range. (2) Accessibility from a real axe-core pass in a browser (all four themes, 1280 and 320 px, every state): the 7-day view was invalid ARIA (aria-pressed together with role=listitem on a button), it is now a real list of list items each holding one button; the range toggle's active state, the Today card labels, the work-done card, today's day label and the day task durations failed contrast and now use theme tokens; day buttons get the app's focus ring; the headline is a polite live region so a range change is announced. No Insights violation remains; the app header and the floating XP orb (shared, not Insights) still report contrast failures. (3) Layout: the Insights page is one column (440 px, one variable, --insights-max-width) and the Today cards are two columns, all left-aligned (clickable cards are buttons, which centred their content while the others did not). 10 new tests, 11 mutation checks (all killed), keyboard walk-through (range, days, cards, table). Review follow-up: the pattern sentence reads "Based on N known days of history" (known days are a count, not a calendar span). Client suite 75 files / 1633 tests, typecheck clean.

#### Issue #48 phase 48C: Insights page around persistent trends

**2026-11-15 · Frontend · completed · Priority: medium**

Phase 48C of the Insights redesign: the page. The trend section now comes first (range toggle 7/30/90 days, default 30; a one-sentence headline; comparison with the previous period of the same length; completed, active days, work done and best day; bars per day or per week at 90 days; a View as table route; the 7-day view keeps the day buttons and the selected day's tasks), with calm loading, empty, partial-history, offline (7 days saved on the device; 30 and 90 are disabled) and retry states. Insights now has ONE source for today: the last point of the trend series feeds the Completed today and Work done today cards (until it loads they use the live task list), and the Completed today list says how many completions the live list no longer holds. The streak stays with the Growth Tree, the weekday pattern appears only with enough history, the all-time completion rate (a snapshot of whatever tasks still exist) is replaced by completed-in-range, and Insights no longer calls the 7-day card store. A successful toggle from a list refreshes the series. The reader gained a per-day task list from the same rows. The page is split into TrendSection and BacklogBreakdown; InsightModal gained an optional footnote. 53 new tests, 20 mutation checks (all killed), browser pass at 1280 and 320 px (no horizontal scroll, 44 px range buttons on phones, keyboard reachable day buttons and table). Review follow-up: the page no longer adds a second "Growth tree" heading (GrowthTree renders the only one). Client suite 75 files / 1623 tests, typecheck clean.

#### Issue #48 phase 48B: Insights history reader

**2026-11-14 · Frontend · in progress · Priority: medium**

Phase 48B of the Insights redesign: the history reader, with no UI. src/insights/dayPoints.ts (pure) turns the server's history rows or the device's 7 days into the DayPoints the trend model takes, and src/insights/trendHistory.ts loads them through the existing GET /api/history (one request for the 90 days ending on the device's local today, which serves the 7, 30 and 90-day ranges), with a 60 s in-memory cache, one shared request for concurrent callers, and a fallback to the 7 days the device holds when the browser is offline or the server does not answer usefully (coverage 'device-only', never presented as 90 days, never cached). A day is known from the first day with evidence of history onward; days before it are unknown, not zero. A server answer of the wrong length, dates or order is refused and falls back. The reader only reads: no PUT, no snapshot update, no reconcile, no new endpoint, and no change to offline/history.ts; an answer that arrives after the account changed is dropped. Findings: the server requires endDate to be today and answers at most 90 days, so a 90-day range has no earlier window to compare with (comparison reports previous-missing); the 90-day payload measured on synthetic data is about 53 KiB raw for 5 completions a day and 175 KiB for 20 a day (the server does not compress), so no counts-only query is justified. 53 new tests, 25 mutation checks (all killed). Client suite 72 files / 1569 tests, typecheck clean.

#### Issue #48 phase 48A: pure Insights trend model

**2026-11-14 · Frontend · in progress · Priority: medium**

Phase 48A of the Insights redesign: the pure trend model, with no UI, no API call, no storage and no new endpoint. src/insights/trend.ts takes already-normalised DayPoints (date, completed, minutes, known) from a future history reader and computes everything else: 7, 30 and 90-day windows, the previous window for comparison, totals, active days, best day, weekday averages and weekly buckets. known separates a real zero day from a day before recorded history; unknown days are left out of every count and a comparison that would need one is reported as unavailable (with the reason) instead of computed over a hole. The model never decides what today is or which timezone a day belongs to: the last point is today, and calendar arithmetic uses UTC date parts only, so DST and device timezone cannot change a result. Weekday averages need at least 4 known days of every weekday. A broken series (gap, duplicate, out of order, bad date, negative or fractional counts) is reported as invalid rather than charted. 71 new tests (including a source guard that the module imports nothing and never reads a clock, randomness, storage or the network), 23 mutation checks (22 killed, 1 equivalent). Client suite 70 files / 1516 tests, typecheck clean.

#### Issue #49 phase 49D: calm copy and accessibility pass

**2026-11-14 · Frontend · in progress · Priority: high**

Phase 49D of the server-unavailable launch work: calm copy and an accessibility pass, with no launch or auth policy change. When the server cannot be reached the dashboard no longer shows its red "Unable to load tasks" box: it shows a neutral note (what is saved on this device, and that tasks appear when the server is back), clears it by itself on the next good load, and still shows a real error when the server answers with one. The offline status line is now a permanent polite live region whose text comes and goes (so screen readers announce it), and its Check now button is 44 px tall on phones. Closing the Task Tapper from the waiting room returns focus to Play while you wait. The unused useRedirectIfAuthenticated hook was removed (a search found no importers). 13 new tests, 10 mutation checks (all killed), checked in a browser at 1280 and 320 px with the API blocked (no horizontal scroll, heading focus, Tab order, Escape). Client suite 69 files / 1445 tests.

#### Issue #49 phase 49C: launch routing, waiting room, status line, recovery

**2026-11-14 · Frontend · in progress · Priority: high**

Phase 49C of the server-unavailable launch work: routing, screens and runtime recovery on top of the launch decision. ProtectedRoute, the entry gate and the four public sign-in routes (through AuthEntryRoute) all obey decision.access only (app, hold, waiting-room, login), so a session the launch does not trust cannot reach protected content, step around the waiting room through a sign-in route, or bounce between a guard and the sign-in page. A trusted session opens the app even with the server down and shows one slim status line saying it keeps working and will sync; an unverified session gets a waiting room (explanation per cause, automatic re-checks, Check now, the existing data-free Task Tapper, Sign out) and moves on by itself when the server answers, with no reload. The dashboard re-syncs through its existing load when the server comes back, never twice just because it opened. A failed authenticated request that looks like an unreachable server only asks for one fresh readiness probe (at most once per 30 s, only while ready); the probe decides. The probe runs only where something uses the answer (a session exists, or sign-in, register and the two password-reset pages, which now show the Issue #12 warm-up); an anonymous visitor on the landing page asks nothing. 72 new tests, 24 mutation checks (23 killed, 1 equivalent), checked in a browser with the API blocked. Client suite 68 files / 1432 tests.

#### Issue #49 phase 49B: launch provider, one shared probe, session-scoped verdict

**2026-11-13 · Frontend · in progress · Priority: high**

Phase 49B of the server-unavailable launch work: the React lifecycle that feeds the launch decision, with no visible UI change. A single LaunchProvider above the routes owns ONE readiness probe (the existing useBackendReadiness, now taking an optional pacing; the default is the Issue #12 behaviour unchanged), the session-scoped verdict and the decision. The probe uses the growing, jittered gaps of probeDelayMs and, after the wait ends in error, a slow background re-check (about 30 s) so a server that comes back is noticed without a click; the phase stays error in the background and probes never overlap. BackendWarmup shows the provider's answer instead of starting a second probe (and keeps its own when rendered alone). The API client reports what the server said about a session: a success for a request that carried a bearer token is valid, a 401 is invalid; sign-in, registration, password reset and token-less calls never report. The provider stores it only through recordVerdict and reads it through verdictFor, in memory, dropping it whenever the session instance changes, so a rejection of user A is never inherited by user B, a late answer for A cannot change B, and signing in again with the same token starts unknown. A trusted session is re-classified at its token's own expiry. Known limits left for 49C: a server that goes down after being ready is not noticed yet, and every page load probes once. 31 new tests through the real provider, hook, auth store and API interceptors; 14 mutation checks (13 killed, 1 equivalent). Client suite 65 files / 1360 tests.

#### Issue #49 phase 49A: launch decision and probe pacing (pure logic)

**2026-11-13 · Frontend · in progress · Priority: high**

Phase 49A of the server-unavailable launch work: the launch decision as pure, side-effect-free functions, with no UI change. classifySession says what 'previously authenticated' means without the server: a decodable token with a numeric, finite, unexpired exp AND a stored account whose id is the token's userId (trusted); credentials that fail a check are unverified with a reason; no token is none. deriveLaunchState combines that with the server status (the existing readiness phases, every failure reason mapped explicitly, with the cause kept: browser offline, waking, timeout, unhealthy) and what the server has said about the session (unknown, valid, invalid) into one of six states (checking-server, revalidating, normal-online, offline-capable, waiting-room, auth-flow) and what may be shown (app, hold, waiting-room, login). 'checking-server' has two meanings told apart by access: a trusted session keeps the app mounted, an untrusted one holds with nothing protected. The server's verdict is scoped to one session (ScopedVerdict, verdictFor, recordVerdict): a rejection of user A is never inherited by user B, nothing survives sign-out, a late answer for A cannot change B, and a rejection is final for its session. probeDelayMs paces readiness probes (2 s growing 1.6x to a 15 s cap, +-20% jitter, 1 s floor). A review of the first version also found a real weakness in the existing isSessionTokenValid: it compared exp > now without a type check, so a string or one-element array exp was coerced and could read as unexpired; exp must now be a finite number (legitimate tokens are unaffected). 'trusted' does not bypass server authorization: it only allows data already on the device while offline. Nothing is wired in yet (49B hoists the single readiness hook and stores the scoped verdict, 49C wires routes and UI). 76 new tests, including an exhaustive check over all 90 input combinations and pathological-token cases; 27 mutation checks, all killed or equivalent. Client suite 63 files / 1329 tests.

#### Issue #11: one clear look for every show/hide control

**2026-11-13 · Frontend · completed · Priority: medium**

The Filters and Summary buttons were borderless ghost buttons whose state was a ▲/▼ glyph inside the label, while Details and Completed used ▸/▾ with the opposite meaning, so the four show/hide controls looked and read differently and the toolbar ones were easy to miss. They now share one DisclosureToggle control: a bordered pill (Filters, Summary), a full-width bar with a count (Completed) and a quiet inline control (Details), each with a CSS chevron that points right when collapsed and down when expanded, and a label that never changes with state (Details used to switch to 'Hide details' and its accessible name to 'Show/Hide subtasks and description for ...'; it is now 'Details' and 'Details for "<title>"'), plus primary-colour emphasis when expanded that suits each variant, so state is never colour alone (the chevron turns and aria-expanded says it). The chevron is hidden from assistive technology and the accessible name no longer contains a glyph; state is announced through aria-expanded, aria-controls is only set while the region exists, and an active filter shows a dot plus 'Filters are active' text for screen readers. A real keyboard bug is fixed on the way: the collapsed filter and sync panels were clipped but their controls stayed in the tab order, they are now inert while collapsed. Filter selections, filtering logic, the open/closed state each caller owns and the layout are unchanged; reduced motion is respected. Client suite 61 files / 1253 tests.

#### Issue #47 phase 2F: mixed-day legacy completion repair

**2026-11-12 · Backend · completed · Priority: high**

The 2B migration used to skip any day that already had a CompletionRecord. After a 2E client completed one task on a day whose legacy snapshot held more, the day turned canonical and the other legacy tasks were never imported. The migration now repairs such a mixed day per task: a legacy task is covered when a record of the same task holds that local day in any status (canonical wins, revoked stays revoked); every uncovered task is imported as a migrated record with the same deterministic id a pure migration uses, in one transaction that re-reads the day, so reruns, concurrent runs and failures cannot duplicate or half-write. Runtime reads, legacy endpoints, DayHistory and the client are unchanged. Report gains rowsMixedToRepair, rowsMixedAlreadyCovered and recordsCoveredByCanonical. Server suite 49 files / 2282 tests without the MongoDB suites; 23 mutation checks, all killed.

#### Issue #47 phase 2E: client completion-event pipeline

**2026-11-11 · Frontend · completed · Priority: high**

The client now sends completion events to the existing canonical server API. Completing or re-opening a task creates ONE event at the moment of the transition (completionId, completedAt, device UTC offset at that instant, plus a title/estimate snapshot) from the task's latest state. Online it rides the existing task write; offline it is stored as a new `completion` entry in the existing sync queue, which never merges with other entries, survives a delete of its task, and is stored once per event. Replay sends it on the task write, or to POST /api/completion-events when the task is gone, keeps it queued on a 409, and discards only a refused or malformed entry. Delivery is not acknowledgement: unreconciled, canonicalAckIds and canonicalSeen change only when a canonical history answer lists the task (Phase 2C/2D unchanged); after delivery the dashboard only asks for a history reconcile. A failed online completion write (no answer, 5xx, 408, 429, 401) queues the SAME event that was sent, so a lost response cannot become two completion ids; a permanent 4xx is not queued. Dashboard checkbox, bulk complete and the Insights toggle share one transition function. No server change, no Growth change, no legacy write path removed. 45 new tests (client suite 1243, server unchanged 2263), 20 mutation checks, all killed.

#### Issue #47 phase 2D: no legacy history writes for canonical days; recovery proven

**2026-11-10 · Frontend · completed · Priority: high**

The client now remembers that a day was answered canonically (internal canonicalSeen) and never writes it through the legacy PUT path: not when a later answer lacks `source` (older server), and not when another tab resolved the day while a push was already chosen (the stored day is re-checked right before sending). Non-canonical days and all other behaviour are unchanged; no completion-event pipeline, no read switch, no server change, and no write path removed. Device recovery is proven: after deleting the task and clearing local storage, a new session rebuilds the day from the server alone (client test), and a fresh server session reads identical history with no task document (server route test). 9 new tests, 6 mutation checks all killed.

#### Issue #47 phase 2C: client data layer for canonical history

**2026-11-10 · Frontend · completed · Priority: high**

The client history layer now understands days the server answers from CompletionRecords. GET /api/history gains one additive key per entry, `source` ('canonical'|'legacy'|'none'); the client parses it (missing or unknown = old behaviour). For a canonical day, reconcile lets the server win (also over a pending local copy and for an all-revoked zero day), never merges legacy data back, never pushes (a legacy PUT would be acknowledged and ignored), does not apply local removals, and keeps this device's own completions that the canonical day lacks in an internal `unreconciled` list (getUnreconciledCompletions) instead of dropping them. Legacy/none days, the 7-day mirror, snapshot derivation and legacy writes are unchanged, and consumers (Insights, Dashboard, SmartSections) still receive the exact old HistoryEntry shape. Not the read switch and not the retirement of legacy writes. Adds 12 client tests (canonical data layer), service parse tests, server `source` tests, 11 client mutation checks, and documents the contract and limits in docs/context.md. Review fix: a completion the canonical day listed while it stayed continuously completed on this device is acknowledged (canonicalAckIds), so a later remote revoke cannot turn it into an unreconciled entry; the acknowledgement ends when the device stops completing the task, so a re-completion is a new waiting transition (5 regression tests, 18 mutation checks).

#### Issue #47 phase 2B: migrate legacy DayHistory into migrated CompletionRecords

**2026-11-09 · Backend · completed · Priority: high**

Adds an idempotent migration (utils/completionMigration.ts, CLI `npm run migrate:history`, dry run by default, --apply to write) that writes one `migrated` CompletionRecord per DayHistory snapshot entry (day known, completedAt/offset null, deterministic id from user+date+task), never invents a completion instant, never reconstructs from Task or Growth data, never modifies DayHistory. Because a day with any record is read from records only, a day goes from legacy-only to fully canonical, never partial: every day is written in ONE MongoDB transaction (recordMigratedDay; the CLI refuses --apply without a replica set or mongos), a day with ANY CompletionRecord (including revoked-only) is skipped, a day with an unrepresentable task is skipped whole, only frozen days no legacy client can still write are migrated (derived from the legacy write validator constants; --include-writable-days is an explicit override with a stderr banner), and a day found partly migrated is reported, never silently repaired. Adds 41 Mongo-free tests (failure injected at every position and at commit, transaction double, 12 mutation checks, all caught), CLI tests, a real-MongoDB replica-set suite (not run here), a read-equivalence test through GET /api/history, and documents the contract and limits in docs/context.md. No client change, no change to the completion transition model or the history read path.

#### Issue #47 phase 2A: history reads from CompletionRecord, DayHistory as fallback

**2026-11-07 · Backend · completed · Priority: high**

GET /api/history now derives each day from CompletionRecord (active records only, titles/minutes from the record snapshots, the record localDate as the day) and falls back to the legacy DayHistory snapshot for days with no record. One source per day, never merged or deduplicated; a day whose records are all revoked reads as zero; an empty canonical history leaves legacy days untouched; legacy days are read only when needed. Response shape, validation and legacy writes are unchanged; no migration, no client change, completion transition model untouched. Adds route tests (deleted tasks, localDate contract, complete-uncomplete-complete, canonical over legacy, legacy-only fallback, empty canonical, response contract) with six mutation checks and a real-MongoDB history test (not run here). docs/context.md documents the transitional read contract and the consumer audit.

#### Issue #47 phase 1B review 2: reward ordering and the strong completion invariant

**2026-11-07 · Backend · completed · Priority: high**

refine completion and retry logic in tree route tests for accurate award handling

#### Issue #47 phase 1B review 2: reward ordering and the strong completion invariant

**2026-11-07 · Backend · completed · Priority: high**

Moves the Growth Tree award to the end of a completion: task arbitration (conditional write), then the completion record, then the convergence check, then the award, and only while the task still holds the completion, so a completion that loses the race, is superseded, refused or taken back never grants progression (this reverses the Issue #24 award-before-write order; a retry finds the task completed with the same completionId and finishes the record and the award). A completion event the server refuses (reused id, outside the window, a revoke naming another task) now refuses the whole request with 400 and changes nothing, so the invariant has no exception: a completed task has exactly one active live record matching Task.completionId. Adds deterministic losing-award, retry, convergence and refusal tests, a reward check in the 1500-seed random interleaving test, mutation checks, and real-MongoDB reward/refusal suites (not run here). docs/context.md now separates task/record consistency from reward consistency.

#### Issue #47 phase 1B: completion transitions arbitrated by the task write

**2026-11-06 · Backend · completed · Priority: high**

Fixes the cross-device complete/uncomplete race. A completion transition is now one conditional write of completed + Task.completionId; the records follow it. Exact-id revokes only (no revoke-by-task), monotone record lifecycle, ownership re-check after insert, a convergence check per request, stale retries cannot undo a newer completion, the standalone endpoint answers 409 COMPLETION_TASK_EXISTS for tasks that still exist. Adds seeded random-interleaving tests, deterministic race tests, fault-injection tests and real-MongoDB suites (not run here: no MongoDB binary). docs/context.md now separates failure/retry consistency from concurrent-transition consistency and marks legacy {completed:false} as best effort.

#### Issue #47 phase 1: durable completion records (server contract)

**2026-11-05 · Backend · completed · Priority: high**

Adds CompletionRecord, the authoritative completion history: one record per completion transition, written only from a validated event. The client generates completionId at transition time; completedAt (client-observed, accepted 90 days back and 5 minutes ahead, never re-dated) and receivedAt are stored separately, and localDate is derived from completedAt + utcOffsetMinutes. Uncomplete revokes the exact record (status revoked); a partial unique index allows one active live completion per task and the loser of a race is stored superseded. Events arrive as completionEvent on PUT/POST /api/tasks or through POST /api/completion-events for orphaned tasks, through one idempotent service. Legacy clients get lower-fidelity server-observed records. Record-before-task ordering plus idempotence is the transaction boundary. DayHistory, GET /api/history and all client code are unchanged; client, migration, summaries and the version signal are later phases. Includes a model fix found by the tests (a null offset failed validation). The real-MongoDB suite is added but was not run in the authoring environment.

#### sync: one run at a time (no duplicate creates), visible pending-sync notice, aria-controls fix

**2026-11-04 · Frontend · completed · Priority: high**

From the review of the committed phase 4 work. Two overlapping sync runs could both read the same queue and send the same create twice (a reload with a queued create put two tasks on the server in Chromium; React StrictMode in development triggers it every load). processSyncQueue now serializes runs per account, and across browser tabs through a Web Lock where the browser supports it; a second caller waits and then runs against the settled queue. A new PendingSyncNotice is always visible in the toolbar status area (N changes waiting to sync, Sync now when online, an offline note when not), so pending work no longer hides inside the collapsed Filters panel. The details disclosure only sets aria-controls while its region is rendered. Not changed after checking: the subtask cap counts rows after blank ones are dropped, as the approved design says, and the editor already stops at 20 rows. Checked: 8 concurrency tests, 5 notice tests, 1 aria test (six mutations caught), and a Chromium run on real IndexedDB where the duplicate create reproduces without the guard (2 requests) and not with it (1); the earlier 24 offline checks and all other scripted suites still pass. Not verified: a real second browser tab, other browsers.

#### task card: bigger, bolder task title

**2026-11-04 · Frontend · completed · Priority: low**

The task name is now 18px bold so it leads the card (meta is 12px). The previous attempt to enlarge it had no effect because the global .task-item strong rule (14px) outranked the card single-class rule; the card now uses two-class selectors for the title and its click-to-reveal state. Checked by computed style in Chromium at 1280, 1615, 900, 768, 600 and 360px (18px / 700 on every width, ellipsis and click reveal still work, 29 scripted checks), and every earlier scripted suite still passes. Not checked: other browsers; a jsdom test cannot see computed styles.

#### offline sync: edits made while a sync is running are no longer lost

**2026-11-04 · Frontend · completed · Priority: high**

Found while verifying Issue #15 phase 4: the sync processor read the offline queue, waited on the network, then overwrote the queue with what was left, so an edit queued in that window (for example a subtask tick after the connection dropped mid-sync) was silently dropped. The processor now settles against the current queue under the queue lock: unfinished entries stay as they are, a finished entry only leaves a residual update if something was merged into it after it was read, and a task deleted while its create was in flight gets a delete queued. New tests: 17 on ordering, omitted subtasks and these cases (real queue and processor, mutation-checked: six mutations all caught), plus a scripted Chromium run on real IndexedDB (24 checks: offline create/edit with subtasks, reload with the server down, Retry Sync, offline-to-online, connection drop mid-sync; the last one fails on the old code and passes now). Not verified: other browsers, a real phone, the real-MongoDB suite (run by the owner). Seen and not changed: online ticks bypass the queue, the Retry Sync button is inside the collapsed Filters panel, and two concurrent sync runs (dev StrictMode) are not prevented.

#### wider layout (1920px cap) and no blank strip under the filter row

**2026-11-04 · Frontend · completed · Priority: low**

The app width cap moved from 1280px to 1920px in one token, so the shell, nav, add button and growth orb follow it and the dashboard grid simply adds columns on wider screens (2 columns at 1280px, 3 at 1615px, 4 at 1920px); beyond 1920px the app is centred. The search panel no longer leaves a blank strip under the filter row: collapsed rows now take no spacing (panel gap was 53px, now 17px). Checked in Chromium at 1280, 1615, 1920, 2560 and 360px (21 scripted checks: shell width and centring, equal card widths, no sideways scroll, sidebar 300px, floating buttons inside the shell) with the Filters and Summary panels open and closed, plus every earlier scripted suite. Not checked: other browsers, screens narrower than 320px.

#### task card: actions move to a bottom row when details are open

**2026-11-04 · Frontend · completed · Priority: low**

With the details of a card open, the Edit, Delete and select controls moved from the right-hand column into a full-width row along the bottom (right-aligned, thin divider), so the description and subtasks get the whole card width; collapsed cards are unchanged. Checked in Chromium at 1280 and 360px (12 scripted checks: row position, right alignment, wider details column 279 to 371px and 134 to 226px, no sideways scroll, collapsing restores the layout) plus the earlier suites, and 2 new jsdom tests with a mutation check. Not checked: other browsers, screen readers.

#### task cards: icon actions, right-click/long-press select, priority tab marker, fading floating buttons

**2026-11-04 · Frontend · completed · Priority: medium**

Task cards now put the title first. Edit and Delete became neutral line icons (theme colours on hover, names and tooltips kept). The select checkbox no longer competes with the complete circle: it is hidden until a task is selected by right-click (or a 500ms long-press on touch), after which every card shows it; it stays keyboard-reachable and reveals itself on focus, and selected cards are tinted. Each card has a short priority tab on its top edge (colour plus length: 16/28/44px) instead of a left border. On the Tasks page at 768px+ the floating add button is hidden because the Task Panel is already visible; on all screens the add button and the growth orb fade to 50% at rest and become solid on hover, focus or press. Checked in Chromium (23 scripted checks: right-click, long-press via touch events, selection mode, keyboard reveal, icon hover colours, marker sizes, button visibility and opacity) plus the earlier 50, 23 and 21 checks, and 15 new jsdom tests with mutation checks. One 360px truncation check failed once and passed on four reruns. Not checked: other browsers, real phones, screen readers.

#### search panel: collapsible Summary section, 320px overflow fixed

**2026-11-03 · Frontend · completed · Priority: medium**

The six smart-section cards moved out of the task area into the search panel behind a new Summary toggle next to Filters (collapsed by default, aria-expanded), so the task area only shows tasks. At 320px the search box and the + New task button stuck out of the panel because its grid columns could not shrink; the panel columns now use minmax(0, 1fr) and the status row and buttons wrap. A blank strip under the collapsed filter row is also gone. Checked in Chromium at 1615, 1280, 768, 360 and 320px (50 of 50 scripted checks: nothing outside the panel, no sideways scroll, collapsed by default, opens inside the panel, cards one line, modal still opens, closes again), the earlier 21 subtask checks, and 4 new jsdom tests. The state is not remembered across reloads. Not checked: other browsers, widths below 320px, screen readers.

#### task cards: equal-width grid, ellipsis titles revealed on click, one-line smart cards

**2026-11-03 · Frontend · completed · Priority: medium**

The task list is now a CSS grid (auto-fill, 320px minimum per card) so every card has the same width and the column count adapts to the screen. Long task names are cut with an ellipsis; clicking the title or the card shows the full name and clicking again cuts it (the title is a keyboard-operable button with aria-expanded; Edit, Delete, checkboxes, tags and the subtask disclosure do not toggle it). The card is no longer drawn twice (nested task-item chrome removed). Smart sections are now one row per card (icon, label, number) about 46px high instead of three stacked lines, with 1, 2 or 3 columns chosen by a container query on the panel width; the Insights page cards are unchanged. Checked in Chromium at 1615, 1280, 900, 768, 600 and 360px: equal card widths, no sideways scroll, ellipsis on long titles and unbroken words, click and keyboard reveal, equal 46px smart cards (29 of 29 scripted checks), plus 7 new jsdom tests. Not checked: other browsers, widths below 360px, screen readers.

#### dashboard layout: sidebar no longer overlaps the task list, no sideways scroll on phones

**2026-11-03 · Frontend · completed · Priority: medium**

On desktop the Task Panel is meant to be a 300px column, but the create form inside it grew to about 380px (grid columns written as 1fr cannot shrink below their content), so the panel spilled over the gap and under the main column and the date inputs looked cut off. The sidebar, the create and edit form columns and the two-column field rows now use minmax(0, 1fr) with min-width 0 on their inputs, so the panel stays 300px with the 16px gap to the main column intact. The same cause made the whole page about 16px wider than a 360px screen; .dashboard-page and .main-column now use minmax(0, 1fr) too. CSS only. Checked in Chromium at 1615, 1280, 1024, 800 and 360px: panel width and gap measured, no horizontal scroll at 360px, and the scripted subtask and form checks still pass (21 of 21). Not checked: other browsers, or very small phone widths below 360px.

#### subtasks and description in the task UI (Issue #15, phase 3)

**2026-11-03 · Frontend · completed · Priority: medium**

Tasks can now be given a description and a checklist in the same create/edit form, and the card shows them. The shared form gains an optional Description field (2000 characters) and a SubtaskEditor (add, rename, remove, at most 20; new rows get their id once, existing ids and states are never touched; Enter never submits the form). Saving refuses instead of repairing: an invalid entry, a duplicate id, more than 20 rows or an over-long title shows a message in the form and sends, queues and changes nothing, keeping what was typed; only well-formed blank rows are dropped. An edit sends the description and subtasks only when they changed from a private copy taken when the sheet opened (compared by id, title, state and order, so restoring a list counts as unchanged), so an unrelated edit can no longer overwrite a checkbox toggled elsewhere; when the list did change, completion comes from the latest task state. The card shows a done/total chip with a progressbar, and a collapsed-by-default disclosure (a real button with aria-expanded and aria-controls) that opens a region labelled by the task title with the description (line breaks kept) and native subtask checkboxes; subtask clicks and keys never toggle, select or edit the parent. The main checkbox also accepts Space. 44px touch targets and wrapping for long words. Tests: jsdom suites for the editor, forms, card and hook payloads, twelve mutation checks, and a scripted Chromium pass (real keyboard, request bodies, screenshots at 360px and 1280px) against the dev app with a stubbed API. Not verified: screen readers, a real phone, a real backend. The dashboard being about 16px wider than a 360px screen was an existing layout bug, fixed in a separate entry.

#### subtasks on tasks: client data layer (Issue #15, phase 2)

**2026-11-02 · Frontend · completed · Priority: medium**

The client now understands a task’s checklist, with no UI yet. Task, TaskCreatePayload and updates carry optional subtasks; utils/subtasks.ts reads a missing list as [], derives progress, normalizes and validates a list for saving (trim, drop blanks, keep ids, never invent one, cap 20, unique ids), and sets one subtask’s state. New toggleSubtask(taskId, subtaskId) works from the latest tasks (two taps in one tick build on each other), sends or queues the whole list as { subtasks } only, so it can never complete the parent or award XP, does nothing for an unknown id, is optimistic online and local-first offline, and keeps a newer local list when an older response arrives late. Failures undo only what they should: online, a per-subtask tap counter stops a failed request undoing a newer tap; offline, each queued write carries the whole list, so the last write to settle puts the checklist where the queue really is (last queued list, or the list from before the first write) and never overwrites a checklist changed meanwhile; the task's pending flag is set only after a queue write succeeds and is never touched by a rollback, so a concurrent edit or sync keeps its own value. Search also matches subtask titles (never ids or state); copy-selected adds the description and [x]/[ ] subtask lines, unchanged for tasks without them. The offline queue is unchanged: its shallow merge already replaces an array whole, now pinned by tests including create-merge and id stability through the local-id remap and the cache. Tests: new unit, hook and offline-layer suites; mutation checks were run three times and each survivor or review finding led to a fix and a test (a per-subtask tap counter online; settle-time reconciliation of offline queue failures; pendingSync owned by successful queue writes instead of restored by a rollback). Not verified: a real browser or a real IndexedDB. Whole-list last-writer-wins still applies. No user-visible change yet (phase 3 is the UI).

#### subtasks on tasks: server contract (Issue #15, phase 1)

**2026-11-02 · Backend · completed · Priority: medium**

Tasks can now carry an optional checklist: subtasks [{ id, title, completed }], at most 20, default [] (a task stored before the field reads as []). New parseSubtasks (utils/taskValidators.ts) is strict and shared by create and update: ids 1-64 characters of letters, digits, _ or -, unique per task, titles 1-200 characters after trimming, completed a boolean; malformed input is a 400 naming the entry, never repaired, and the server never invents an id (client-made ids stay stable across edits, syncs and offline remapping). The list is replaced whole by one $set; [] or null stores []; a request that omits the key leaves stored subtasks alone, so an older client can never clear them. Parent and subtasks stay independent: completing every subtask does not complete the parent, completing the parent does not touch subtasks, and only the parent’s own incomplete-to-complete transition awards growth XP (tested by counting award writes). The Task model has a subdocument schema (no _id) and a cap validator as a second line. Known limit, documented: whole-list last-writer-wins applies online as well as offline, and the atomic $set does not prevent a lost update. Tests: validator unit tests, 36 route tests against the real app with an in-memory double (including omitted-key compatibility and no partial writes), 20 model tests with a stubbed driver; a six-mutant check was caught by them. tests/taskSubtasks.realmongo.test.ts was runlocally and found green. Server only: no client change yet (phases 2 and 3).

#### cold-start experience before login, driven by a real backend health check (Issue #12)

**2026-11-01 · Frontend · completed · Priority: medium**

The login and register pages now show the existing Task Tapper cold-start overlay while the backend wakes, with no session needed. New public GET /api/health answers 200 { status: "ok" } when the database is connected and 503 { status: "unavailable" } when it is not (no-store, status only). The client probes it (services/healthService.ts, no credentials, not through apiClient) from a new useBackendReadiness hook: the warm-up appears only when the first probe is slow or a probe is not ok, ready comes only from an ok answer, and the check starts fresh on every mount (refresh, direct navigation). Failure is told apart from a cold start: nothing healthy within 90 s is a timeout, 3 consecutive "unavailable" answers is an unhealthy backend, each with its own notice and a Check again button that never blocks the form. The overlay is reused unchanged; the dashboard’s own 3 s trigger is untouched. Tests: server tests/health.test.ts (also through the real app), client healthService, hook, BackendWarmup and both auth pages; a six-mutant check was caught by them. Not run against a real sleeping Render host or in a real browser. Deploy the server first: a client against a server without /api/health waits up to 90 s, then shows the timeout notice. Forgot/reset password pages are not wired. Review corrections: the probe requires exact status and body pairs (200 { status: "ok" }, 503 { status: "unavailable" }; a pair that contradicts itself counts as no answer); tests added for going offline during a probe, an answer that arrives after going offline, one-at-a-time probing, and a failure notice after an early dismiss. Documented: probes run one at a time, so while a host does not answer the effective spacing is up to about 12 s (10 s probe timeout plus a 2 s pause) and a failed wait is reported at about 90 s, at most roughly 102 s; /api/health cannot report startup progress because the server connects to MongoDB before it listens (a sleeping host gives no usable response until then, and 503 is for a database that drops after start); "proceeds automatically" means the overlay closes and the form is available, nothing is submitted for the user.

#### make a loaded task’s dueTime save conditional on its stored dueDate (Issue #44)

**2026-11-01 · Backend · completed · Priority: low**

Audit of Issue #44 found the dueDate/dueTime invariant already enforced on every supported write path (the controller, update operators, bulkWrite, bulkSave, doc.updateOne, replacements, raw inserts), with one race left: save() of a loaded task given a time wrote $set filtered by _id only, so a date removed by another writer after the load could leave a time with no date. A pre-save hook now sets $where to require the stored dueDate when a loaded task’s dueTime is modified and its dueDate is not; if the date is gone the save rejects (DocumentNotFoundError, or VersionError when that save also bumps the version) and stores nothing. Saves that set or clear the date, or leave the time alone, are unchanged. New DB-less tests record the command save() sends (they fail without the hook); a real-MongoDB test in tests/taskWritePaths.realmongo.test.ts covers the removed-after-load case and was NOT executed in the sandbox because MongoDB cannot be downloaded here. Still unprotected by design: native driver writes, { middleware: false }, shell writes, pre-existing data.

### October 2026

#### suppress date-only reminders while their retry-budget record cannot be read (Issue #42 follow-up)

**2026-10-30 · Bugfix · completed · Priority: high**

loadDayAttempts() turned a storage read error into an empty attempt map. If reading halotask_day_reminder_attempts failed, the next failed delivery could count from zero and overwrite a stored count of 2, allowing more than three attempts in one reminder window; an in-memory budget could likewise be used in place of the unreadable stored one.

A failed read is now distinct from a missing, corrupt or non-object record (those still read as no failures yet). When the attempts record cannot be read, the reminder is suppressed whether or not storage accepts writes, including when reads and writes both fail: nothing is claimed, delivered or written, so no stored count or receipt is overwritten, and the next poll decides again. Once the record is readable the stored count applies and processing resumes. The limitation is that a record that stays unreadable holds the reminder until its day passes. The fallback for storage that refuses writes while reads work, receipt tombstones, Web Lock behaviour, separate due-today and overdue budgets and exact-time reminders are unchanged.

Tests: new cases in reminders/dateOnlyReminders.test.ts (persisted 2 with reads failing, with reads and writes both failing, exactly one attempt left after recovery and never more than three, a missing key still permits the first attempt, other tasks' budgets preserved, no duplicate notification on recovery, non-object records, a held poll writes nothing). Each property was checked by mutating the scheduler and confirming a test fails.

#### persist the date-only reminder retry budget across reloads and tabs (Issue #42 follow-up)

**2026-10-29 · Bugfix · completed · Priority: high**

The three-attempt delivery limit for date-only calendar-day reminders was counted in a per-scheduler in-memory map, so recreating the scheduler (a page reload) or opening another tab reset it and allowed more than three attempts inside one reminder window.

The failed-attempt count is now persisted in localStorage (halotask_day_reminder_attempts), keyed like the receipts (type, task identity, due day), so due-today and overdue have independent budgets. It is updated inside the same critical section as the receipt decision (under the Web Lock when available), is counted before the receipt is withdrawn so an interruption can only err toward suppression, is retired on success, and is pruned on the receipts' 3-day retention. A spent budget blocks the reminder even if its receipt is missing. The receipts key keeps its exact earlier format and legacy receipts still read; a build that predates the counter ignores the new key. Without Web Locks the previous best-effort fallback applies. When localStorage refuses writes, receipts and counts are kept in a module-scoped in-memory fallback shared by every scheduler of the page (so recreating a scheduler without a reload cannot repeat a reminder or reset the budget; the higher of stored and in-memory counts wins); it is used only while writes fail, and does not survive a reload or reach other tabs. A receipt withdrawal that storage refuses is remembered explicitly (the exact receipts withdrawn, taken from the scheduler's own copy so a read outage cannot erase them, one per withdrawal until a write succeeds), so a stale stored receipt cannot suppress the retries still within budget; a newer receipt from another tab still de-duplicates. Exact-time reminders, quiet hours, wording, timezone resolution and due-date data are unchanged.

Tests: 25 new cases in reminders/dateOnlyReminders.test.ts, including failures across recreated schedulers with localStorage kept and sessionStorage cleared as a reload does, and the shared in-memory fallback with storage disabled. Each property of the persistent cap was checked by removing it and confirming a test fails.

#### make date-only reminders follow the calendar day in the effective time zone (Issue #42)

**2026-10-27 · Bugfix · completed · Priority: high**

Date-only reminder calendar-day semantics (Issue #42). A task with a due date and no due time had its reminder read as UTC midnight of the due day in every zone: a Kolkata user was told 'overdue' at 05:30 on the due day while the card said 'Due today', and a Los Angeles user was told 'due soon' the evening before.

Now a date-only task has no deadline instant and is reminded by calendar day in the effective zone (saved preference, else device, else UTC): 'due today' on its due day, 'overdue' on the day after, never before or later. It goes out on the first poll of that day outside quiet hours, reuses the due-soon and overdue toggles, and adds no setting or scheduler. Receipts are keyed by task identity and due day (not zone) and kept in localStorage for 3 days, so polls, edits, syncs, zone changes and restarts never repeat a reminder, and a window that passed while offline or closed is skipped, not replayed. A zone change re-runs the scheduler immediately and never rewrites dueDate. Exact-time tasks (dueTime) are unchanged.

Behaviour change: a date-only task with an estimate and no start time no longer gets a computed work-session/start-now reminder, because there is no deadline to count back from.

Review follow-up: (1) A zone change can no longer produce both reminders for one due day. Receipts now record when they were sent; 'overdue' is withheld when the due-today reminder went out at an instant the current zone already reads as after the due day, and 'due today' is withheld once 'overdue' was sent. When the day simply passes, both are still sent. (2) Cross-tab de-duplication: the receipt check, write, delivery and withdrawal run as one synchronous section under a Web Lock (navigator.locks); without Web Locks the guarantee is documented as best-effort (the notification tag still collapses a simultaneous pair). (3) Delivery failure: sendReminderNotification now reports whether it showed the reminder; a throw or a false result withdraws the receipt so the next poll in the same day retries, at most 3 attempts, never outside the reminder's own day, and one task's failure no longer stops the rest of the poll. Exact-time reminders are unchanged.

Tests: reminders/dateOnlyReminders.test.ts (57 cases: day boundaries across UTC, Kolkata, Los Angeles, New York, Kiritimati, Pago Pago, spring-forward, fall-back, Lord Howe, Havana; zone preference; both zone-change directions; scheduler de-duplication, restart, offline, quiet hours; delivery failure and retry limits; two-tab behaviour with and without Web Locks), notification.test.ts (delivery result), a hook test, and legacy-behaviour tests rewritten to the new contract. Each new behaviour was checked by removing it and confirming a test fails. Client: 40 files, 879 tests passed; typecheck and production build clean. Not run in a real multi-tab browser; server untouched.

#### add a persisted, user-configurable IANA time zone and read task times through it (Issue #41)

**2026-10-25 · Feature · completed · Priority: high**

A user can now save an IANA time zone in Settings. It is stored on the account, returned with the user on login, register and `GET /api/user/preferences`, and used by the client to read a task's wall-clock time. The effective zone is the saved preference, else the device's zone (a fallback only, never saved or sent), else UTC.

##### Implementation and behavior

Server: optional `User.timeZone` (no default, no migration, model-validated), `GET`/`PUT /api/user/preferences` (authenticated, scoped to the token's account, a single `$set`/`$unset` of that field, plus the `updatedAt` the schema's timestamps always bump, `null` clears it), and `user.timeZone` in the auth responses. It is not a JWT claim. Validation accepts an IANA identifier the runtime's Intl knows and rejects fixed offsets (Intl itself accepts `+05:30`), unknown names, non-strings and over-long values with `400 { message }`.

Client: `utils/timeZone.ts` converts a wall clock in a zone to an instant using only Intl (no offsets, no table, no dependency). `utils/deadline.ts` takes the zone for the exact deadline, today/tomorrow/overdue classification, due and start labels, and the start-time form conversions. The Settings page has a labelled, grouped selector with loading, saving, unsaved and error states; only a server-confirmed value is applied, and a failed save keeps the previous value. Reminders, the start-now text, the default due date for a new task and the copy-tasks text read the same zone. A due day is formatted from the stored day, so it can no longer show the previous day west of UTC.

Time model: `startTime` is an instant and never moves. `dueDate` is a calendar day and is never rewritten. `dueTime` is a wall clock, so the deadline instant it names moves with the zone. A date-only task stays distinct: never an exact deadline, judged by day. A timed task's reminder identity now includes the zone, so a zone change re-arms its reminder.

Daylight saving: a nonexistent time (spring forward) resolves one hour later on the same date; an ambiguous one (fall back) resolves to its first occurrence; impossible dates and times are refused, not rolled over.

##### Boundaries and limitations

Issue #42 is untouched: date-only reminders still fire at UTC midnight of the due day in every zone. History and Growth Tree days, "completed today" and reminder quiet hours still use the device's clock. The server stores the zone but never interprets it. ICU accepts case variants and legacy aliases, so those validate. Preference changes need a connection and are not queued.

##### Tests and evidence

Added 88 server tests (validator, route, isolation, legacy accounts, auth responses, model validation) and 232 client tests (zone core, a UTC / Asia/Kolkata / America/Los_Angeles / DST / +14:00 / -11:00 matrix run under several machine zones, zone-change semantics, reminders, auth-store hydration, Settings component and page, and the locale-independent label helpers). Client: 38 files, 816 tests passed under en-US, en-IN, en-GB and de-DE, build clean. Server: 1799 passed, 124 skipped; 6 files could not run because the MongoDB binary cannot be downloaded in the sandbox, including the new real-MongoDB suite tests/userPreferences.realmongo.test.ts (stored shape, `$unset`, legacy documents), which has therefore NOT been executed. Typechecks and builds are clean. Injected regressions (machine-zone deadline, wrong DST resolution, a failed save that still applies, a missing store update, an extra written field, a missing auth field) each made the matching tests fail.

Locale follow-up: the label assertions first assumed en-US presentation ("5:30 PM", "Oct 20") and failed under en-IN ("5:30 pm", "20 Oct"). The app formats with the runtime's default locale everywhere, so production was left alone and the tests now read the 24h clock reading, the day and the month as values (`test/localeText.ts`), keeping every instant, day and DST assertion exact. An older notification test that failed in 24h locales (en-GB, de-DE) was fixed the same way.

#### enforce the dueDate/dueTime invariant on every Task model write path (Issue #44)

**2026-10-22 · Backend · completed · Priority: medium**

##### Implementation and behavior

The only production task writers are POST and PUT in task.controller.ts (no bulk, import or sync write path exists), and both were already guarded.

The rule now also lives in Task.model.ts so direct Mongoose writes cannot bypass it: pre('validate') for documents (cascade-clear when the date of a loaded task is cleared, reject otherwise, also with validateModifiedOnly), guardDeadlineUpdate for findOneAndUpdate/updateOne/updateMany and bulkWrite update ops (stored-date condition added to the write for a lone dueTime, cascaded $unset when the date is removed, refusal of contradictory, upsert, pipeline and unsupported-operator shapes), and replacement checks.

##### Boundaries and limitations

Unprotected by design: native driver writes, shell writes, pre-existing data.

##### Tests and evidence

New DB-less tests (tests/taskModel.writePaths.test.ts) record the commands Mongoose sends; the real-MongoDB suite tests/taskWritePaths.realmongo.test.ts (conditional writes, atomic cascade, concurrent direct writers) was NOT executed in the sandbox because MongoDB cannot be downloaded here.

Also fixed typecheck:tests, which failed on the Issue #9/#10 invariant test's import typing.

##### Review hardening

Review follow-up: closed the bypasses where Mongoose validation is disabled: bulkWrite insertOne with skipValidation, insertMany with lean, Model.bulkSave, and save/create/insertOne with validateBeforeSave:false (insertOne documents and insertMany entries are now checked explicitly, and the document rule also runs as a save hook; a date must be usable, not just present).

Regression tests use those options and prove nothing reaches the driver. middleware:false skips every hook and remains unprotected by design (documented).

#### fix emitted module extension in task model invariant test

**2026-10-22 · Backend · completed · Priority: low**

Updated the Task model import in taskModel.invariant.test.ts to use the emitted .js extension, matching the server's ESM/NodeNext module resolution and allowing the invariant test to load the model correctly.

#### explicit error code for the offline due-time conflict (Issue #43)

**2026-10-22 · Backend · completed · Priority: medium**

The 409 for a due-time edit whose due date was removed now carries code TASK_DUE_DATE_REMOVED in the existing { message, code } shape; other misses keep the plain 409.

The offline queue recovers only on that exact code (object body, strict equality) plus an edit with a dueTime, instead of treating any 409 with that payload shape as the conflict.

Recovery stays bounded to one extra request per run.

Tests cover the server contract, matching and non-matching codes, malformed bodies, and bounded retries.

Real-MongoDB assertion added to taskTimes.realmongo.test.ts is not executed in the sandbox.

#### add optional task start time and due time (Issues #9, #10)

**2026-10-21 · Feature · completed · Priority: medium**

Optional dueTime (HH:mm wall clock, requires dueDate) and startTime (ISO instant) across model, validation, API, offline queue, forms, card display, sorting, smart sections and reminders. dueDate semantics unchanged; no migration.

Also fixes PUT dueDate:null being ignored and UTC-minus day classification.

Real-MongoDB suite tests/taskTimes.realmongo.test.ts was NOT executed in the sandbox (MongoDB binary download blocked); run it locally.

Review follow-up: offline 409 on a due-time edit is reconciled (one bounded resend with dueTime cleared, user told) instead of discarded; reminders keep one identity across the offline local-to-server id change via a client-only clientKey; start-now names a time only for an explicit dueTime; the Mongoose schema enforces dueTime-needs-dueDate for documents and self-contained updates.

#### add real-MongoDB concurrency and isolation tests for the Growth Tree award (Issue #24)

**2026-10-18 · Backend · completed · Priority: medium**

##### Scope

Test-only change; no production code changed.

Issue #24 (server-authoritative Growth Tree) was already implemented; these tests add coverage of its atomicity and failure handling against a real MongoDB. tests/treeAward.realmongo.test.ts gains award-level concurrency cases (8 and 25 different-task awards for one user, a legacy tree under the same burst, two users awarded the same task ids with a bystander document left byte-identical).

With no injected fault a call may only resolve awarded:true or throw derived_unpersisted (the award is recorded); anything else fails.

New tests/treeRoutes.realmongo.test.ts drives the real Express app, auth middleware, Mongoose models and award code over HTTP against MongoMemoryServer.

Concurrent bursts (PUT of different tasks on a new and on an adopted account, duplicate PUTs of one task, POSTs of already-completed tasks, a burst with the first four derived writes failed, two users plus a bystander with cross-account PUTs and forged PATCHes) accept only the documented outcomes: 200, or a 500 whose body is exactly the documented derived_unpersisted message with the matching logged TreeAwardError; POST bursts must be all 201; response shapes are pinned to the existing route contract.

Deterministic failure paths (new helper tests/helpers/driverFaults.ts rejects exactly one planned driver command and passes everything else to the real database) cover PUT with a failed derived write, award or task write, and POST with a failed derived write, derived write plus read-back, award, and award plus cleanup (the documented, accepted gap), each checking task, ledger, xp and reconciliation state and the retry.

##### Execution evidence

Execution status, kept separate on purpose.

Earlier sandbox runs: the MongoDB binary download was blocked, so api.routes, treeAward.realmongo and treeRoutes.realmongo could not start (33 files passed, 3 failed with DownloadError; 1526 tests passed, 73 skipped); that run says nothing about the new tests.

Maintainer run on Windows against a real MongoDB (full server suite): 36 files passed, 1,605 tests passed, 1 todo, including treeAward.realmongo, treeRoutes.realmongo and api.routes.

Not yet run in CI.

##### Known gap and limitations

Limits of that evidence: the one todo is a KNOWN GAP, a POST whose award fails and whose cleanup also fails leaves a completed task with no award and the retry makes a second task (characterised by a test, not fixed, tracked in its own issue), so the Growth Tree is not shown to have complete failure-path integrity; the fault-trace assertions cover only the commands the helper wraps.

##### Test harness and coverage

The fault helper is covered by MongoDB-free tests/driverFaults.test.ts (nothing fails unless planned, a fault hits only its named command, reset() cannot leak plans, restore() is idempotent) and records an ordered command trace so the read-back tests prove which command was failed.

##### Known-gap follow-up

The award-plus-cleanup case is labelled a KNOWN GAP (characterised, not endorsed) with an it.todo for its remediation, to be tracked in its own issue.

#### fail fast when the production API base URL is missing or invalid (Issue #36)

**2026-10-17 · Config · completed · Priority: high**

The client used import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:5000', and Vite inlines that value at build time, so a production build without the variable succeeded and shipped a bundle that called localhost.

##### Validation contract

Validation now lives in one pure helper (src/config/apiBaseUrl.ts: resolveApiBaseUrl, ApiBaseUrlError).

Missing or blank means the localhost default in development and an error in production; a set value must be an absolute http:// or https:// origin (no path, query, fragment or credentials) in every mode, and is normalised to its origin.

Errors never echo the rejected value.

##### Build integration

Two callers: a Vite plugin in vite.config.ts checks the env Vite resolved during vite build (the primary guard, so a bad configuration fails the build), and services/api.ts resolves the same value at module load as a backstop.

CI sets a non-secret placeholder VITE_API_BASE_URL on the verify step because the production build now requires it; the README and .env.example document the setting and that on Vercel it must be set before the build.

##### Tests and evidence

Tests: pure helper table tests, apiClient baseURL wiring, and the real vite.config.ts build guard via resolveConfig.

#### make the global 401 handler session-aware (Issue #34)

**2026-10-17 · Bugfix · completed · Priority: high**

The Axios response interceptor used to clear auth and redirect to /login on ANY 401, so a delayed 401 for account A (logged out, then B signed in while the request was in flight) signed B out.

##### Session-aware handling

Each request is now stamped by the request interceptor with the auth store's in-memory sessionGeneration (0 at startup, +1 on every setAuth and clearAuth, never persisted and not a credential); on a 401 the request counts as the current session's only if its generation is still current AND the bearer token it was sent with (read back from its Authorization header) is still the credential in use, so a re-login with an identical token string is a different session, and, while this tab's store is empty, the stored token being replaced by another tab is caught too.

A request sent while signed out still counts as current while nobody has signed in, so the login form's own 401 behaves as before.

The redirect moved behind an exported authRedirect.toLogin seam so tests can observe it.

##### Storage and queue boundaries

The store/storage invariant is documented in authStore (within a tab the token and storage change together, only in setAuth/clearAuth/hydration; a non-null store token always wins over storage, and there is no cross-tab synchronization, so a tab that holds a token does not notice another tab's sign-in or sign-out).

Offline queue ownership is unchanged (bound sessions are still verified before send); a queued request refused with 401 after an account switch keeps its entry and leaves the new session alone.

##### Tests and evidence

Tests: services/api.session401.test.ts (35: current-session 401, stale 401, concurrent requests, rapid switching, identical-token re-login, store/storage fallback states, hydration, normal responses) and two queue tests in offline/queueProcessor.credentials.test.ts, all deterministic via held adapter promises.

A second genuine 401 of the same session no longer signs out twice.

#### Stop tracking production environment files

**2026-10-17 · Config · completed · Priority: low**

Ignore all production .env files while preserving .env.example files; removed the client and server production files from Git tracking.

#### remove the public demo credential from the README (Issue #33)

**2026-10-17 · Docs · completed · Priority: high**

The README no longer publishes a reusable demo email/password pair.

Visitors now register their own account (open registration, no email verification, so no SMTP dependency); every account starts empty and is confined to its own data.

The server has no seed, demo or admin mechanism, so no code or data changed.

New docs/DEMO_ACCESS.md explains the visitor path, how a maintainer can hand out a guided demo account out of band without committing credentials, and how to rotate or revoke one (delete the account, or replace passwordHash and bump tokenVersion).

Tests: tests/noPublishedCredentials.test.ts fails if any Markdown file or the changelog contains a credential written as a label plus a value (the detector is itself tested, including against the previous README); api.routes.test.ts gains an 'isolation between accounts' suite run against a real MongoDB (tasks, history, Growth Tree, push subscriptions, deleted-account tokens).

Operational note: the previously published login remains in git history and was not rotated by this change.

The owner confirmed it was a disposable, normal user account meant for guest logins, so leaving it exposed is an accepted decision; whether it still works was not verified.

#### define Growth Tree reset and recovery rules (Issue #16)

**2026-10-11 · Backend · completed · Priority: high**

##### Rules and API behavior

define Growth Tree reset and recovery rules (Issue #16): one authoritative server rules module (utils/treeRules.ts: deriveTreeStatus, replayAwardDays, presentTreeState) with exclusive statuses on the UTC calendar day.

After one missed day (gap 2) the effective streak is 0 and the tree is wilting; after two or more (gap >= 3) it is 0 and dead; a completion yesterday is at_risk (streak kept, healthy); one completion restores healthy immediately, the streak restarting at 1 unless it was done yesterday.

XP, leaves and stage never decrease.

GET /api/tree, PATCH {} and award/growth responses now return the effective streakDays and health plus additive status and daysSinceActive; reads never write (the stored copy changes only on the next award or retry; a read folds the retained award-day history in memory), and issue #24's atomic award and ledger are unchanged (the inline replay loop moved into replayAwardDays; the pendingDerivedDays recovery marker is replaced by the retained history, see AC8).

AC8 (recalculation gives the same result from the same completion history) is met by retained-history reconstruction: treeState.activeDays (UTC award days, one per day) is the canonical source of the streak and last-active date; the stored streakDays/lastActiveDate/health are a materialised copy that may be validated and repaired from it.

The day is recorded with $addToSet in the SAME atomic update as the XP and the ledger entry; replayAwardDays over the history is the one recalculation (same days, same result, whatever the order, repetition, retry or concurrency); reads stay write-free; XP and task-award de-duplication keep their separate authority.

The history is capped at 20,000 days and never truncated: a new day that would not fit is refused (reason history_full), like a full ledger.

A legacy tree adopts its history in one pinned write (the days implied by its stored streak plus any day left in the old marker, which is removed); activity before the first recorded day is not reconstructible, and that is documented, not claimed.

##### Client behavior

Client: non-authoritative copy (deriveTreeStatus, nextStreak, applyEffectiveStatus) replaces updateStreakState and fixes the devices-disagree bug (server returned the stored streak at 3+ idle days while the client reset it); GrowthTree and Insights show per-status copy that never implies XP or stage is lost.

UTC-day limitation documented (IST example).

##### Tests and evidence

Tests: server treeRules, treeAward and treeRoutes (thresholds, UTC midnight boundary, recovery, replay equivalence, read-only, XP/stage invariants); client parity (byte-identical STATUS_CASES), GrowthTree, treeStorage.

##### Recovery and edge-case hardening

Review follow-up: the effective state is folded from the retained history in memory (reads still never write), so the award fallback response and GET show a recorded-but-unreconciled completion as a restored tree (regression tests force the derived write to fail on POST and PUT, then check the fallback and a later GET, and that storage is untouched).

Clock skew: a recorded award for today is no longer skipped when the stored last-active date is in the future (nextStreak moves that date back to the award day; the read shows the same), with a test for a future stored date plus a recorded award for today.

A zero-streak legacy record that is 2 or 3+ days old now follows the wilting/dead thresholds; unrecorded applies only when gap <= 1 (docs, code and both parity tables aligned, stale zero-streak rows added).

##### Additional verification

Tests added for the history: atomic recording, one entry per day, adoption of legacy streaks and markers (including concurrent first awards and a future date), the cap (refuse a new day, accept a held day, last slot), repair of a stale or wrong copy from the history, and property tests (the fold equals day-by-day nextStreak; random mixes of days, failed derived writes, retries and concurrency leave storage equal to the fold of the recorded days).

##### Migration validation and CI

Review round 4: legacy adoption is bounded (the whole set is validated before the write; if it cannot fit, history_full and the legacy record is untouched; nothing is clamped); stored history is validated strictly (non-array, over the cap, invalid dates, duplicates give conflict with nothing rewritten, via a pre-flight read); migration edge cases (zero streak, missing/invalid last-active date, a date two or more days ahead) infer no days and fabricate no streak, a date one day ahead counts as today; the randomized test now derives its expectations from the actual atomic award log with deterministic injected failures; tests/treeAward.realmongo.test.ts runs concurrent adoption, malformed history and cap behavior against a real mongod; .github/workflows/server-tests.yml runs the full server suite (including api.routes) and the client suite.

#### make Growth Tree state server-authoritative (Issue #24)

**2026-10-08 · Backend · completed · Priority: high**

##### Award authority and idempotency

XP and the awarded-task ledger are now created only by the server.

PUT /api/tasks/:id (incomplete -> complete) and POST /api/tasks (created already completed, the offline create-then-complete path) call utils/treeAward.ts, which awards +10 XP with one atomic conditional MongoDB update on the user document ($ne ledger check + ledger-has-room + xp-range guard, $inc xp and $push taskId together) followed by a compare-and-set write of streak, date and derived fields.

Awards are idempotent per task id: retries, duplicates, concurrent requests and uncomplete -> re-complete never award twice, and concurrent completions of different tasks keep all XP.

##### Failure and recovery semantics

Failure semantics: a failed award fails a PUT before the task is written; a failed task write after an award is retried without a second award; a failed award on POST deletes the just-created task.

Ledger capped at 20,000 ids (refused, never truncated).

Rules (XP per completion, leaves, stages, existing UTC streak/health) live in utils/treeRules.ts; stored values are normalised on read (legacy XP is never clamped; impossible values such as Infinity are repaired).

PATCH /api/tree now rejects every reward field with 400 TREE_FIELD_NOT_WRITABLE.

Task responses carry an additive growth block.

##### Client contract

Client: initTreeStorage adopts the server tree (no higher-XP-wins merge, no pushes), treeService.patchTree and setTreeState removed, applyServerGrowth adopts the server's answer (stale lower-XP responses ignored), offline completions are an in-memory preview replaced by the server's tree after sync (processSyncQueue onGrowth).

##### Tests and evidence

Tests: server treeRules, treeAward (strict atomic in-memory User double), treeAward.mongoose (exact Mongoose command), treeRoutes (HTTP); client treeStorage, useDashboardGrowth, queueProcessor.growth, rules parity.

Streak/health reset semantics are unchanged and remain Issue #16.

##### Persisted recovery protocol

Recovery: step 1 also records the award's UTC day in a server-internal marker set (treeState.pendingDerivedDays, $addToSet, so every unreconciled day survives across several days of failures) in the same atomic update, and step 2 clears it in its compare-and-set after replaying the streak transition for each recorded day, oldest first.

If step 2 cannot be persisted (database error or 5 lost compare-and-sets) the award throws derived_unpersisted instead of returning an unpersisted projection: PUT fails with the task untouched and the retry reconciles the derived fields for every recorded award day without awarding again; POST keeps the task and XP and answers with the persisted tree read back; the next award finishes any leftover marker (recorded days first, then today).

An already-awarded retry with no marker writes nothing, so re-completing an old task cannot keep a streak alive.

Reads (GET, PATCH {}) repair the response only and never write; storage is repaired by the next award (xp pinned repair, then the derived compare-and-set); the ledger is only ever appended to.

#### migrate AI task parsing from deprecated llama-3.3-70b-versatile to openai/gpt-oss-120b (Issue #32)

**2026-10-06 · Backend · completed · Priority: high**

Groq retired llama-3.3-70b-versatile (shutdown 2026-08-16), so the server-side AI task parser now uses openai/gpt-oss-120b.

Only the provider request body in utils/groqClient.ts changed: model openai/gpt-oss-120b; max_tokens: 1024 replaced by max_completion_tokens: 2048 (the application-level output budget; max_tokens is deprecated; Groq's docs do not spell out how reasoning tokens count against it, so live validation should confirm 2048 is sufficient with reasoning enabled); reasoning_effort: 'low' (model default is medium; task extraction is simple, so this limits latency and reasoning-token use); include_reasoning: false (only message.content is read). reasoning_format is not sent (unsupported on gpt-oss), and there is no response_format, stream or tools.

The prompt, the top-level JSON-array contract, parseModelOutput and the 20-task cap are unchanged, as are the authenticated route, rate limits, server-only GROQ_API_KEY, 20 s timeout, AiProviderError categories and generic error responses. tests/aiRoutes.test.ts now asserts the literal model ID and the exact request body (including absent max_tokens, reasoning_format, response_format, stream and tools), handling of a response that carries a reasoning field, and 502 for empty, truncated or content-less output, plus no leak of reasoning text, prompts or keys.

Live validation against Groq was not possible in the development sandbox (no GROQ_API_KEY, api.groq.com blocked), so behaviour against the real model should be checked manually with a real key before release.

Historical entries that name the old model are intentionally unchanged.

#### strengthen backend validation types and API test coverage (Issue #21)

**2026-10-05 · Backend · completed · Priority: high**

Replaced hopeful casts at the backend's trust boundaries with runtime checks and added regression coverage. (1) JWT: new utils/authToken.ts parseTokenPayload() checks the verified payload before any claim is used (plain object; non-empty string userId; string email and name; tv absent => 0 or a non-negative integer) and a failure is the same generic 401 as any bad token, before the database read; jwt.verify and jwt.sign now share one JWT_ALGORITHM (HS256) and verify pins algorithms: ['HS256']. (2) middleware/auth.middleware.ts exports AuthenticatedRequest (user: {id,email,name}, non-optional) and authenticated(handler), an adapter that narrows the request with a runtime check and answers 401 'Authorization token is required' without running the handler if req.user is missing or is not a full {id (non-empty string), email, name} (fail closed); every handler of the task, history, push, tree and ai routers is wrapped, the controllers (the AI one too) take AuthenticatedRequest so an unwrapped handler is a compile error, and use req.user.id, and the optional chaining plus three unreachable 'Unauthorized' guards in push.controller are gone.

The global req.user stays optional (public routes exist). (3) New utils/requestBody.ts: isPlainObject, BODY_MUST_BE_OBJECT and readRequiredStrings (not a validation framework); the three private isPlainObject copies now import it.

Register, login, forgot-password and reset-password, task create/update and tree PATCH now answer 400 for a missing, array, primitive or text body, and the four auth handlers answer 400 '... must be strings' for non-string fields (previously a 500 from .trim()/crypto or an unchecked value).

Existing 400 messages are unchanged.

Unchanged on purpose: case-sensitive 'Bearer ' scheme, reset-code lifetime/hashing/storage, rate limits, task field validators, pagination, demo-mode reset logging. (4)

Tests: tests/testConfig.ts holds the clearly fake TEST-ONLY JWT secret (7 suites now import it instead of private copies) and testConfig.test.ts enforces that src/ never imports or contains it; new Mongo-free suites authToken, requestBody, authBoundary (header matrix, payload matrix with zero lookups, algorithm rejection, every protected route 401, structural guard check, adapter), taskRoutes (malformed/non-hex/missing ids, ownership), bodyBoundaries and authInput (forgot/reset: hash stored not plaintext, expiry, replacement, unknown email, neutral response, round trip, reuse).

Mutation checks: the parser, adapter, body helper, controller guards and route wiring were mutated; every non-equivalent mutant was killed (see the PR report).

#### stabilise MongoDB connection startup and DNS fallback (Issue #20)

**2026-10-04 · Backend · completed · Priority: high**

Stabilised the MongoDB connection and its DNS fallback (config/db.ts, config/env.ts, server.ts).

The fallback stays: on a mongodb+srv:// URI whose resolver refuses SRV queries (querySrv ECONNREFUSED) connectDB retries once with public resolvers (MONGO_DNS_SERVERS, default 8.8.8.8,1.1.1.1).

New: (1) getMongoConfig() validates MONGO_URI (scheme), MONGO_DNS_SERVERS (literal IPs, ip:port, [ipv6]:port; previously a bad entry threw ERR_INVALID_IP_ADDRESS only after the first connection failed, hiding the real error) and the new MONGO_SERVER_SELECTION_TIMEOUT_MS (1000-120000, default 15000 instead of the driver's implicit 30000 per attempt) before any DNS/network work, at startup in server.ts and again in connectDB; error messages never contain MONGO_URI or its credentials (the timeout and DNS-server errors do quote the offending value, a number or IP-shaped string).

MONGO_DNS_SERVERS: unset, empty and whitespace-only all mean defaults; only a separator with no entries (',' or ' , ') disables the fallback (before, a whitespace-only value silently disabled it). (2) connectDB is single-flight: concurrent callers share one attempt, an already-connected call is a no-op, a settled attempt clears the slot.

A probe against real Mongoose 9.4.1 showed two overlapping calls where one logged 'MongoDB connected' at readyState 0, and the DNS save/restore could capture the fallback servers as the originals; neither can happen now.

Success is confirmed from readyState === 1. (3) The process-wide dns.setServers() override is applied for the single fallback attempt only, restored in finally on success/failure/throw (a failed restore is logged CRITICAL and never replaces the real error) and is documented in code and docs/context.md so it is not 'cleaned up'. (4) Logging names only the path (SRV, direct, SRV via fallback DNS), the timeout and an error's name/code; never the URI, host, user or password.

Unchanged: fallback trigger condition, default servers, no retry loop, Mongoose buffering defaults, error propagation to exitWithFatalError.

Tests: tests/mongoConfig.test.ts and tests/mongoConnection.test.ts (70, injected driver/resolver doubles plus one test against the real node:dns state; no Atlas, DNS or network). 27 mutants (restore removed, previous captured late, no single-flight, in-flight not cleared, no/changed timeout, each fallback condition, no readyState check, URI/host leaked in logs, restore error swallowed or replacing the real error, each validation bound, whitespace-only handling) were caught.

Known limits: tests/api.routes.test.ts still needs MongoMemoryServer (download blocked in the sandbox) and was not run; a real Atlas connection and a real refused-SRV resolver were not exercised (the connect path was probed against a refusing local resolver only); server.ts is not unit-testable (runs on import); the driver's sharded-topology SRV polling would use the platform resolver after the override is restored; the final fatal log still prints the driver error object.

Not done on purpose: connection event handlers, a retry framework, a private dns.Resolver.

#### add production HTTP security headers to the API (Issue #28)

**2026-10-04 · Backend · completed · Priority: high**

Added a deliberate, minimal HTTP security-header baseline to the Express API; no new dependency and no Helmet.

New middleware/securityHeaders.ts sets, on every response: X-Content-Type-Options: nosniff; Referrer-Policy: no-referrer; Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; X-Frame-Options: DENY; and, only when NODE_ENV === 'production', Strict-Transport-Security: max-age=15552000 (no includeSubDomains, no preload, not gated on req.secure). app.ts also calls app.disable('x-powered-by').

The middleware is mounted FIRST, before cors(), because cors() answers preflights itself without calling next(); mounted after it, the preflight 204 would carry no security headers.

CSP is intentionally inert: the API returns JSON, an empty 204 and one tiny text/html string (GET /), so it only restricts that one HTML response; it is not a script/style policy, which would protect nothing here (the pages that run script are served by the client's host).

X-Frame-Options is kept only as a compatibility fallback for browsers that ignore frame-ancestors.

HSTS is production-only because local development is plain HTTP, and it omits includeSubDomains/preload because the API lives on a shared platform domain and both are hard to undo.

Cache-Control is deliberately NOT added: it is a behaviour change, not hardening, and ETag/304 revalidation is preserved.

Frontend/Vercel security headers (vercel.json, client CSP) are a separate concern and untouched.

CORS (including the fail-closed production fallback and credentials: true), rate limiting and Retry-After, the 1mb body limit, error statuses/bodies, GET / and auth are unchanged.

Tests: tests/securityHeaders.test.ts (11, exact values, HSTS by NODE_ENV, nothing extra) and tests/securityHeadersRoutes.test.ts (29, the real app.ts with only models/web-push mocked: GET /, 404, CORS preflight, 401, 400, 413, 429 with Retry-After, 500 and an authenticated 200 under production, development and unset NODE_ENV; CORS headers preserved; fail-closed CORS still carries the headers; ETag/304 kept with no Cache-Control).

Mutation checks: 18 mutants (moving the middleware after cors fails exactly the 3 preflight tests; unmounting, no x-powered-by disable, dropping or changing each header, loosening the CSP, HSTS always/never/req.secure-gated/with includeSubDomains/with preload/other max-age, adding Cache-Control) were all caught.

Results: server 779 passed + 31 skipped, typecheck, typecheck:tests and build clean.

Known limits: tests/api.routes.test.ts still needs MongoMemoryServer (download blocked in the sandbox) and was not run; the repo has no formatter/linter configured, so there was no formatting step; headers were verified against the app in-process, not on a live Render deployment, so confirm HSTS and the absence of X-Powered-By with curl -I after deploy.

Noticed, out of scope: Access-Control-Allow-Credentials is sent although auth is Bearer-only.

#### revoke sessions issued before a password reset (Issue #27)

**2026-10-03 · Backend · completed · Priority: high**

Auth is a stateless 7-day JWT whose middleware never read the database, so every token issued before a password reset stayed valid for up to 7 days (including an attacker's).

User now has tokenVersion (default 0); JWTs carry it as tv, signed from the same read that authenticated the caller; requireAuth is async and accepts a token only while (tv ?? 0) === (account.tokenVersion ?? 0).

Missing user -> 401, malformed tv -> 401 before any read, lookup failure -> 500 (fails closed), CastError -> 401; every rejection is the same 'Invalid or expired token'. reset-password is now ONE atomic conditional updateOne filtered on {email, code hash, expiry > now} that sets the password, clears the code, $inc's tokenVersion and empties pushSubscriptions; matchedCount !== 1 -> 400.

The earlier exists() read is only a bcrypt cost guard and decides nothing, which closes the replay race of the old findOne -> bcrypt -> save (two simultaneous requests with one code could both return 200).

Tokens with no tv and accounts with no tokenVersion both read as 0, so nothing signs anyone out on deploy and no migration is needed; a login that straddles a reset signs the old version and is born revoked.

Logout stays client-side.

Client: offline/queueProcessor.ts treated every 4xx except 408/429 as permanent, so a revoked token on reconnect discarded the entire offline queue (the interceptor clears the token on the first 401 and every later entry then went out unauthenticated and was discarded too); a 401 now stops the run and keeps that entry and everything not yet attempted, in order.

Keeping the queue made it a cross-account risk, because requests carry whatever token is current and the queue was ONE global IndexedDB key: a preserved queue would have been sent under whichever account signed in next.

The queue is now per account (sync_queue:<userId>, same convention as history in Issue #31): enqueueSyncAction binds the owner when the action is made (and rejects with nobody signed in); processSyncQueue binds the session (owner AND token) at the start, uses the owner for every read and write (including the write-back after a 401, when the interceptor has already signed everyone out) and passes { session } with every request.

A pre-call ownership check alone was a time-of-check/time-of-use race: the service builds the request later and read whichever token was current then, so an account switch in that gap would have sent A's queued mutation with B's token.

The request interceptor in services/api.ts now verifies the store against the bound session and applies the BOUND token in one synchronous step, or rejects with SessionChangedError before anything is sent (the processor then stops and keeps the rest for the owner); requests without a session are unchanged.

If the account changes while a request is in flight, that request already left as the owner and its result is not fed into the new account's UI or task cache.

The old unowned global key cannot be attributed to anyone, so it is never read or sent and is removed once with a console warning stating how many actions were discarded (pending offline changes made before this deploy are lost, same rule history used).

Tests: 20 new server tests (tests/sessionInvalidation.test.ts: real app, in-memory User double with snapshot reads, atomic conditional updateOne and gates for the double-reset and login-straddles-reset interleavings; 9 production mutants checked and all caught) and 15 + 20 + 14 client tests (offline/queueProcessor.credentials.test.ts: the real task service and API client against a recording adapter, asserting the token each queued create/update/delete actually carries and that a switch between the ownership check and the request, or in flight, sends nothing as the wrong account; offline/queueProcessor.test.ts: 401 handling and cross-account isolation on the real per-account storage; offline/syncQueue.test.ts: storage isolation, owner binding, legacy purge).

Reverting the session binding fails 7 tests, i.e. the suite reproduces the race; mutants of the queue isolation and credential-binding logic (each guard, each entry type, create/update/delete callbacks) were all caught except ones made behaviourally equivalent by deliberate redundancy; 4 real-MongoDB cases added to api.routes.test.ts; the history, AI, push and rate-limit route suites stub the version lookup at 0 with their existing legacy-shape tokens.

Results: server 739 passed + 31 skipped, client 156 passed, server typecheck, test typecheck and build and client build clean.

Known limits: tests/api.routes.test.ts needs MongoMemoryServer, whose binary cannot be downloaded in the sandbox, so its 31 tests (27 existing + 4 new) were NOT run here; a request already past requireAuth when the reset commits finishes; one indexed read per authenticated request is added by design; the task cache (offline/cache.ts) is still one global IndexedDB key (unchanged, out of scope); Express is 5.2.1 so the async requireAuth's rejections reach the error handler (verified).

Noticed, out of scope: Settings -> Change password sends a signed-in user to /forgot-password, which redirects them to the dashboard; the 401 interceptor also fires on a wrong-password login.

#### 3009: harden Web Push subscription and relay boundaries (Issue #26)

**2026-10-02 · Backend · completed · Priority: high**

##### Subscription validation and storage

Subscribe now validates the endpoint (string <= 2048, no whitespace/control chars, valid https URL, no credentials, default port, DNS-name host only: no IP literal in any spelling, no localhost/single-label/.local/.internal), p256dh (unpadded canonical base64url, exactly 65 bytes) and auth (exactly 16 bytes) per RFC 8291, and expirationTime (null/omitted or a future integer ms); only endpoint, expirationTime and keys are stored.

Dedup and the per-user bound are atomic: the old $pull-then-$push (which could duplicate under concurrent requests) is replaced by single-document conditional updates (refresh in place via the positional operator; else $ne-guarded $push with $each + $slice -10; else refresh if a concurrent request stored it), so duplicates are impossible and a user never holds more than 10 subscriptions; the newest wins and the oldest is dropped so legitimate users with stale endpoints can always register a new device.

Unsubscribe requires a non-empty string endpoint <= 2048 (rejecting operator objects like { $ne } that previously reached the $pull and could delete all of a user's subscriptions); unknown endpoints remain a 200 no-op.

##### Relay and delivery behavior

Relay validates title (<= 100), body (<= 500) and tag (<= 200, default halotask-push, no control chars) plus a 3993-byte serialised payload cap, before anything else; limits are derived from the client's reminder payloads and RFC 8291.

Delivery is independent per subscription with a 10 s idle socket timeout; DNS resolution has a separate cancellable 5 s hard deadline; response is { sent, failed, pruned } (failed is additive); 404/410 are pruned in one $pull, all other failures keep the subscription; a prune failure no longer turns a completed relay into a 500.

Logs contain only the push host and status, never endpoints, keys, payloads or upstream error text.

The #23 relay rate limiter is unchanged.

##### Tests and mutation coverage

Tests: 165 server tests in tests/pushRoutes.test.ts plus 97 in tests/pushNetworkGuard.test.ts (in-memory User model that emulates only the operations the controller should issue and throws on anything else, a gate that forces interleaving of concurrent requests, fake web-push); mutation checks on the dedup guard, bound, race retry, pruning, logging, timeout and each validator were caught, and two mutants (removing the in-place-refresh fast path; the explicit IPv4-mapped unwrap, which Node's BlockList already does) are behaviourally equivalent.

##### Network-level SSRF defense

SSRF (review follow-up): shape checks cannot see DNS resolution, so delivery now passes web-push an https.Agent (utils/pushNetworkGuard.ts) whose DNS lookup refuses any non-public address (loopback, RFC1918, CGNAT, link-local/metadata, reserved, ULA/link-local/multicast/NAT64/6to4 IPv6, IPv4-mapped IPv6; a mixed answer fails as a whole); the validated address is the connected address, defeating DNS rebinding.

Provider-agnostic on purpose: no hostname allowlist (browsers produce fcm.googleapis.com, updates.push.services.mozilla.com, web.push.apple.com, *.notify.windows.com, and an exact or suffix list would break others or be a broad invented one); all existing shape checks are unchanged.

##### Verification workflow and DNS limits

Added root `npm run verify` (client: test+build; server: test, typecheck, typecheck:tests, build; stops on first failure); the server test script is unchanged and still includes the Mongo-backed suite.

DNS time bound (follow-up): web-push's timeout is an idle socket timeout started before the lookup finishes, so a never-completing DNS lookup is still settled by it, but dns.lookup (getaddrinfo) cannot be cancelled and would pin a libuv threadpool thread; the guard's default resolver is now c-ares (dns.Resolver: 2 s x 2 tries per query, hard 5 s deadline, cancel() on expiry) so a stalled name leaves no work running; A+AAAA are resolved once and only the validated addresses reach the socket.

The 10 s figure is an idle timeout, not a total deadline.

##### DNS deadline tests

Tests: 97 in tests/pushNetworkGuard.test.ts (silent and answering fake UDP DNS servers, real web-push with a never-settling resolver) and 165 in tests/pushRoutes.test.ts; mutation checks on cancel, deadline, per-attempt timeout, default constants and timer cleanup were caught.

##### Trade-offs and known limits

Trade-off: c-ares ignores /etc/hosts.

Known limits: an attacker-controlled public hostname is still accepted and receives a fixed encrypted blind POST; legacy over-limit entries are trimmed only on the next new subscription; Mongo operator semantics ($ positional update, $ne on an array path, $push with $slice) are verified only against the emulation because tests/api.routes.test.ts still needs MongoMemoryServer, which cannot download its binary in the sandbox.

#### 3009: add rate limiting for authentication and sensitive endpoints (Issue #23)

**2026-10-02 · Backend · completed · Priority: high**

##### Design and deployment scope

Added a small fixed-window, process-local rate limiter (middleware/rateLimit.ts; every number in config/rateLimits.ts; no new dependency, no shared store).

Topology: one long-lived Node process per deployment (Render primary, Railway backup, Vercel client; no cluster/pm2/replica config), so process-local state is sufficient but not globally authoritative and resets on restart; a shared store is the documented follow-up if the API is ever scaled out.

##### Protected routes and policies

Protected: POST /api/auth/login (IP 30/15min, account+IP 5/15min and hashed-account 30/60min, both refunded on success), register (IP 10/60min), forgot-password (IP 5/15min, address 3/60min), reset-password (IP 10/15min, address 5/15min refunded on success), /api/ai/parse-tasks (user 20/10min, IP 60/10min, after requireAuth) and /api/push/relay (user 60/5min, after requireAuth).

Task CRUD, tree, history and push subscribe/unsubscribe are deliberately not limited.

##### Enforcement and capacity behavior

A request is refused if any rule is exhausted; checks run before anything is consumed, attempts are counted up front so parallel requests cannot slip under the limit, and memory is bounded without ever evicting a live bucket: expired buckets are reclaimed, and when a rule's store (20,000 keys) is full of live buckets a request with a NEW key gets the normal 429 (Retry-After = earliest expiry) while existing keys keep being enforced (a flood of unique keys is a denial of service against new keys for at most one window, never a way to reset someone's active limit).

E-mail keys are salted HMACs of the normalised address, IPv6 is bucketed by /64 via Node's net parsers (invalid addresses share one 'unknown' bucket).

Client IP: app.set('trust proxy', TRUST_PROXY_HOPS) with default 0 (forwarded headers ignored); N hops trusts only the N nearest proxies so prepended X-Forwarded-For entries are never believed; malformed values fail startup; production warns when 0; Local development 0, Render 1, Railway unverified (no value claimed).

Previously trust proxy was unset, so behind a platform proxy the old forgot-password limiter keyed everyone to the proxy's address. 429 contract: { message: 'Too many requests.

Please try again later.' } plus Retry-After (whole seconds); no rule, key or count is exposed.

Forgot-password keeps its neutral 200 for known and unknown addresses and its address bucket counts the submitted address regardless of existence, so the 429 point and body are identical (tested end to end).

The old in-controller forgotAttempts Map was removed and superseded.

##### Tests and mutation coverage

Tests: 118 new server tests (77 limiter unit tests with an injected clock, including capacity and IPv6 normalisation, 41 against the real app with mocked models, fake timers and per-test TRUST_PROXY_HOPS); tests/aiRoutes.test.ts and tests/api.routes.test.ts now reset limiter counters in beforeEach (limiting is covered separately).

Mutation checks on the boundary, refund, trust-proxy, route wiring and bucket keys were caught; one mutant (dropping the redundant expiry guard in the check phase) is behaviourally equivalent.

##### Known limits

Known limits: counters are per process and reset on restart; fixed windows allow up to 2x across a boundary; the account-wide login cap can deny an owner for up to an hour during a distributed attack; tests/api.routes.test.ts still needs MongoMemoryServer, which cannot download its binary in the sandbox, so its limiter-reset edit is unverified here.

##### Out of scope

Noticed, out of scope: push subscribe accepts any endpoint URL that relay then POSTs to, and a user's subscription list is unbounded.

#### 3009: move AI task creation behind the authenticated backend (Issue #22)

**2026-10-01 · Bugfix · completed · Priority: high**

The browser called Groq directly with a Bearer key read from import.meta.env.VITE_GROQ_API_KEY, so the secret was shipped in the client bundle.

AI parsing now goes through POST /api/ai/parse-tasks behind the existing requireAuth middleware.

Request: { prompt } (non-empty after trimming, max 2000 chars; any provider/model/url/temperature fields are ignored because provider, model, endpoint and max_tokens are server constants).

Response: 200 { tasks: [{ title, priority, dueDate?, estimatedMinutes?, tags, description }] }; the server runs the same parsing prompt and sanitises the model output (max 20 tasks, bounded title/description/tags, real YYYY-MM-DD dates, valid minutes), and the client keeps its draft mapping so the UX is unchanged.

Validation runs before any provider call.

Errors are generic: 400 invalid, 429 provider rate-limited, 502 provider unavailable/auth failure/bad output (a provider 401/403 is never forwarded as 401, which would log the user out), 504 timeout (20s), 503 GROQ_API_KEY not configured; provider text, the key, prompts and generated content are never returned or logged.

The key lives only in the server-only GROQ_API_KEY (config/env.ts getGroqApiKey; documented in server .env.example, .env.production and README; server.ts warns when unset).

VITE_GROQ_API_KEY was removed from client code and env files, and the client production bundle was scanned and contains no provider reference.

Rate limiting: no reusable limiter exists; per the issue none was built, the endpoint is bounded by auth, prompt cap, max_tokens and timeout, and per-user limiting depends on Issue #23.

Tests: 41 new server tests (39 in aiRoutes.test.ts with fetch mocked, 2 in env.test.ts) and 16 new client tests (aiService, hook, and a source scan that fails if a provider reference or key variable reappears).

Known limits: tests/api.routes.test.ts still needs MongoMemoryServer, which cannot download its binary in the sandbox; no per-user rate limit until Issue #23; the prompt's 'today' is the server UTC date, as the browser's was.

#### 3009: fix History source of truth, date semantics, and sync reliability (Issue #31)

**2026-10-01 · Bugfix · completed · Priority: high**

##### Problem and data model

Client history lived only in one global IndexedDB key (task_history) shared by every account on the browser, getWeekHistory() never read the server so a cleared IndexedDB lost history even though snapshots had been pushed, failed pushes were swallowed and never retried, and the server built its GET window with toISOString() (UTC) while the client used local calendar days.

The server also accepted any YYYY-MM-DD on PUT /api/history/today, coerced numbers with Number(x) || 0 and stored completedTasks with no shape or bounds.

Model: the history of a day is the SET of completed tasks keyed by task id; count and minutes are recomputed from it, so reconciling cannot double-count.

##### Source of truth and reconciliation

The server is the durable source of truth; IndexedDB (now per user: task_history:<userId>) is the offline cache and outbox.

Every local change and the first read of a session run pull -> merge -> push: a pending local snapshot is merged into the server row as (server - tasks this device un-completed) U local by task id and is never allowed to replace the server row wholesale, so a device that was offline cannot erase tasks another device completed (server A,B,C + pending local A,B stays A,B,C and nothing is sent).

A task is removed only when this device itself saw it stop being completed. pendingSync clears only when the exact pushed revision is acknowledged, transient failures are retried (throttled), a payload 400 is permanent but a DATE_* 400 is retried, bursts of edits coalesce, snapshots are applied in request order (fixed a race where the one-time legacy purge let a later snapshot jump the lock), and a push is skipped if the account changed.

No timestamps are compared, so clock skew cannot reorder snapshots.

##### Calendar-day contract

Calendar days: ONE convention.

A history date is the user's local calendar day = the calendar date of an instant shifted by the user's UTC offset.

The client declares utcOffsetMinutes (-720..840) on every history request; the server validates 'today' from its clock plus that offset with NO clock-skew tolerance (exactly one date: yesterday and tomorrow are rejected; failures carry codes DATE_NOT_TODAY / DATE_OUT_OF_RANGE, which the client treats as retryable while other 400s stay permanent) and has no default offset and no UTC fallback (GET requires endDate and utcOffsetMinutes; calls without them are rejected).

API: PUT /today accepts only today at the declared offset; PUT /:date is a bounded backfill (last 7 days, never future) required because snapshots are queued and pushed after their own day has ended (call path: reconcile -> pushEntry -> date === today ?

PUT /today : PUT /:date).

GET days must be a single integer 1-90 (rejected, not clamped); repeated/structured params, non-finite/negative/excessive numbers, malformed or duplicate completedTasks, oversized arrays and invalid/future dates are rejected with 400 (utils/historyValidators.ts); GET returns updatedAt (null for days with no record).

##### Legacy behavior

Legacy: the old global task_history key has no provable owner, so it is discarded, never read, merged, pushed or assigned to whichever user logs in next; it is deleted on first use and server-persisted history is recoverable.

##### Tests and coverage

Tests: 62 client history tests and 223 server history tests (Mongo-independent: mocked model with the real router and auth), including merge-by-id cases, a 1024-case union property test, UTC+14, UTC-12, India, Los Angeles (PDT and PST), DST transitions, midnight boundaries (cross-checked against Intl), legacy purge and user isolation.

##### Scope boundary

Growth Tree reward rules and the Growth Tree's own UTC streak date are unchanged.

##### Known limits

Known limits: tests/api.routes.test.ts needs MongoMemoryServer, which cannot download a binary in the sandbox; two devices that pull and push within the same short GET-PUT gap can still overwrite each other (closing it needs an atomic server-side merge, untestable here); the global tasks cache (offline/cache.ts) has the same cross-user bug class and is not addressed.

### September 2026

#### 3009: isolate Growth Tree client state per authenticated user (Issue #30)

**2026-09-30 · Bugfix · completed · Priority: high**

Fixed an account-to-account contamination bug in the client Growth Tree persistence layer: state lived under one global IndexedDB key (growth_tree) with an owner-less module-level cache, so after logout/login on a shared browser user A's local XP and awardedTaskIds could be merged into user B's state and pushed to B's server record. treeStorage.ts now keys IndexedDB records as growth_tree:<userId> (user id from useAuthStore, via the existing offlineDb; no schema change) and the in-memory cache records its owner, so getTreeState() never returns another user's state. initTreeStorage() throws TreeIdentityError when there is no authenticated user and discards its result (no cache write, IndexedDB write or server push) if the user changes while it is awaiting local or server state; setTreeState() throws unless init has completed for the current user.

Legacy unscoped data (growth_tree in IndexedDB, halotask:growth_tree in localStorage) has no provable owner, so it is never read or migrated and is deleted on init; the server copy is the recovery path for progress that was successfully synchronized. clearAuth() intentionally does not clear Growth Tree state: owner-scoped keys and cache already prevent cross-user reads, and wiping on logout or 401 would destroy the previous user's unsynced offline progress. useDashboardGrowth re-initialises when the user id changes and skips awards on identity mismatch; InsightsPage now handles an init rejection explicitly (logs and shows no tree while the rest of the page loads).

Reward rules, XP values, streak/health rules, stage thresholds and merge semantics are unchanged.

Added 13 regression tests (two users on shared storage, logout/login cycles, higher local XP vs lower server XP, awardedTaskIds isolation, mid-init account switch, no-user failure, legacy purge, single-user/offline/merge behaviour).

Full client suite (29 tests), tsc -b and vite build pass.

Known follow-up: the global tasks cache in offline/cache.ts has the same cross-user bug class and is not addressed here.

#### 3009: harden server startup, shutdown, CORS, and request limits

**2026-09-30 · Backend · status not recorded · Priority: not recorded**

startServer() now has an explicit .catch() (previously `void startServer();` with no rejection handling), so a startup-specific failure like connectDB() rejecting gets a clear "Failed to start server" log and a non-zero exit instead of silently becoming an unhandled rejection.

Extracted resolveOrigin() (CORS) into src/config/cors.ts and the startup-failure/graceful-shutdown logic into src/utils/processLifecycle.ts (exitWithFatalError(), createGracefulShutdown()) as standalone, dependency-injected functions so they're unit-testable without spawning a real process or opening a real HTTP/DB connection; behavior is unchanged (CORS still fails closed in production when CLIENT_ORIGIN is missing, dev still falls back to localhost, shutdown still closes the HTTP server before Mongoose with a 10s unref'd force-exit safety timer).

Fixed a real bug found while extracting this: the global error handler in app.ts flattened every error to a generic 500, including body-parser's own express.json() errors for an oversized body (413, PayloadTooLargeError) or malformed JSON (400, SyntaxError) - both were being reported as 500 even though body-parser already knew the correct status.

Added src/utils/httpErrors.ts (isPayloadTooLargeError(), isMalformedJsonBodyError()) with type guards verified empirically against the installed body-parser version, and the error handler now checks those first.

Added unit tests for resolveOrigin(), exitWithFatalError()/createGracefulShutdown() (including force-exit-on-timeout, no-double-exit-on-a-second-signal, and resilience to closeServer/closeDb errors), and the httpErrors guards - none need MongoDB.

Added tests/httpBoundary.test.ts, a supertest-based integration suite exercising the real CORS/body-limit/error-handler wiring end to end (also without MongoDB, by building a small app from the same middleware/resolver rather than importing src/app.ts directly, which would otherwise trigger a Mongoose "Cannot overwrite model" error when re-imported under different env vars in the same test run).

Documented the 1MB request body limit and the CORS fail-closed behavior in README.md and docs/context.md.

#### 2609: harden task API validation and query boundaries

**2026-09-26 · Backend · completed · Priority: high**

Malformed task ids on PUT/DELETE now return 400 instead of a 500 from an unhandled Mongoose CastError.

Task body validation (title, description, tags, priority, dueDate, estimatedMinutes) is centralized in taskValidators.ts and applied identically on create and update, so an empty/whitespace title or an invalid due date is rejected consistently regardless of endpoint (previously update silently dropped an empty title instead of rejecting it).

Added length/count limits: title 200 chars, description 2000 chars, up to 20 tags of 50 chars each, estimatedMinutes 0-100000.

GET /api/tasks is now paginated (default and max page size 200) with page/limit/total/hasMore added additively to the response.

Fixed a real backward-compatibility gap found in review: the frontend's taskService.getTasks() previously assumed a single page had every task, which would have silently truncated any user with >200 tasks; it now transparently loops pages until hasMore is false (capped at 500 pages as a runaway-loop guard), so the paginated backend is invisible to the rest of the app.

Also fixed estimatedMinutes accepting an empty string as 0 (Number('') === 0), tightened the pagination parser to use Number.isSafeInteger and to reject repeated/array query params (?page=2&page=999) instead of silently taking the first value. findOneAndUpdate now runs schema validators.

Added unit tests for the validators/pagination parser/taskService pagination-consumption and integration tests for malformed ids, invalid dates, empty/over-length titles, invalid priority, tag limits, estimatedMinutes bounds (including the empty-string case), and pagination boundaries including ownership filtering.

Follow-up from review: the client's 500-page safety ceiling now throws an explicit error instead of returning a silently truncated task list, and the aggregated result reports hasMore: false so its pagination metadata is internally consistent.

#### 2609: harden authentication and password recovery security

**2026-09-26 · Backend · completed · Priority: high**

Made registration and reset-password validation consistent (shared password-minimum, email-format, and name normalization/validation rules across register, login, forgot-password, and reset-password), and RESET_TOKEN_TTL_MINUTES is now validated at server startup so a malformed value fails fast instead of silently producing reset tokens that expire immediately or never.

Confirmed reset codes already use crypto.randomInt (not Math.random) and that reset codes are never logged when a configured email transport fails.

Added unit tests for the new validators/config parsing and integration tests for the register-validation and forgot/reset-password round trip.

#### 2609: fix cold-start overlay completion and add manual dismiss

**2026-09-26 · Bugfix · completed · Priority: high**

Replaced the settled-request-only completion signal with a genuine success/error outcome so the cold-start overlay never claims the server is ready after a failed request, fixed a race where the entrance animation could stomp a manual dismiss, and added a keyboard-accessible manual close button so users are never stuck waiting on the Task Tapper screen.

Added Vitest + Testing Library coverage for the automatic and manual completion paths.

### May 2026

#### 2605: align insights cards with persisted completed history

**2026-05-26 · Bugfix · completed · Priority: medium**

Update the Insights page to read Completed Today and Work Done Today from the same persisted daily history snapshot used by the dashboard, so clear-completed no longer causes a mismatch between pages.

#### 2605: preserve Completed Today after clearing finished tasks

**2026-05-26 · Bugfix · completed · Priority: medium**

Switch the dashboard productivity snapshot to the persisted day history entry and read the latest committed task state before snapshotting during clear-completed, so clearing finished tasks no longer zeros the Completed Today and Work Done Today cards.

#### 2605: preserve completed-task history when clearing completed items

**2026-05-26 · Bugfix · completed · Priority: medium**

Add a skipSnapshot option to task persistence so clear-completed no longer overwrites the pre-delete weekly snapshot, keeping Completed Today history intact.

#### 2605: rewrite insights page with weekly summary and task drill-downs

**2026-05-26 · Feature · completed · Priority: high**

Replace the insights overview with a full analytics page, add clickable task stat cards that open the shared InsightModal, enable optimistic task toggling from the modal, surface tag breakdowns and day-of-week patterns, and add weekly summary chips for streak, week total, work done, and best day.

#### 2605: add five-step onboarding flow and onboarding gate

**2026-05-26 · Feature · completed · Priority: high**

Add a full-screen onboarding page with five steps, onboarding completion session flags, protected /onboarding routing, register redirect, and authenticated entry gating.

#### 2405: add title bar image and favicon

**2026-05-25 · Frontend · completed · Priority: low**

Added a custom title bar image and browser favicon; updated header layout and CSS; added favicon link in index.html.

#### 2405: add PWA installability and Web Push relay support

**2026-05-25 · Feature · completed · Priority: high**

Add the PWA manifest, service worker, generated app icons, a client push subscription hook, reminder-to-push relay wiring, and authenticated server push subscribe/unsubscribe/relay endpoints with VAPID setup.

#### 2405: add AI task creation with Groq parsing and draft preview flow

**2026-05-24 · Feature · completed · Priority: high**

Add a Groq-powered AI task parser hook (llama-3.3-70b-versatile, OpenAI-compatible endpoint), AI-aware task form wiring, draft preview/confirmation UI, and sequential live task creation that persists tasks into the current list.

#### 2405: add cold-start Task Tapper overlay for slow server wakes

**2026-05-24 · Feature · completed · Priority: high**

Bump the API timeout to 60s, add a 3s cold-start timer in dashboard sync, and mount a full-screen Task Tapper overlay that auto-dismisses once the server responds.

#### 2305: switch toolbar meta collapse to max-height with open overflow visibility

**2026-05-23 · Bugfix · completed · Priority: low**

Replace the toolbar meta wrapper's grid-template-rows collapse with a max-height transition and open-state overflow: visible so the reminder dropdown can escape the container while the meta block remains collapsible.

#### 2305: focus task title input on desktop; pass autoFocus/inputRef through forms

**2026-05-23 · Frontend · completed · Priority: medium**

Add `autoFocus` and `inputRef` props to TaskFormFields and TaskCreateForm; pass `autoFocus` from TaskCreateSheet; add `titleInputRef` in DashboardPage and focus the sidebar title input on desktop Add action.

#### 2305: fix input ref typing for titleInputRef

**2026-05-23 · Bugfix · completed · Priority: low**

Correct `RefObject` typing to allow `null` for `inputRef` props in TaskFormFields and TaskCreateForm to match `useRef(null)` signature and prevent TypeScript errors during build.

#### 2305: FAB SVG and interaction improvements; toolbar CTA sizing on mobile

**2026-05-23 · Frontend · completed · Priority: low**

Replace FAB text with a crisp SVG crosshair-plus, center SVG reliably via grid layout, add hover ring glow and improved active press feedback; allow toolbar primary CTA to size naturally on mobile so the '+ New task' button fits inline.

#### 2305/v6: add server-backed 7-day history sync and responsive task-sheet/filter updates

**2026-05-23 · Feature · completed · Priority: high**

Applied v6 updates across client and server: added collapsible advanced filter CSS and non-squishing segment tabs, switched desktop TaskCreateSheet from hidden to centered modal while hiding toolbar '+ New task' CTA on mobile, changed Dashboard add-task action to always open the sheet, preserved completed-today counts by snapshotting before clear-completed deletes, synced local history snapshots to server via new historyService, and added authenticated /api/history endpoints with DayHistory model, controller, routes, and app wiring.

#### 2305/v7: keep Add Task visible, collapse toolbar metadata, and persist reminder session state

**2026-05-23 · Feature · completed · Priority: high**

Applied v7 updates across client UI and reminders: restored the Add Task CTA on all viewports, removed the desktop sheet modal conversion so the task sheet stays a bottom sheet everywhere, added a collapsible toolbar-meta section driven by controlled filtersExpanded state, updated reminder checkbox layout and accent styling, and persisted fired reminder keys in sessionStorage for the current browser tab session.

#### Add 7-day local history snapshots and Insights week chart

**2026-05-21 · Feature · completed · Priority: medium**

Added `offline/history.ts` to maintain a rolling 7-day snapshot of completed tasks (completedCount, workDoneMinutes, completedTasks).

Integrated `updateTodaySnapshot` into the dashboard task persistence flow so snapshots stay current.

Enhanced `InsightsPage` to load and render the 7-day history chart with per-day details.

Also added week-history CSS to halotasks-client/src/styles/app.css.

#### Add completed task history section and completedAt tracking

**2026-05-20 · Feature · completed · Priority: high**

Created CompletedSection component to surface a collapsible completed-task history list with re-activate and delete actions.

Added completedAt to the Task type and updated task completion analytics to prefer completedAt while falling back to updatedAt for older records.

Updated the task backend model and update flow to stamp completedAt when a task transitions to completed and clear it when reopened.

Added dashboard styling for the completed section so it matches the existing task list visuals.

#### Implement tree API endpoints with anti-cheat validation and client-side sync

**2026-05-19 · Backend · completed · Priority: high**

Added treeState nested schema to User model with XP, leaves, streak tracking, health/stage enums, and awardedTaskIds array.

Created tree.controller.ts with getTree() and patchTree() endpoints featuring anti-cheat XP validation (append-only check), enum validation for health/stage, and clean $set builder with Math.max guards.

Created tree.routes.ts with requireAuth middleware.

Enhanced app.ts with resolveOrigin() function that fails-closed in production when CLIENT_ORIGIN not set, provides localhost fallbacks in dev, added express.json({ limit: '1mb' }) to prevent memory exhaustion, and upgraded error handler with isDev branching (surface errors in dev, generic messages in production).

On client: created treeService.ts with getTree() and patchTree() API methods, upgraded treeStorage.ts to local-first with server sync: localStorage migration to IndexedDB, merge strategy (higher XP wins, union awardedTaskIds), fire-and-forget server persistence, and offline-first source of truth.

#### Harden MongoDB DNS fallback and add production-grade startup/shutdown

**2026-05-19 · Ops · completed · Priority: high**

Enhanced db.ts to save and restore DNS servers, preventing fallback DNS from leaking into email/API calls elsewhere in process.

Added startup validation to server.ts that fail-fasts on missing JWT_SECRET and MONGO_URI.

Registered global uncaughtException and unhandledRejection handlers before DB connect.

Implemented graceful shutdown on SIGTERM/SIGINT: stops accepting new connections, waits for in-flight requests, closes MongoDB, with 10-second force-exit timeout.

Enhanced logging throughout for visibility.

#### Harden password reset code generation and error handling

**2026-05-18 · Security · completed · Priority: high**

Replaced Math.random() with crypto.randomInt(100000, 1000000) for cryptographically secure 6-digit reset codes.

Restructured sendResetPasswordEmail to distinguish between configured-but-failed transports (error logged, code NOT logged) versus unconfigured demo mode (code logged for testing).

Added explicit Promise<void> return type to sendResetPasswordEmail.

Updated requireAuth middleware to return generic 'Internal server error' to clients while logging full JWT_SECRET configuration details to console.error for server visibility.

#### Add InsightModal with task completion UI and card interactivity

**2026-05-18 · Feature · completed · Priority: high**

Created new InsightModal reusable component for viewing task subsets per card type.

Mobile renders as bottom-sheet with slideUp animation, desktop as centered 480px card.

Each modal displays sorted task lists (overdue by date, due-today by priority, etc.) with circular toggle buttons for completion and strikethrough completed titles.

Integrated into SmartSections with openModal state tracking which card type is open.

Made InsightCard components into <button> elements with hover/focus interactive states.

Modal stays open after toggling to enable batch completion workflow.

#### Fix scroll lock on desktop sheets and add mobile + New task button

**2026-05-18 · Bugfix · completed · Priority: high**

Added window.matchMedia check to TaskCreateSheet and GrowthTreeSheet so scroll lock only applies on mobile (max-width: 767px) where sheets are visible.

On desktop, sheets are display:none via CSS, so the previous always-on lock would freeze page scroll with no visible sheet to close.

Added optional onAddTask prop to TaskFilters with mobile-visible '+ New task' button that opens the create sheet.

Button positioned right of status segment pills using new .filter-segment-row flex layout.

#### Enhance SmartSections with work-done metrics and refactor GrowthTree styles

**2026-05-18 · Feature · completed · Priority: high**

Added sixth productivity card (Work Done Today) to SmartSections component with estimated minutes formatting helper.

Refactored GrowthTree.module.css to use CSS variables instead of hardcoded colors, improving theme consistency and maintainability.

Updated taskInsights utility with getWorkDoneToday() function to track completed task workload.

#### Add insights overview page

**2026-05-14 · Feature · completed · Priority: high**

Replaced the insights stub with a data-driven page that loads live or cached tasks, initializes growth state, shows today-at-a-glance metrics, renders task completion and priority breakdowns, and embeds the Growth Tree view.

#### Build out reminder notification settings UI

**2026-05-14 · Feature · completed · Priority: high**

Replaced the reminders placeholder with a full settings surface for browser notification permission, a master reminders toggle, per-alert switches, buffer time selection, and quiet-hours scheduling, with disabled-state handling when reminders are turned off.

#### Improve adaptive theme accessibility and control contrast

**2026-05-14 · Accessibility · completed · Priority: high**

Adjusted the adaptive theme control to use a proper label association, aria-describedby wiring, top-aligned toggle layout, stronger unchecked track contrast, flex-safe switch sizing, and dynamic theme-card aria labels.

#### Add adaptive theme controls to Settings page

**2026-05-13 · Feature · completed · Priority: high**

Replaced the Settings stub with a full appearance and account screen, including the adaptive toggle switch, manual theme override banner with reset action, theme cards with per-theme accent dots, and the password change link.

#### Add protected dashboard subpages

**2026-05-13 · Feature · completed · Priority: high**

Added protected routes for /dashboard/insights, /dashboard/reminders, and /dashboard/settings, each rendered inside the shared AppLayout so unauthenticated users are redirected consistently.

#### Sync orb display with live Growth Tree data

**2026-05-13 · Feature · completed · Priority: high**

Added orb data context updates so the floating orb reflects live XP/stage/progress from treeState with safe defaults while loading, while preserving desktop tooltip behavior and mobile sheet behavior.

#### Add Growth Tree sheet and orb handler

**2026-05-12 · Feature · completed · Priority: high**

Added GrowthTreeSheet mobile drawer and OrbContext with useRegisterOrbTap so pages can register orb handlers.

Orb tap opens the sheet on mobile and preserves tooltip fallback on desktop to avoid locking scroll.

#### Prevent offline deletions from disappearing when queue write fails

**2026-05-12 · Bugfix · completed · Priority: high**

Changed offline delete flows to enqueue first and only remove from UI state after successful queueing for single, completed-bulk, and selected-bulk deletes.

Added a clear user-facing failure message when storage is unavailable.

#### Added mobile task create sheet drawer

**2026-05-12 · Feature · completed · Priority: high**

Introduced TaskCreateSheet with slide-up mobile drawer UX, Escape/backdrop close behavior, body scroll locking, focus management, and router-state opening via FAB with optimistic close on submit.

#### Added desktop header nav and fixed responsive spacing

**2026-05-12 · Frontend · completed · Priority: high**

Added desktop navigation links in AppLayout header using shared NAV_ITEMS and active state aria-current, and fixed desktop main padding when bottom nav is hidden.

#### Fixed dashboard two-column grid child structure

**2026-05-12 · Bugfix · completed · Priority: high**

Wrapped dashboard toolbar and content panel in main-column so dashboard-page maps cleanly to sidebar + main content columns and prevents panel wrapping behind sidebar.

#### Cleaned and reorganized server upgrade plan

**2026-05-12 · Docs · completed · Priority: high**

Refactored server_upgrade_plan.md into a single structured roadmap grouped by priority with normalized issue sections and clear recommendations.

#### Aligned app.css with assistance baseline and fixed desktop overlap

**2026-05-12 · Frontend · completed · Priority: high**

Added missing empty-state and reminder-note selectors, validated authenticated dashboard layout, and fixed desktop FAB overlap with toolbar actions.

#### Hardened growth storage and offline queue handling

**2026-05-11 · Frontend · completed · Priority: high**

Added batch-5 growth storage initialization and serialized sync queue writes to keep task progress and offline actions stable.

#### Prevent permanent sync errors from retrying forever

**2026-05-11 · Bugfix · completed · Priority: high**

Updated the offline queue processor to detect permanent 4xx failures, discard impossible entries, and keep transient errors queued for retry.

#### Updated dashboard toolbar and productivity snapshot

**2026-05-11 · Frontend · completed · Priority: high**

Wrapped the dashboard controls in a dedicated toolbar shell, upgraded SmartSections to iconified insight cards, and synced the dashboard layout and toolbar styles.

#### Completed component accessibility audit and batch implementations

**2026-05-11 · Accessibility · completed · Priority: high**

Implemented ARIA attributes across all components.

Batch 1: TagInput + TaskFormFields with full ARIA support.

Batch 2: TaskCreateForm, TaskFilters, TaskEditForm with semantic HTML.

Batch 3: GrowthTree, ReminderSettings with permission display.

Added form field labels, filter segments, and permission badge styles.

#### Build validation after component updates

**2026-05-11 · Frontend · completed · Priority: high**

All builds passed successfully. 137 modules transformed, 351.50 KB JS / 111.80 KB gzip, 49.92 KB CSS / 9.37 KB gzip.

No TypeScript errors or warnings.
## Categories

| Category | Use Case |
|----------|----------|
| **Frontend** | UI components, styling, client-side features |
| **Backend** | APIs, business logic, database changes |
| **Accessibility** | ARIA attributes, keyboard navigation, screen reader support |
| **Docs** | Documentation, guides, README updates |
| **Config** | Build configuration, env variables, dependencies |
| **CI/CD** | Testing, deployment, automation |
| **Ops** | Monitoring, infrastructure, DevOps |
| **Planning** | Roadmap, strategy, architecture decisions |
| **Refactor** | Code cleanup, performance optimization |
| **Bugfix** | Bug fixes, hotpatches, issue resolution |
| **Feature** | New features and capabilities |
| **Performance** | Speed optimization, bundle size reduction |

---

## See Also

- `.logs` — Machine-readable JSON changelog with full metadata
- `CHANGELOG_GUIDE.md` — Complete documentation and best practices
- `.githooks/post-commit` — Optional git hook for auto-logging commits

### December 2026

#### Project task assignments, server: assign, unassign, own status and assignees on every task (Team/Projects P5b)

**2026-12-09 · Feature · completed · Priority: high**

Server only; no client change, no personal file changed (Task.model, taskMutations, taskSync, taskCompletion, treeAward, completionRecords, taskConflict, taskValidators and mutationFingerprint are byte-identical). Behind PROJECTS_ENABLED like every project route. New TaskAssignment collection (one row per task and user; soft unassign with removedAt; unique (taskId, userId); indexes (projectId, taskId, removedAt) and (projectId, rev)) and three target-state routes under /api/projects/:projectId/tasks/:taskId/assignees/:userId: PUT (assign, or revive a removed row as todo), DELETE (unassign) and PATCH {status: todo|doing|done} (the assignee for their own row, or an Owner for any). No mutation id: repeating a request that is already true answers 200 and writes nothing (the status write requires the stored status to differ, so two concurrent identical PATCH requests move rev once). A Member's PATCH on anyone but themselves is 403 before the target is examined; an Owner reaches the target and gets 404 Assignee not found for a malformed id or a user who is not assigned. Only an active member can be assigned (400 ASSIGNEE_NOT_A_MEMBER); at most 20 active assignees, counted over active members (409 ASSIGNEE_LIMIT_REACHED, an abuse bound that concurrent requests can overshoot). An assignment write touches only its own row, never the task document. Every task view now carries `assignees` ({userId, status, doneAt, assignedBy}), read at read time from rows that are not removed AND belong to an active member, so a member who leaves disappears from every task with nothing written; lists read the whole page with one assignment query. Close/reopen now apply the D5.2 rule with the real assignees. Every assignment write increments the row's rev in the same write (the one write module, services/projectTaskWrites.ts, now covers both models), and the list version token has the new shape 2.<membershipRevision>.<taskCount>.<taskRevSum>.<assignmentCount>.<assignmentRevSum>, still computed before the list is read. A structure test checks every ProjectMember write runs in the project-lock transaction (that is how a leaving assignee moves the token). Canonical contract: halotasks-server/tests/contracts/projectTasks.json (extended). Verification: server default suite (without *.realmongo and api.routes) 76 files / 3,769 tests passed; typecheck, typecheck:tests and build passed; 37 mutation checks, 36 caught (two needed new tests) and 1 equivalent (assignee id read from a body, unreachable behind strict bodies). Mocked: the ProjectTask and TaskAssignment models are strict in-memory doubles. Needs real MongoDB (CI): tests/projectTasks.realmongo.test.ts (unique (taskId, userId) index, concurrent assigns, identical concurrent status changes, revive/unassign/status races, the 20-assignee bound, token property over tasks and assignments).

#### Project tasks, server: create, edit, close/reopen, delete/restore and a version token (Team/Projects P5a)

**2026-12-08 · Feature · completed · Priority: high**

Server only; no client change, no personal file changed (Task.model, taskMutations, taskSync, taskCompletion, treeAward, completionRecords, taskConflict, taskValidators and mutationFingerprint are byte-identical). Behind PROJECTS_ENABLED like every project route. New ProjectTask collection (no userId; soft delete; indexes (projectId,status,deletedAt,createdAt), unique partial (projectId,createdBy,createMutationId), (projectId,rev)) and eight routes under /api/projects/:projectId/tasks: list (open, closed, Owner-only deleted), create, get, patch, close, reopen, delete, restore. Every write carries a required mutationId: create is deduplicated by the unique index, other writes push {id,fp,by} onto a 50-entry marker in the same single-document write. Markers are scoped to (id, member): the same id from another member is an independent mutation; the same member replaying gets 200, reusing the id with another payload gets 409 MUTATION_ID_REUSED. A successful no-op (close of a closed task, reopen of an open one, restore of a task that is not deleted, including one produced by a concurrent request) is recorded in the same way (marker + rev, no business field), so its id stays a replay after the state changes again. Edits with `base` reuse the personal #62 evaluateBase unchanged (409 TASK_FIELD_CONFLICT, bounded retries, 503 TASK_BUSY); close/reopen is a compare-and-set on status; a second delete with a new id is 404. Restore is a per-task Owner rule on task.delete. Project dueDate accepts only a real YYYY-MM-DD and is stored at 00:00:00.000Z (the personal parser is untouched); dueTime is a floating wall-clock value that is never converted. The list version token is 1.<membershipRevision>.<taskCount>.<sumOfRev> (a per-document rev incremented in the same write by the one write module, services/projectTaskWrites.ts; never a timestamp), computed before the list is read; ?known= answers {unchanged:true}. Limits: 500 open tasks, 120 task writes per minute per user. The D2 boundary guard is narrowed to named personal modules plus a pinned allow-list of six shared modules (C3). Canonical contract: halotasks-server/tests/contracts/projectTasks.json. Verification: server default suite (without *.realmongo and api.routes) 75 files / 3,637 tests passed; typecheck, typecheck:tests and build passed; 36 mutation checks, 35 caught (two needed new tests) and 1 equivalent (creator from body, unreachable behind strict bodies). Mocked: the ProjectTask model is a strict in-memory double. Needs real MongoDB (CI): tests/projectTasks.realmongo.test.ts (unique create index, concurrent create/close/edit, same-id-two-members, recorded no-ops, marker rotation, rev-sum property, dueTime guard).

#### Invitations: invite, resend, list pending and revoke (Team/Projects P4c Patch C)

**2026-12-07 · Feature · completed · Priority: high**

Client only (plus test-only server contract tests); no server behaviour, endpoint, authorization or schema change. A fresh owner of an active project can invite people, see the pending invitations, resend and revoke on the members page; a member sees nothing, an archived project shows the section disabled with the reason and the list is not fetched. Online only, nothing queued; every write runs through useProjectWrite, bound to the session that clicked, and a send is never repeated by the client (each send rotates the link, mails and spends rate budget). The pending list has no saved copy (useInvitations: state tagged with session AND project, rows dropped when the connection goes,  never IndexedDB/localStorage/sessionStorage/logs/URLs). Exact pinned answers only (canonical copy halotasks-server/tests/contracts/projectInvitations.json, produced by the real server app in server tests and replayed by a client contract test): 201 {invitation, delivery} and 204 are the only successes; the pinned refusals (403, 409 archived / invite limit / already accepted, 404 Invitation not found, 503 mail or transactions unavailable, the limiter's exact 429, the four validation messages) prove nothing changed; anything else is unresolved and settled by a whole-response session-bound re-read of the pending list. For an invite or resend the op compares the normalized address, invitation id and sentAt against the list at the click: a new or rotated row is evidence (not proof) it was made; anything inconclusive stays unresolved with Check again only. Revoke: an absent row means 'no longer pending', not necessarily revoked. Delivery lines come only from the answer to a send and are session-only. Resend asks first and says the previous link stops working. Tested locally on a clean checkout of origin/main 55fac2b: client 131 files / 2858 tests, tsc and production build clean; server 73 files / 3362 tests without the MongoDB-dependent files, typecheck and typecheck:tests clean; 33 mutation checks, all caught (4 survivors closed with tests, plus one for the review finding that going offline must drop the rows read while online); real Chromium 22 checks each on the dev server and the production build (faked API). The real-MongoDB suites and P3 CI are the owner's gate.

#### Leave, member removal and ownership transfer (Team/Projects P4c Patch B)

**2026-12-06 · Feature · completed · Priority: high**

Client only (plus test-only server contract tests); no server behaviour, endpoint, authorization or schema change. A member can leave a project (also an archived one); an owner can remove a member and transfer ownership on the existing members page. Online only, nothing queued; every write runs through useProjectWrite, bound to the session that clicked, never retried automatically. Exact pinned answers only (canonical copy halotasks-server/tests/contracts/projectMembership.json, produced by the real server app in server tests and replayed by a client contract test): 204 is done; the pinned refusals (403, 409 archived / owner cannot leave / cannot remove self / already owner, 404 member not found, 503 unavailable, transfer 400s) prove nothing changed; anything else, including a lost answer, is unresolved and settled by a whole-response session-bound re-read (status 200, exact envelope and keys, this project, believable role, the caller's own row present). Leave and remove are idempotent (another try offered when the re-read shows not applied); transfer is not, so only 'target is owner and caller is a member' proves it and otherwise it stays unresolved with Check again only. A 404 never prunes saved copies except the exact 'Project not found'. After a transfer the page immediately invalidates its fresh owner state (useProjectRead.invalidate) and demotes the saved detail/list role (projectCache.demoteSavedProject, which drops the saved members copy and creates nothing), so no owner control renders until a fresh read confirms the role. Transfer needs the project name typed; confirmations name the person and focus Cancel; archived projects disable owner actions with the reason. Invitations are the next patch. Tested locally on a clean checkout of origin/main de42faf: client 128 files / 2704 tests, tsc and build clean; server 73 files / 3342 tests without the MongoDB-dependent files, typecheck and typecheck:tests clean; 23 mutation checks (1 survivor closed with a test); real Chromium 21 checks each on the dev server and the production build (faked API). The real-MongoDB suites and P3 CI are the owner's gate.

#### History canonical tests stay stable across local midnight

**2026-12-06 · Bugfix · completed · Priority: medium**

Pinned the completion-history route tests to a stable local-noon clock and derived the real-MongoDB fixture's expected local day from the exact completion timestamp. This prevents history assertions in IST from flipping to yesterday or disagreeing between setup and expectations during the first minutes after local midnight, while keeping Date as the only faked timer input.

#### Project settings and write infrastructure (Team/Projects P4c Patch A)

**2026-12-05 · Feature · completed · Priority: high**

Client only (plus test-only server contract tests); no server behaviour, endpoint, authorization or schema change. Rename/description, archive and unarchive for a project's owner on the existing project page, the shared write infrastructure later P4c patches reuse, and the cache and 404 corrections required by the P4c review. Exact answer shapes (projectResponses.ts; canonical copy halotasks-server/tests/contracts/projectAdmin.json, produced by the real server app in the server tests and equal to the client constants in a contract test): a 404 means 'projects are off' only as exactly 'Route <url> not found' for the URL sent and 'not yours' only as exactly 'Project not found'; 403, 409, 400 and 200 are believed only as their pinned bodies; anything else is unknown and never removes saved copies, never records 'projects are off' and never claims 'this did not happen'. This replaces the P4a behaviour where any 404, and any 403 on a project, removed the saved copies and a regex on the message decided 'projects are off'. useProjectWrite is the one way to run a project write: online only (nothing queued or stored), bound to the session that clicked (request and re-read), one request at a time (a lock that carries its session), never retried automatically, state tagged with the session generation. An unresolved answer triggers a session-bound re-read: effect visible is done, project gone is gone, the requested values visible (even if the project was archived since) is done, absent from a valid owner view offers another try for the idempotent settings writes, and a re-read that cannot run or is not a valid owner view (not exactly 200 `{project}`, malformed, another id, unexpected status, no longer an owner) leaves an explicit unresolved state with Check again. ProjectSettings is offered only to an owner on an answer the server gave in this session (useProjectRead exposes it as session- and project-tagged state, not a ref), never from a saved copy; it stays on screen but cannot send while the page re-reads; archived projects offer only Unarchive; the server's answer replaces the page's data and is saved to the detail copy and the matching saved-list entry in one transaction. Cache corrections: removing a project also removes its saved-list entry (only on the exact 'Project not found'); useProjectRead state is tagged with what was read as well as the session. Leave, member removal, ownership transfer and invitations are later patches. Tested locally on a clean checkout of origin/main c8f9a53: client 125 files / 2598 tests, tsc and build clean; server 73 files / 3330 tests without the MongoDB-dependent files, typecheck and typecheck:tests clean; 44 mutation checks (6 survivors and 3 review-found gaps closed with tests, 1 equivalent mutant documented); real Chromium 21 checks each on the dev server and the production build (faked API). The real-MongoDB suites and P3 CI are the owner's gate.

#### New project form (Team/Projects P4c Patch 0)

**2026-12-05 · Feature · completed · Priority: high**

Client only; the P2 API is unchanged. A minimal New project form (name, optional description) on /projects, offered only on what the server last answered for the list (never on a saved copy, an error, the first load or another account's list) and only online; creating queues and stores nothing. Answers are enforced at runtime by exact shapes (CREATE_CONTRACT, equal to halotasks-server/tests/contracts/projectCreate.json, which a test enforces): a 201 is believed only with exactly {project}, exactly the nine project keys, correct field types, an active project and role owner; a refusal only as the exact pinned body (three 400 messages, 409 PROJECT_LIMIT_REACHED, 429, and 404 'Route /api/projects not found'). Outcomes are never blurred: created, refused (the only proof nothing was created, the only thing that re-enables creating) and unresolved (anything else). Creating is not idempotent and the P2 create is not atomic (project and owner membership are separate writes), so a 500 can leave an orphan project that the list never shows: a lost or unknown answer is never retried, the same session re-reads the list, a new project with the requested name is reported as created (evidence, not proof of causality: a concurrent same-name project would be mistaken for it), and a project that is absent, or a re-read that fails, leaves the form closed in an explicit unresolved state with Check again and never claims 'not created'. projectService.create requires a bound session and sends nothing without one; the request and the re-read are bound to the session that clicked, late answers are ignored, the in-flight lock carries its session, and the whole form state is tagged with the session generation so no frame of the previous account is rendered after an account switch. Also fixes a P4a flaw: useProjectRead states are tagged with their session. Server tests only (no server change): the request contract (exact documented keys, required and optional keys, unknown keys refused with 400) and every response body. The list the form is shown on is kept with its session in the read hook's own tagged state (no render-time ref), the form refuses a baseline from another session, and projects it just created are never taken for the next one. Tested locally on a clean checkout with the P4b typecheck fix applied: client 122 files / 2455 tests, tsc and build clean; server 73 files / 3322 tests without the MongoDB-dependent files, typecheck and typecheck:tests clean; 41 mutation checks all caught; real Chromium, 20 checks each on the dev server and the production build (faked API). The real-MongoDB suites and P3 CI are the owner's gate.

#### Invitation acceptance page (Team/Projects P4b)

**2026-12-03 · Feature · completed · Priority: high**

Client only; the P3 API is unchanged. The e-mailed link /invitations/accept#token=... opens a page that is not wrapped in ProtectedRoute (its redirect drops the fragment) but follows the same launch access rule. Before React renders, main.tsx moves a well-formed token (43 base64url characters) into sessionStorage and removes the fragment from the address with history.replaceState (a damaged fragment is scrubbed too and reported as damaged; a newer link replaces an older token; a link opened in a tab already on the page is caught on fragment change). The token is never put in localStorage, IndexedDB, router state, a URL, the console or an error message. Signed-out visitors get Sign in and Create an account, which remember only the accept page path; returnPathFrom allows exactly /invitations/accept and drops any query or fragment; a new account goes to the accept page first when an invitation is held, with onboarding offered after joining. Signed in, the page shows who you are signed in as and waits for an explicit Join (nothing is sent on load, a double click sends one request, offline disables Join); it does not name the project (no preview route). The server binds acceptance to the invited e-mail: a token is captured only on /invitations/accept; a wrong account gets the same INVITATION_INVALID as an unusable invitation, shown with Use another account and Dismiss. The token is kept on invalid, archived, project full, 429, 503, a missing route, network failure and other server errors (with Try again where a retry can help), and removed only after success (200, including already a member), an explicit Dismiss, or an ordinary sign-out. Ordinary sign-outs (AppLayout, ProjectLayout, WaitingRoom) go through auth/signOut.ts; a session that ends by itself (expiry, 401) and Use another account call clearAuth directly and keep the token; src/test/signOutPaths.test.ts pins the only files allowed to end a session. An answer is bound to the session that clicked Join (captureSession, sessionGeneration), so a late answer for an earlier account is neither shown nor acted on. The accept path is probed for readiness for anonymous visitors. Tested locally: client suite 120 files / 2374 tests passed, tsc and build clean; 22 mutation checks (the register-page one verified on its own test file) on token handling, scrub, sign-out paths, refusal handling, account switching (including a Join left disabled after a session change), token capture on other routes, return path, registration and probe, all caught; a real-Chromium run, 40 checks each (headless, faked API, dev server and production build) passed all checks: scrubbed address, token held and not in any request URL, sign-in return, explicit join as one POST with the token in the body, wrong account then another account, archived/full/429/503/network refusals each kept the token and a retry succeeded, offline, ordinary sign-out forgetting it, a 401 keeping it, registration going to the accept page first, damaged link, dismissal, phone width, and a token fragment on another route left alone. Contract with the real P3 API: halotasks-server/tests/contracts/invitationAccept.json is read by a server test (real Express app, in-memory models: valid, repeat, wrong account, garbage and expired token, archived, full, 503, 429) and by a client test (real apiClient, invitationService, problemFrom); a drifted contract fails either side (mutation-checked). Not run against a real MongoDB (real-Mongo suites are CI-gated), real e-mail clients keeping the fragment, installed-PWA link opening, Safari/Firefox or screen readers; sessionStorage is per tab, so signing up in another tab means opening the e-mail link again; CI is the owner's gate.

#### Read-only project pages with an account-scoped offline read cache (Team/Projects P4a)

**2026-12-03 · Feature · completed · Priority: high**

Client only. New routes /projects, /projects/:projectId and /projects/:projectId/members behind ProtectedRoute, in a ProjectLayout of their own (the dashboard status line says changes are saved and sync later, which is false for projects). Reads go to the server first; a saved copy is shown only when the server cannot answer or the browser is offline, labelled with when it was saved and as read only. A 404/403 on a project beats any copy: its saved copies are removed and never shown; a 404 'Route ... not found' means projects are off. Feature detection is GET /api/projects: 200 enabled, 404 disabled (saved copies removed), a network failure, 5xx or 429 is unknown and never 'disabled'; with a saved list the feature counts as enabled so it stays readable offline. The Projects entry in the dashboard header shows only when enabled. The cache uses keys project:<userId>:list and project:<userId>:<projectId>:detail|members (never the tasks key); each value repeats its account; read, write and removal only act for the signed-in account and re-check after the IndexedDB step. clearAuth removes every project copy and setAuth removes every copy of another account, so there is no second auth lifecycle; late answers are dropped by sessionGeneration (also for the same account signing out and in again). returnPathFrom allows exactly /projects, /projects/<24 hex> and /projects/<24 hex>/members. Consequence: a session that ended (sign-out, 401) cannot read projects offline afterwards. Not in P4a: invitations and acceptance, create/rename/archive, leave/remove/transfer, project tasks, activity, My Work, notifications, offline project writes, MCP, a project switcher. Tested locally: client suite 115 files / 2299 tests passed, tsc and build clean; 19 mutation checks on the cache, read hook, feature detection, auth-store hooks and return path, all caught except three redundant guards; a real-Chromium run (headless, faked API, dev server and production build) passed all 28 checks, covering enabled, disabled, offline reading, network/503/429, server beats saved copy, sign-out removing copies, B offline seeing nothing of A, a late answer for A never reaching B, return to a project members page after sign-in, and phone width; a control run with the guards removed failed the sign-out check. In the browser a page for A is unmounted when A signs out, so the late-response guard itself is exercised by the unit tests with the page kept mounted. Not run against a real server or deployment, Safari/Firefox, screen readers, or a real offline reload; CI is the owner's gate.

#### The offline personal task list belongs to one account (Team/Projects P4a-0)

**2026-12-02 · Bugfix · completed · Priority: high**

The offline personal task list (the tasks key) had no owner: after signing out of A and into B, B saw A's tasks while offline, and a late response, local change or AI creation begun for A could be stored for B. The list now records its owner (tasks_owner, written in the same transaction). Reads and writes go through readTaskList/writeTaskList in offline/taskList.ts, which only act for the signed-in account and, for reads, the stored owner; the cache, local mutations, reconcile, adoption, settle and the sync queue all use them. A list stored before owners existed is claimed on startup by the restored session (auth hydrates synchronously from localStorage) or emptied when nobody is signed in. Late work is dropped by identity: fetchFreshTasks compares sessionGeneration after the network answer and after the store, reportRejections after the settle, getCachedTasks re-checks the account after its reads, AI task creation checks the session before each draft and before storing, and useDashboardTasks pins the account and sessionGeneration it mounted with (persistTasks and commits are refused and never reach React state, the ref or the snapshot for another session). Intentional tradeoff: one slot with an owner label, not a per-account store, so when B writes, A's cached list is gone (A's sync queue is separate and survives). Isolation is guaranteed, not per-account offline retention. No server change; project data will use account-tagged project:<userId>:<projectId>:... keys, never this key. Tested locally on fake-indexeddb: client suite 112 files / 2237 tests passed, tsc and build clean, patch passes git apply --check on a clean origin/main; mutation checks on the account guards, all caught except two redundant guards (the first generation check in fetchFreshTasks, and the owner id passed to reconcileServerTasks) now covered by later checks. Not run: a real-browser account-switch pass, a real server, deployment; CI is the owner's gate.

#### Signing in returns you to the page you came from

**2026-12-01 · Bugfix · completed · Priority: medium**

A signed-out visit to a protected page now returns there after sign-in, keeping the query and fragment. Before, every such sign-in ended at /dashboard: the sign-in route's own redirect overrode the sign-in page's navigation, and only the pathname was saved. The saved destination is treated as untrusted: only /dashboard, its insights, reminders and settings pages, and /onboarding are allowed; anything else goes to /dashboard. When a session ends while a protected page is open (sign out, rejected or expired token), no destination is saved for the next account. Deferred on purpose and pinned by tests: registration and the register and forgot-password links do not carry the destination. Not covered: since it is not tied to an account, the browser Back button after sign-out, a reload after the stored session was removed, or reopening a tab whose token has expired can still send the next account to the same page address (it shows that account's own data). Client only. Tested locally: client suite 109 files / 2208 tests passed and build clean; the final route tests on the previous components give 11 failed, 20 passed (the two new link tests fail there only because the previous code saved the pathname alone); 15 mutation checks, all caught. A browser run (headless Chromium, faked API, dev server and production build) passed all 17 checks with the fix; the same checks on the previous code failed 9 of 9 return runs. Not tested against a real server or deployment.

### November 2026

#### Project invitations and membership lifecycle behind PROJECTS_ENABLED (Team/Projects P3)

**2026-11-30 · Feature · completed · Priority: high**

Team/Projects P3. Server only, off unless PROJECTS_ENABLED=true. New ProjectInvite collection and routes to invite, list, revoke, accept, leave, remove a member and transfer ownership; no UI and no preview route. Send (including resend), revoke, accept, leave, remove and transfer are MongoDB transactions under one per-project lock with the permission check repeated inside, so they need a replica set (any Atlas cluster is one); a standalone mongod gets 503 TRANSACTIONS_UNAVAILABLE and nothing is written. Overlapping requests take effect in one order or the other; a send ordered after a revoke or removal is a new invitation. The invitation e-mail is sent only after the transaction commits; a failed or unknown delivery keeps the invitation. One active owner per project is also enforced by a partial unique index. Tokens are 32 random bytes, stored only as a SHA-256 hash, sent in the URL fragment, single use, valid 7 days. Only the account with the invited e-mail can accept, which replaces that part of D11; registration does not verify e-mail, so this does not protect an address that has no account yet. Leaving or removal revokes pending invitations, repeating a removal (also of someone who left) revokes any sent since, and an older invitation cannot bring the person back. Limits: 25 members and 100 unexpired pending invitations, both held under the lock, and new rate limits. Known edges, including rename/archive already in flight across an ownership transfer, are listed in docs/context.md. Tested locally: server suite 3308 passed, 256 skipped, 0 failed tests (90 files: 73 ran, 17 api.routes and real-MongoDB files could not start because the MongoDB download is blocked); server typechecks and build clean; client 107 files / 2134 tests and build clean; 45 mutation checks, 43 caught and 2 survivors that are each backed by a second guard. Not run here: projectInvitations.realmongo.test.ts (23 tests) and projectTransactions.standalone.realmongo.test.ts (1 test), typechecked only. They are the CI gate for transactions, the lock, concurrency and the unique indexes.

#### Projects and membership foundation behind PROJECTS_ENABLED (Issue #70)

**2026-11-28 · Feature · completed · Priority: high**

Issue #70 (Team/Projects P2). Server only, off by default: only PROJECTS_ENABLED=true mounts /api/projects; otherwise the routes answer the standard 404 and the project models are never registered. New Project and ProjectMember collections (unique projectId + userId), create/list/read/update/archive/unarchive and a member list without e-mail addresses. One pure can() covers the D4 action set for Owner and Member; membership is read from the database on every request; non-members, left or removed members and nonexistent, malformed or undecodable ids get the same 404. Members are refused member.invite until an invitation setting exists. Archived projects are read only. Limit of 10 owned active projects, checked at creation only (simultaneous creates or unarchiving can exceed it), and 20 creation attempts per user per hour. No personal model, route or client file changed. Not built: invitations, project UI, tasks, activity, My Work, notifications, MCP project tools, offline writes. Tested locally: server suite 3031 passed, 232 skipped, 0 failed (86 files: 71 ran, 15 api.routes and real-MongoDB files could not start because the MongoDB download is blocked); 252 new tests; server typechecks and build clean; client 107 files / 2134 tests and build clean; 32 mutation checks all caught. Not run here: tests/projects.realmongo.test.ts (12 tests, typechecked only), which is the CI gate for the unique index, isolation and concurrent writes.

#### MCP Phase 1: opt-in read-only Model Context Protocol endpoint (Issue #66, PR #67)

**2026-11-27 · Backend · completed · Priority: high**

Issue #66 / PR #67. A read-only MCP endpoint (POST /mcp, Streamable HTTP, stateless) lets an AI client read the signed-in user's own tasks. OFF by default: only MCP_ENABLED=true mounts it, and the SDK is imported lazily, so with the flag off /mcp is the standard 404 and no MCP code is loaded. Layers: route (requireAuth, then a per-user 120/min and per-IP 300/min limiter, then the handler), a tool layer that imports no model, and a read service whose every function takes an McpScope built from the authenticated identity and puts the owner into the query itself (no read by id alone). Five tools: halo_get_project_context, halo_list_tasks, halo_get_task, halo_list_subtasks, halo_get_project_summary, all annotated read-only. Fields reach the client through an allow-list projection, so userId, completionId, appliedMutations, clientKey and reminderSent can never leak. Paging is capped (default 20, max 100) with a createdAt/_id tiebreak; search is a literal, case-insensitive match. The summary follows the calendar-day semantics of Issues #41/#42: overdue is judged by day in the account's time zone (UTC if unset or invalid), and a timed task due today is overdue only after its exact deadline. Fixed from the draft PR: instant-based overdue, leaked internal fields, no rate limit, unstable paging, owner echo in the context, eager ESM import. Interim limit, flagged: the client uses the login JWT (not separately revocable; a password change revokes it via tokenVersion). Runtime: the SDK packages are ESM-only and declare Node >= 20; the CommonJS build loads them with a native dynamic import(), so the require(esm) limit of Node 22.12 does not apply; no engines field is added. Tested locally: 51 more tests pass than on main (server suite 2779 passed vs 2728), tsc and the test tsc clean, build clean; the compiled CJS build was driven through a real MCP initialize and tools/list on Node 20.20.2 and 22.23.5 and checked with the flag off and on; 19 mutation checks each caught. The flag tests (tests/mcp.flag.test.ts) build one app per case from a fresh module registry with a wrapped SDK load counter. Not run here: the real-MongoDB files (including the new mcp.readService.realmongo.test.ts, typechecked only; CI gate) cannot start in the sandbox, and no real MCP client (ChatGPT/Claude) was connected.

#### Change password while signed in: PUT /api/user/password (Issue #46)

**2026-11-25 · Security · completed · Priority: high**

Issue #46. Settings > Change password only linked to /forgot-password, which redirects a signed-in user to the dashboard, so a signed-in user had no working way to change the password. New PUT /api/user/password (requireAuth + a limiter of 5 failures per user per 15 minutes, a success is refunded, plus 30 per IP): { currentPassword, newPassword }. A wrong current password is 403 INVALID_CURRENT_PASSWORD, never 401, because the client signs out on any 401; a new password equal to the current one (compared with bcrypt) is 400 PASSWORD_UNCHANGED; a too short one 400 PASSWORD_TOO_SHORT. One compare-and-set findOneAndUpdate filtered on the hash that was verified AND the tokenVersion observed with it (a legacy account with the field absent is matched with $in [0, null]) sets the new hash, bumps tokenVersion (all other sessions and the old token of this device are revoked), clears an outstanding reset code and empties the push subscriptions; a concurrent change or reset makes it match nothing (409 PASSWORD_CHANGED_ELSEWHERE, nothing written). The answer carries a token for the NEW session generation (taken from the written document) so this device stays signed in. A best-effort notice mail (definite-only policy, no secrets) goes to the account address after the commit; its failure never changes the answer. Client: a ChangePasswordForm in Settings (validated locally, online only, nothing queued or stored, fields cleared after every attempt) replaces the button; on success the session is swapped for the returned token, and the device registers for push again when notifications are allowed. runSessionSwap guards the window between the server revoking the old token and the client swapping: a stray 401 of the old session in that window neither signs the user out nor marks the session invalid for the launch provider, while the change request's own 401 still signs out. Not changed: the email reset flow, minimum length, bcrypt's 72-byte truncation (pre-existing, also in register and reset), 2FA, session lists, cross-tab token sync. Tested locally: server 30 route tests (suite 2728 pass, 212 skipped; the real-MongoDB files cannot run here), client 33 new tests, tsc clean on both, twelve server and twelve client mutation checks all caught. Not run here: tests/changePassword.realmongo.test.ts (6 tests; real MongoDB, CI is the gate), real-browser token swap across tabs, real push re-registration, real SMTP/Brevo delivery of the notice.

#### Timed reminders are delivered by one tab: shared cross-tab claims (Issue #69)

**2026-11-23 · Frontend · completed · Priority: high**

Issue #69. Two open tabs could each send (and relay to the server) the same timed reminder, because timed reminders were remembered only in per-tab sessionStorage. Delivery (the browser notification and the server push relay) now goes through a claim kept in localStorage: inside one Web Lock (halotask-timed-reminders, separate from the day-reminder lock) the shared claims are read, the types of a merged group that are already claimed are dropped, the rest are claimed and written, and only then is the reminder delivered as one notification for exactly the unclaimed types. The shared store is authoritative at claim time; a scheduler's own fired set never grants delivery. A claim lasts for the reminder's own window (due soon until the deadline, overdue until the deadline plus the 24 h bound, the start reminders until the end of the start window), never once-ever, and a reschedule is a new reminder. Behaviour change on purpose: a reload or a new tab inside the window no longer re-announces the reminder (resetSession has no production caller). A failed delivery keeps its claim: no retry, no takeover by another tab, and one task's failure no longer stops the other reminders of the poll. Records are self-validating ({at, until}); malformed, expired or implausible records count as unclaimed and are dropped on the next write; records must be coherent (claimed in the past, not after they end); the store keeps the newest 500 live claims (a bounded-storage tradeoff); unusable storage falls back to the per-tab behaviour. Without Web Locks the same steps run directly (best-effort, no hard guarantee, as for day reminders). Not changed: grouping, precedence, quiet hours, windows, wording, tags, the date-only machinery, the server API. Tested locally: 32 new tests (two tabs with and without locks, claim before delivery under the lock, stale construction-time snapshot, windows, expiry, failure, merged groups, incoherent and hostile storage, the cap, failing lock requests), client suite 2043 pass across 101 files, tsc -b clean; fourteen mutation checks, thirteen caught and one equivalent mutant. Two existing tests that encoded the per-tab re-send were updated and one test file now clears localStorage between tests. Not covered: real-browser multi-tab timing and real Web Locks behaviour (jsdom with a minimal lock model).

#### Client handling of task conflicts: base capture, conflict answer, Keep mine / Use theirs (Issue #62B)

**2026-11-23 · Frontend · completed · Priority: high**

Issue #62B (client half of task conflict handling; the server contract is Issue #62A). An edit now remembers what the user saw: each queued update of a task the server has carries a base, the stored server-derived value of every field the edit CHANGES (a field the edit form merely repeats gets none, so another device's change is not turned into a conflict the user never caused). Invariant D11: the base is the value at the start of the first unsent edit of that field and later edits change only the requested value (A, B, C, D gives base A, requested D); the queue merge keeps the earlier base per field, an entry queued before this has no base and stays last-write-wins, a create never has one, only a resolution replaces one. The batch update mutation sends base when it is non-empty; the single-task fallback sends none. A conflict answer from the server is neither a rejection nor a failure: the entry is removed, the discarded values, the conflicted fields and the base are kept for the notice, the server's current task is adopted through the same transaction that decides staleness (a newer local edit or a completion still waiting is never overwritten), later work is not blocked, and the device is not claimed synced while a conflict is unresolved. Edits made while the request was out are kept as a new update that keeps the ORIGINAL base after a conflict (and, after an applied send, the value the server stored as returned in its answer, never the submitted payload), so nothing is silently lost or overwritten. Resolution is session-only like other rejections: the sync indicator shows the sentence with Keep mine (queues the discarded values again as a fresh edit based on the server value the user has now seen) and Use theirs (the server values are already shown); Dismiss clears refusals but never a conflict; no merge editor. Tested locally: 58 new client tests (pure rules, merge rules, 22 on the real IndexedDB layer with the real processor and settle including a randomised D11 property and reload persistence, sync hook, notice UI), client suite 2069 pass across 104 files, tsc -b clean; eight mutation checks each caught (later base wins, unchanged fields given a base, residual base order, a conflict dropping late edits, adopting over a waiting completion, no base captured at commit, base not sent, residual base from the sent payload). Not covered: a real browser's IndexedDB and multi-tab timing, and vite build (needs the production API URL). The server's real-MongoDB gate (taskConflict.realmongo.test.ts) passed in CI. A notice lost by a reload leaves the server values in place, and a second conflict on the same field after Keep mine needs a second decision: known limits.

#### Field-level conflict detection for batched task updates, server contract (Issue #62A)

**2026-11-23 · Backend · completed · Priority: high**

Issue #62A (server half; the client, 62B, is not built and no client file changed). Until now two devices editing the same field of a task resolved silently by arrival order (the later write won), and a list field (tags, subtasks) was replaced whole. Characterised first with a scratch test: same field on two devices, later arrival wins; different fields both survive; delete then update is a rejected 404; update then delete deletes; completion and a title edit are independent. New opt-in contract on the batch endpoint only: an update mutation may carry base, the value the client expected for each field it sets or clears. The server applies the mutation when the stored value equals base or already equals the requested value, and otherwise answers a new status conflict {conflicts:[{field, base, requested, current}], task} that writes nothing and records no marker (one conflicting field stops the whole mutation; repeating it is judged again). Fields are compared by value, not by a task revision counter and not by the client-only syncedRevision, so different fields never conflict; tags and subtasks are one field each, compared as whole lists; absent optional fields are the value null; dates compare as instants; schema-default fields also match legacy documents that never stored them. The check is a read followed by a conditional write whose filter pins every checked field to the value just observed (positional paths for lists, because subdocument equality in MongoDB depends on key order); if another request changed a field in between, the update re-reads and evaluates again, bounded at 4 attempts, then a retryable 503 TASK_BUSY. A mutation without base, and the single PUT, are unchanged (last write wins); base on a create, completion or delete, or a malformed base, is a per-item 400 INVALID_BASE; the fingerprint covers base only when present, so existing mutations keep their #60 fingerprints. Documented invariant for 62B (D11): base is the server value at the start of the first unsent edit of a field and later local edits change only the requested value. Tested locally: 35 route tests on the strict doubles (extended with $and, $size and Date equality), 9 tests of the exact filter the real Mongoose model sends, mutation checks (dropping the pinned filter and dropping the requested-value rule are caught); server suite 2698 pass, tsc clean. NOT proven locally and the hard gate before 62B: tests/taskConflict.realmongo.test.ts (16 tests: MongoDB equality for strings, dates, absent fields, lists, subtasks including a different stored key order, legacy documents; ten-way concurrent conflicting updates apply exactly once; same-value requests never conflict; different fields never collide; one mutation id raced against itself; $slice with base) needs real MongoDB in CI. If subtask equality fails there, subtasks fall back to last-write-wins, with no invented merge.

#### Reconcile sync acknowledgements without clobbering pending local state (Issue #61)

**2026-11-21 · Bugfix · completed · Priority: high**

Issue #61. Three reconciliation bugs, each reproduced first. (1) The staleness check read the queue outside any lock and the adoption wrote the task list later, so an edit committed in between was overwritten by the older server copy and shown as synced while it only sat in the queue (create, update and completion answers). (2) Nothing ordered server snapshots: a list answered before an acknowledgement but applied after it put the older data back. (3) pendingSync was set by the adoption instead of derived from the queue, so a task could claim synced while a completion for it was still queued. Fix: adoptServerAnswer (offline/localMutations.ts) reads the task list and the queue in ONE transaction, decides staleness from that queue, applies a pure synchronous adoption (offline/taskReconcile.ts) and writes the list; every synchronization-induced list write (adoption, settleSyncQueue, reconcileServerTasks, settleRejectedLocalState) derives pendingSync from the queue visible in the same transaction with no exception (pendingSync is true iff a durable queue entry names the task; an acknowledged entry keeps its task pending until the end-of-run settle removes it and recomputes from the final queue, so a crash in between leaves cache and queue in agreement). New client-only Task.syncedRevision holds the server updatedAt of the last adopted representation: it advances only from server payloads, a strictly older snapshot is refused for acknowledgements and lists, equal or newer is accepted (updatedAt is an ordering signal, not a unique version). The processor no longer decides staleness itself; onTaskCreated/Updated/Deleted are notifications and onTasksStored hands the stored list to the hook. Unchanged by design: stale answers still adopt identity only (no field-level rebase), #58 state derivation, #59 queue contract, #60 transport and mutation ids, server ordering; no server change, no cross-tab refresh, no retry. Tested locally: 29 new real-IndexedDB tests (F1 race injected deterministically for create, update and completion; F2 revision order incl. equal and two tabs; F3 pending flags incl. the acknowledged-but-unsettled interval; settle; purity; every order of edit/ack/list), mutation checks (moving the staleness read outside the transaction fails exactly the three F1 tests; ten other mutants caught); client suite 100 files / 2011 tests, tsc clean, vite build ok. Existing suites changed only in test doubles (stubbed IndexedDB gained a staged transaction; one hook test seeds the stored list). Not proven: a real browser multi-tab timing, real network; no random model-based test.

#### Batched task synchronization API (Issue #60)

**2026-11-21 · Backend · completed · Priority: high**

Issue #60. The offline queue now drains through POST /api/tasks/sync (up to 50 mutations per request, 60 requests/min per user, 1 MB body limit) instead of one request per entry. Each mutation carries its own mutationId and returns applied, replayed, rejected, failed or skipped; the batch is not atomic and items run in array order. The create/update/delete rules moved into services/taskMutations.ts behind thin controllers, and applyTaskWrite arbitration (conditional write, completion record, Growth award) is unchanged. Bounded idempotency: creates use a clientKey with a partial unique (userId, clientKey) index; non-completion updates use a per-task appliedMutations marker (last 25) written in the same conditional update, with MUTATION_ID_REUSED for a changed payload; completions use completionId; a repeated delete is applied with alreadyDeleted. Only a transient failure blocks later mutations of the same task (they become skipped); a permanent rejection does not. Server-arrival-order last-write-wins is preserved and no cross-device operation ordering is established. Client: mutationId assigned when queued and regenerated on every merge in the same IndexedDB transaction; chunking by count and size, 413 splitting (a single mutation still refused is rejected for good), fallback to the single endpoints on 404/405 or a malformed answer, and the existing processor loop, stale checks and completion fallback unchanged. The single createTask fallback is not idempotent. Tested locally: server suite 2654 passed (real-MongoDB suites cannot run in the sandbox), client suite 99 files / 1982 tests, tsc clean on both, vite build ok, mutation checks on both sides. Not proven locally: taskSync.realmongo.test.ts (concurrent identical updates and creates, $slice, unique index) needs CI with real MongoDB; the marker mechanism stays provisional until it passes.

#### Explicit sync queue contract and delete-then-edit guard (Issue #59)

**2026-11-20 · Bugfix · completed · Priority: medium**

Issue #59. The queue already coalesced the common offline sequences (Issue #57), so this makes that policy an explicit, tested contract in applyActionToQueue and closes two gaps. (1) An update queued after a delete of the same task is now dropped: it was appended behind the delete, reached a task that no longer existed and came back as a permanent 404, shown to the user as a spurious "Not saved" (reachable through a second tab). (2) An edit merges across a completion entry of the same task only while its payload cannot modify completion state; a payload naming completed, completedAt, completionId or completionEvent is never merged backwards over a completion. No writer sends those fields today, so behaviour is unchanged; the rule protects the reason the merge is safe. Unchanged by design: completion entries are events (never merged, reordered or cancelled by another completion; complete, revoke, complete stays three events; create, complete, delete keeps the completion), the processor, settle logic, retry behaviour, #58 state derivation and the entry count shown to the user (entries, not taps). No batching (#60). Tested locally: contract matrix with every sequence of the audit, a seeded property test over 400 random sequences, real idb tests (two module instances, reload determinism), processor tests proving the coalesced queue sends the requests the final state needs, and a two-tab count test; 14 mutation checks on the policy all caught. Client suite 96 files / 1946 tests, tsc clean, vite build ok. Not proven: real-browser multi-tab timing.

#### Explicit sync state and user-facing synchronization feedback (Issue #58)

**2026-11-20 · Feature · completed · Priority: high**

Issue #58. What the person is told about synchronization is now derived from facts, not set by code paths: online, the length of the durable queue (re-read from storage), whether a drain is running, why the last drain stopped (blocked: unreachable or auth, reported by the queue processor), refusals the server explicitly rejected (kept for the session until dismissed), and confirmedAt. One pure function (offline/syncState.ts) yields six states: attention, syncing, offline, pending, synced, unverified. One compact always-visible line replaces the Filters-panel Status row and PendingSyncNotice: "N changes not synced yet", "Syncing N changes", "Offline. N changes stored on this device", "Couldn’t sync with the server. N changes kept on this device. [Retry]", "Sign in again to sync N changes", the "Not saved: the server rejected ..." text with Dismiss, and "Synced HH:MM". Nothing is said when the app was just opened and has not synchronized. Invariant: confirmedAt only advances when the queue is observed empty as part of a successful drain (no refusal, not blocked) or list fetch; opening the app, a local mutation, a queue read or a failed drain never set it, and a read that finds queued work clears it. Not persisted. Unreachable (server may not have received it), auth (nothing can be sent until sign-in) and a rejection (received and refused) stay distinct. The task badge now reads Not synced yet instead of the Syncing claim. A BroadcastChannel ping after a commit or drain makes other tabs re-read the queue count (the task list is not refreshed across tabs; a tab that only read an empty queue claims nothing). Removed: cached/errors-pending statuses, the persisted Last sync time. A drain that throws an unexpected error with work queued is reported as unreachable (always actionable). Retry is manual with the existing triggers; no automatic retry. Out of scope: #59-#63, persisted rejection records, cross-tab list sync. Tested locally: client suite 94 files / 1881 tests, tsc clean, vite build ok; unit tables for every state, processor blocked cases, each way of not confirming, and an end-to-end suite on the real idb layer with the real processor and hooks (online/offline mutation, reconnect, success, transient failure, 401, rejection, several queued, reload with pending queue, two tabs); 14 mutation checks all caught. Chromium: BroadcastChannel delivery between two pages checked once. Not proven: real network failure modes, Safari/Firefox, screen readers.

#### Local-first task mutations with optimistic UI (Issue #57)

**2026-11-18 · Feature · completed · Priority: high**

Issue #57. Every dashboard task mutation (create, edit, complete/re-open, delete, subtasks, clear completed, mark selected complete, delete selected) now validates locally, commits the task list AND the sync-queue entries in ONE IndexedDB transaction (read, derive and write all inside it), renders only after that commit resolves, then drains the queue in the background when online (coalesced; never two drains at once). The old server-first online branches are gone. Queue merge policy and completion-event semantics are unchanged (the policy moved to a pure applyActionToQueue); per-task ordering is preserved. Other cache writers (sync adoption, AI-created tasks) run on the stored list in the same transaction model, and a fresh server fetch no longer overwrites tasks with queued work. A fresh server list that omits a task with queued work no longer erases it. A server answer that is stale by the time it arrives is not adopted. A permanently refused entry is now reported (Not saved: the server rejected ...), its task stops showing as pending, and the server is read back once; nothing is persisted (#58). Out of scope: Insights toggle, AI task creation, Syncing badge, coalescing (#59). Tested locally on the real idb layer over fake-indexeddb (new dev dependency); client suite 87 files / 1789 tests, tsc clean, vite build ok; real-Chromium IndexedDB check run once (atomic rollback, two tabs, reload). Not proven: crash durability, Safari/Firefox, real server round trip.

#### One notification per task for simultaneous browser reminders (Issue #14)

**2026-11-18 · Feature · completed · Priority: medium**

Issue #14. The scheduler now collects each poll's timed reminders and merges those of the same task (never across tasks) into one notification, one relay and one tray entry. Lead by fixed precedence start-now > due-soon > work-session-soon > overdue, followed by one fixed clause per merged type, so the text depends only on the task and the set of types. Every merged reminder is marked fired, so none repeats on its own. Timed notifications use the tag halotask-task-<reminderIdentity> with renotify, so a later one replaces the earlier one in the tray; date-only calendar-day reminders (Issue #42) keep their own tags, receipts and retry budget. A timed overdue notification is limited to 24 h after the deadline (same bound as email), so reopening the app no longer announces tasks that went overdue days ago. No server change; email untouched. Cross-tab duplicate timed reminders are deferred to a follow-up issue. Verification: client suite 82 files / 1758 tests, server suite without the MongoDB suites 61 files / 2596 tests, client and server typechecks clean, 13 mutation checks all caught. Not run: real browser/OS notification rendering, tray replacement and multi-device push (needs a real-device check).

### December 2026

#### Project tasks, client assignments: assign, unassign, own status, everyone-done hint (Team/Projects P5e)

**2026-12-12 · Feature · completed · Priority: high**

Client only; no server change. Assign, unassign and set an assignee's own status on the open tasks of a project, plus a read-time 'everyone is done' hint (D5.6). No restore UI (Q7). Controls appear only when the open list, the project answer and the members list are all fresh server answers of this session, the project is not archived, the browser is online and no write is in flight or unconfirmed; closed tasks and saved copies show who is assigned but offer no controls. Writes are the contract's target-state routes (PUT and DELETE with no body, PATCH with exactly {status}), no mutation id, all idempotent: after an unknown outcome a whole-response re-read of the task shows whether the person is assigned / not assigned / has that status, and 'not applied' offers a manual retry of the exact same request. The P5d follow-up lock applies: while an attempt is unconfirmed every other write control is locked, so two different assignment writes cannot reorder. A 200 counts only as exactly {task} for this project, not deleted, showing the wanted state for that person. Pinned refusals from the contract: 400 ASSIGNEE_NOT_A_MEMBER, 409 ASSIGNEE_LIMIT_REACHED, 404 Assignee not found, plus the shared task not found, busy, rate limit, forbidden, archived and project gone; anything else is an unknown outcome. The picker lists fresh members minus those already assigned; an assignee changes their own status, an Owner anyone's. The hint is computed when the task is shown, never stored or sent, and closes nothing. Known limits: assignments are read-only on closed tasks in the UI (the server allows a status change there, D5.3); the same-person-twice race is a harmless no-op; Chromium only; the assignee list order is the server's. Verification: client suite 146 files / 3,213 tests passed on a clean export of origin/main 07a135b with the case-collision fix (p5d-fix-case-collision-taskform.patch) and this patch; tsc --noEmit and the production build passed; 33 mutation checks, 30 caught (3 after new tests) and 3 equivalent (UI-unreachable defensive guards inside the page's assigned() helper); real Chromium against a faked API on the production build: 13 of 13 checks (assign, unassign, own and owner status, hint, refusal, lost-but-applied with one PUT, lost-and-locked with same-request retry, offline, archived, only project and health requests). Mocked: the HTTP service in page tests (the contract test replays through the real apiClient). Not run in a browser: the dev server and the 45 s poll. Needs a real server: nothing new (CI covers the server contract and real MongoDB).

#### Project task writes: an unconfirmed write stays locked until retried or discarded (Team/Projects P5d fix)

**2026-12-11 · Fix · completed · Priority: high**

Client only, on top of P5d. Review finding: after a create (or edit, close, reopen, delete) whose outcome was unknown, changing the form sent a NEW mutation id, so the first request (which may have landed) and the second could both succeed. Now the page keeps the unconfirmed attempt (same payload, same mutation id), locks the form and every other write control, and offers only 'Try again' (the exact same request) or 'Discard this attempt' (asks first: it may still have been saved; reads the lists again; releases the id). The state is tagged with project and session. Also adds taskValidationMessages.drift.test.ts, which reads the server source as text and fails if a pinned task validation message or the due-date-removed message no longer matches it (a drift guard until the messages are in the contract file). Mutation id generation is unchanged (crypto.getRandomValues, with the Math.random fallback kept for uniqueness only). Verification: client suite 142 files / 3,148 tests passed on a clean export of origin/main 0fc6b43 with P5d and this fix; tsc --noEmit and the production build passed; 15 mutation checks, 13 caught first time, 2 more after new tests; real Chromium against a faked API on the production build (lost create: locked, one request, Try again resends the same body, no duplicate; Discard warns, sends nothing and frees the form). Mocked: the HTTP service in page tests. Needs a real server: nothing new.

#### Project tasks, client writes: create, edit, close, reopen, delete with mutation ids (Team/Projects P5d)

**2026-12-11 · Feature · completed · Priority: high**

Client only; no server change and no personal client file changed. Create, edit, close, reopen and delete (soft) of project tasks from /projects/:projectId/tasks. Online only, and only on a fresh server answer for BOTH the open list and the project (role and archived state come from the server this session); no controls on a saved copy, an archived project, offline, or while a write is in flight or unresolved; nothing is queued or saved. One shared useProjectWrite (single flight); operations in projectTaskOps.ts are all idempotent. Every write carries a mutation id held per intended change (useIntentId): a manual retry after an unknown outcome resends the SAME id, any changed payload gets a new one, released on done or any proven refusal. An unknown outcome is never retried automatically: a session-bound re-read settles it (task read for update/close/reopen/delete; the open list for create, which always reports 'not confirmed' because tasks carry no mutation id); an unreadable re-read keeps the controls closed with 'Check again'. Edit works from a snapshot taken when Edit is clicked and sends only changed fields with base = the values the edit began from (cleared values as null; clearing the day clears the time); a 409 TASK_FIELD_CONFLICT saves nothing, shows what it is now and what you wanted, and 'Start again from the latest' reloads the form from the task in the 409. Refusals shown as proven: 403, archived, task or project not found, 500-open-task limit, busy 503, rate limit 429, field conflict, and a 400 with a pinned validation message (generic text, server text not echoed). Only exact contract-pinned shapes count; anything else is an unknown outcome. Due day and time entered with date/time inputs, sent as YYYY-MM-DD and HH:mm, never through a Date and never converted (help text says times are not converted to each member's time zone). Delete asks first and says only a project owner can bring it back; there is no restore UI and no assignments UI (P5e). Not covered by the contract file: the 400 validation messages and the due-date-removed message are pinned from reading the server source (suggest adding them to the contract later). Verification: client suite 141 files / 3,138 tests passed on a clean export of origin/main 0fc6b43 with the patch; tsc --noEmit and the production build passed; 41 mutation checks, 38 caught (2 after new tests) and 3 equivalent (defence in depth: the form's own locked check duplicates the page's, the offline gate duplicates the write hook's, the conflict's session scope duplicates the edit state's); real Chromium against a faked API on the production build (timezone Pacific/Kiritimati: create, edit with base, conflict and start again, unknown outcome with exactly one PATCH and a read that settles it, close, reopen, delete with confirm, offline, archived, only project and health requests). Mocked: the HTTP service in page tests (the contract test replays through the real apiClient). Not run in a browser: the dev server and the 45 s poll. Needs a real server: nothing new (CI covers the server contract and real MongoDB).

#### Project tasks, client read side: closed list tied to its project, session and view; strict timestamps (Team/Projects P5c fix)

**2026-12-10 · Fix · completed · Priority: high**

Client only. Review blocker on P5c: the closed-list pagination callback checked only the session, so a page-2 answer for project A that was still out could append to project B once B's page 1 had loaded (both on page 1). useClosedTasks now tags its state with the session, the project and the open view (every start of a read is a new view), and hides anything whose tag is not current IN RENDER, before any effect runs, so a project or session change never renders the previous tasks even for one render. The first page and every later page are guarded by the captured session, project and view on success and on failure; closing the closed list, going offline or starting over ends a view, and a request is not sent for a project that is no longer on screen. Also tightened: every task and assignee timestamp must be exactly YYYY-MM-DDTHH:mm:ss.sssZ and a real moment (Date.parse alone accepted other spellings, a bare day, offsets and numbers). New regression tests: useClosedTasks.test.tsx (project switch with data loaded, per-render checks, delayed page 2 across projects on success and failure, view closed and reopened, session replaced with data displayed, old session's page 2 success and failure; five of its tests fail on the previous hook) and timestamp cases in projectTaskReads.test.ts (eleven fail on the previous parser). Verification: client suite 136 files / 3,008 tests on a clean export of origin/main a86b6bc with both P5c patches; tsc --noEmit and production build passed; 43 mutation checks over the read side, 37 caught and 6 equivalent (the poll's own online and session guards, the page-2 store-session check and the view-end on cleanup, each duplicated by another guard; the page-2 project argument and the millisecond part of the timestamp pattern, each duplicated by an equal check); real Chromium on the production build for the poll lifecycle: first poll at 45 s answered unchanged, the next poll showed a server change at 90 s, no polls for 50 s while hidden, one poll at once on becoming visible, none within 50 s of leaving the page, no write sent. Not run: the dev server, a real server round trip.

#### Project tasks, client read side: Tasks tab, open and closed lists, cache, poll (Team/Projects P5c)

**2026-12-10 · Feature · completed · Priority: high**

Client only; no server change and no personal client file changed. Read only: no project task is written from the client yet (P5d/P5e). New route /projects/:projectId/tasks (ProjectTasksPage), linked from the project page. The open list is read through useProjectRead (server first, a saved copy only when the server cannot answer) and saved under ONE key, project:<userId>:<projectId>:tasks, as {tasks, version}; removeProjectCopies (which compared exact keys) now removes it too, and sign-out, a replaced session and 'projects are off' clear it; the closed and deleted lists are never saved. A light poll runs every 45 s only while the page is visible, online and showing a server answer, one request at a time: GET ?status=open&known=<version> answers {unchanged, version} or the whole list; the version is compared for equality and never parsed; a failed or unbelievable poll changes nothing on screen, and a poll that proves 'Project not found' or 'projects are off' restarts the full read. The closed list is read on request, online only, paged (200), held in memory. Strict parsers (projectTaskReads.ts) believe only the exact pinned shapes (17 task keys, assignee keys, a day that exists on the calendar, a time only with a day, no deleted task, no other project's task, no duplicates, at most 500 open and 20 assignees); anything else counts as the server not answering. Due day and time are shown as entered ('Due 2026-12-24 17:30', never through a Date, never converted) with the note that times are not converted to each member's time zone. Names come from the members list; an unknown user is 'Former member'; while the members are unknown only a count is shown. projectTasks.contract.test.ts replays halotasks-server/tests/contracts/projectTasks.json through the real apiClient and proves the client constants equal it. Verification: client suite 135 files / 2,986 tests passed on a clean export of origin/main a86b6bc with the patch; tsc --noEmit and the production build passed; 31 mutation checks, 29 caught and 2 equivalent (the poll's own online and session guards are redundant with the read restarting on a connection or session change); real Chromium against a faked API on the production build (timezone Pacific/Kiritimati: due day and time unshifted, names and Former member, closed list, offline saved copy with 'Closed tasks need a connection', no write sent). Mocked: the HTTP service in page tests (the contract test replays through the real apiClient). Not run in a browser: the 45 s poll (fake timers only) and the dev server. Needs a real server: nothing new (CI covers the server contract).

### December 2026

#### Project, membership and invitation activity events (Team/Projects P6b, server)

**2026-12-12 · Feature · completed · Priority: high**

Server only, behind PROJECTS_ENABLED; no route, no sweeper, no client change. The Project document becomes an outbox host. Project create/update/archive/unarchive carry their event in the same single-document write; invitation sent/revoked and membership joined/left/removed/owner-transferred append their event INSIDE the membership transaction, so an abort takes it back and a commit keeps it (G1). Accepting an invitation is ONE member.joined (no invite.accepted type). withProjectLock drains inline after the commit; a full outbox drains once and the transaction is re-run once, then 503 ACTIVITY_BACKLOG with nothing written (G5). Idempotent no-ops emit nothing; removing an already-inactive member whose re-invitation is pending records invite.revoked. invite.sent never carries the address; project.updated lists field names only. updateProject and setProjectStatus now take the actor id. Known limits: nothing reads the feed yet (P6d); the sweeper is P6c; ACTIVITY_BACKLOG is not yet pinned by the client (P6e). Verification: on a clean export of origin/main ed374c7 the server suite passed except the files that need a downloaded MongoDB binary (CI-gated, including the new tests/projectActivity.project.realmongo.test.ts); tsc for src and tests passed; 17 mutation checks, 17 caught. Mocked: the models (strict in-memory doubles). Not run here: anything against a real MongoDB replica set.

#### Project activity outbox for task and assignment changes (Team/Projects P6a, server)

**2026-12-12 · Feature · completed · Priority: high**

Server only, behind PROJECTS_ENABLED; no route, no sweeper, no client change. Every visible change to a project task or an assignment now appends ONE activity event to the outbox of the document it changes, in the SAME single-document write (D10 = C, G1): task events on ProjectTask, assignment events on the TaskAssignment row (assignment writes still never touch the task). A creation is part of the created document. A new ProjectActivity collection (unique eventId, create-only) receives the entries from an idempotent projector: it inserts first, treats a duplicate eventId as already done (G2), removes the event from the outbox only after its entry exists, stops at the first failure and keeps the rest (G3). After the commit the write module runs the drain inline; it never throws and never changes the answer. The drain's removal moves neither rev nor updatedAt. Capacity 50 is part of the write's own filter (outbox.49 must not exist): a full outbox drains once and retries, then the write is refused with 503 ACTIVITY_BACKLOG and nothing is written (G5). Replays, recorded no-ops, edits that change no field and refused changes emit nothing. Events carry a title snapshot, field NAMES (never values) and an assignment status; actor and target name snapshots are taken at projection. A write that changes something must state its event or pass null; a structure test pins who may touch an outbox. Known limits: nothing reads the feed yet (P6d); an event whose projection failed waits for the next change to that document until the sweeper (P6c); project, membership and invite events are P6b; ACTIVITY_BACKLOG is not yet pinned by the client (P6e). Verification: on a clean export of origin/main 4f8bda1 the server suite passed except the 19 files that need a downloaded MongoDB binary (18 existing real-MongoDB files, the real-MongoDB part of api.routes, and the new tests/projectActivity.realmongo.test.ts, all CI-gated; this sandbox cannot download it); tsc for src and tests passed; 24 mutation checks, 24 caught. Mocked: the models (strict in-memory doubles). Not run here: anything against a real MongoDB (unique index under concurrency, the room condition on a real array, Mongoose casting of outbox.49, real concurrent drains).

### December 2026

#### Review and CI fixes for project activity events (Team/Projects P6b, server)

**2026-12-12 · Fix · completed · Priority: high**

Two review findings and the CI failures of P6b. (1) Every invitation revocation is now an invite.revoked event: removing an already-inactive member whose re-invitation is pending (the first review), and leaving or removing an ACTIVE member who also has a pending invitation, where endMembership revokes it (the second review). revokePendingInvites and endMembership now report how many invitations they actually revoked, and one invite.revoked (actor = the one acting, target = the member, no email address) is appended per revocation in the same transaction, after the member.left/member.removed event; nothing pending, nothing recorded. (2) Six real-MongoDB tests failed in CI because of wrong expectations in the tests, not in the code: the P6a task/assignment tests read the whole project feed, which now also holds project.created, so they now read task and assignment events only; one P6a test expected the task creation not to be projected when the projection was only broken after it (it is projected inline), so it now expects task.created and a drain count of 1; and the P6b accept test expected invite.sent to still be pending although it had been projected inline before the projection was broken. No source change in this part. Verification: on a clean export of origin/main ed374c7 with the four P6b patches applied in order, tsc for src and tests and the build pass; the server suite passes except the files that need a downloaded MongoDB binary (CI-gated; this sandbox cannot download it, so the corrected real-MongoDB expectations were checked against the CI failure output by reading, not by running); 7 further mutation checks, all caught.

### December 2026

#### Review fixes for the project activity sweeper (Team/Projects P6c, server)

**2026-12-12 · Fix · completed · Priority: high**

Three review findings on the P6c sweeper. (1) The sweep answered complete: true even when more over-cap projects waited than one run trims (25). It now reads one more than it trims and answers complete: false when a further project exists, so the scheduler and the startup log know work is left; exactly 25 is still complete. (2) The two scheduler secrets (EMAIL_REMINDER_CRON_SECRET and ACTIVITY_SWEEP_CRON_SECRET) were documented as separate so one leak cannot open the other trigger, but equal values were accepted. assertDistinctCronSecrets now makes startup refuse them (trimmed comparison, no value echoed). (3) The 25 s sweep budget is documented as SOFT: it is checked between operations, so a database call or a host drain already running is not interrupted. A test-double fix (a 100k-row splice overflowed the stack) came with the new regression test. Verification: on a clean export of origin/main 775ddc9 with the P6c patch and this fix applied, tsc for src and tests and the build pass; the server suite passes except the files that need a downloaded MongoDB binary (CI-gated; this sandbox cannot download it); 7 further mutation checks, all caught.

#### Project activity sweeper and retention (Team/Projects P6c, server)

**2026-12-12 · Feature · completed · Priority: high**

Server only, behind PROJECTS_ENABLED; nothing reads the feed yet. A sweeper drains every Project, ProjectTask and TaskAssignment document that still holds activity events (the partial outbox index), so an event whose projection failed is never stranded when no later change to its document comes (D10 G3). It runs from POST /api/internal/activity/sweep (an external scheduler with Authorization: Bearer ACTIVITY_SWEEP_CRON_SECRET, a separate secret of at least 32 characters; route absent with the flag off, 404 with the secret unset, 401 wrong credential, 409 overlapping, counts only) and once at startup (never blocks or throws). Each host is tried at most once per run, so a host that cannot be drained cannot stall it; a time budget (25 s) and a host cap bound it and the answer says whether it was complete. Drains are idempotent, so concurrent or repeated sweeps are harmless, and a sweep never moves rev, updatedAt or membershipRevision. Retention (D13): a TTL index on ProjectActivity.at keeps entries 180 days; the sweeper also deletes the entries beyond the newest 5,000 per project (index-only group, cut by (at, eventId), at most 25 projects per run) through activityStore.trim, the only delete path in code. Known limits: until a scheduler is configured only startup and later changes sweep; the TTL monitor runs about once a minute; changing the retention later needs collMod. Verification: on a clean export of origin/main 775ddc9 the server suite passed except the files that need a downloaded MongoDB binary (CI-gated, including the new tests/projectActivity.sweep.realmongo.test.ts; this sandbox cannot download it); tsc for src and tests and the build passed; 23 mutation checks, 23 caught. Mocked: the models (strict in-memory doubles). Not run here: the TTL monitor, the index-only group and the native deleteMany on a real MongoDB, and concurrent sweeps against a real unique index.

### December 2026

#### Fix the feed query-plan check in the P6d real-MongoDB test (Team/Projects P6d, server)

**2026-12-12 · Fix · completed · Priority: high**

Test-only fix; no source change. The CI-only test tests/projectActivity.feed.realmongo.test.ts that checks the activity feed query is served by the feed index failed on the first CI run because it searched the whole explain output for a SORT stage, and explain also lists the plans MongoDB rejected, which do contain a blocking sort. The plan MongoDB actually chose was LIMIT, FETCH, SORT_MERGE over two scans of the feed index {projectId, at, eventId}: the merge keeps index order and is not an in-memory sort. The test now walks only the winning plan and asserts that every index scan uses the feed index (and at least one does), that there is no SORT stage, and that there is no collection scan. Verification: on a clean export of origin/main 6ac416d with the P6d patch and this fix applied, tsc for the tests passes and the feed route and structure tests pass; the check was also run by hand against the winning plan taken from the CI output. The real-MongoDB file itself cannot run in this sandbox (the MongoDB binary download is blocked).

#### Project activity feed endpoint (Team/Projects P6d, server)

**2026-12-12 · Feature · completed · Priority: high**

Server only, behind PROJECTS_ENABLED; no client change. GET /api/projects/:projectId/activity returns the project's activity feed, newest first. Access is activity.read: every active member and the Owner, archived projects included; non-members, former members and unknown or malformed ids get the same 404, anonymous 401. It is a pure read: one ProjectActivity find, no drain, no write, no updatedAt change; an entry appears once its change was recorded (normally in the request that made it, at worst at the next sweep). Keyset paging on (at, eventId) descending: ?limit 1-50 (default 30) and ?before=<opaque cursor> give the entries strictly older than the cursor, so entries recorded while a client pages never shift or repeat a page; the query reads limit+1 rows to answer nextCursor exactly (null when the page ends at the oldest). The cursor is base64url of the time and event id and only the exact text the server writes is accepted; other query keys, bad limits and bad cursors are 400. Each entry is { id, type, at, actor:{id,name}, target?, taskId?, data } with the name snapshots taken at projection time and data always an object, never a description, address or token. The contract is pinned in tests/contracts/projectActivity.json (read by the route tests; the P6e client will pin it too). Known limits: nothing in the client reads it until P6e; no filtering by type, task or person. Verification: on a clean export of origin/main 6ac416d the server suite passed except the files that need a downloaded MongoDB binary (CI-gated, including the new tests/projectActivity.feed.realmongo.test.ts; this sandbox cannot download it); tsc for src and tests and the build passed; 18 mutation checks, 18 caught. Mocked: the models (strict in-memory doubles). Not run here: the keyset condition, the index plan (no in-memory sort) and the no-write guarantee on a real MongoDB.

### December 2026

#### My Work, server (Team/Projects P7a)

**2026-12-15 · Feature · completed · Priority: high**

Server only, behind PROJECTS_ENABLED. New GET /api/me/work lists the signed-in user's open assignments across their projects: a projection computed at read time, never stored and never copied into the personal task list, the tasks cache or any reminder path. A pure read (no write, no outbox, no activity entry). Included: the viewer's assignment not removed and not done, the viewer an active member now, the project not archived, the task open and not deleted. Each item is { taskId, projectId, projectName, title, priority, dueDate, dueTime, myStatus } and nothing about other people, descriptions, tags or versions; dueDate and dueTime are returned exactly as stored (a calendar day and a floating wall-clock time) and never converted. Order: dated before undated, the due day, timed before date-only on one day, createdAt, task id. Bounds: the first 1,000 assignment rows by (projectId, _id) are read (one extra row is requested so truncated is exact) and at most 200 items returned; truncated:true means a bound dropped something and no total is given. Any query parameter is 400. Mounted as a separate lazy /api/me router inside the same flag block, so with the flag off the route is the standard 404 and no project model loads. New additive index TaskAssignment {userId, removedAt, projectId, _id, status} (userWork). New canonical contract tests/contracts/meWork.json for the P7b client. Tests: route tests against the real app with strict doubles (inclusion matrix, order, bounds, query/auth/method, pure read, TZ independence), structure guards, flag-off test, and a real-MongoDB file (index built, join over real documents, winning plan uses userWork with no SORT or COLLSCAN, truncation) that is a CI gate and could not be run locally. Known limits: no filtering; when truncated the list is the first assignments by project and id, not the most urgent overall; the client (buckets, page, nav) is P7b.

#### Activity feed: older-page 404 now ends the read (Team/Projects P6e fix)

**2026-12-13 · Fix · completed · Priority: high**

Review fix for P6e. Paging older activity (Show older activity) caught every failure and only offered another try, so when membership had been revoked or the project had gone, the 404 the server deliberately returns left the previously loaded entries on screen. The older-page request now classifies its failure like the first read and the poll: the exact project-not-found 404 or the exact route-missing 404 (matched against the cursor url the server echoes) restarts the read, so the page shows 'doesn't exist or you're not a member' or 'projects aren't available' and the old list is dropped; any other failure (no answer, a 500, an unrelated 404, a page that is not believed) keeps what is shown and offers another try. A late answer for a previous project or session restarts nothing. Tests: hook cases for both 404 kinds, for 500/unrelated 404/no answer, and for the late answer; one screen test. Both mutants (fix removed, current-view check removed) are caught.

#### Project activity in the client (Team/Projects P6e)

**2026-12-13 · Feature · completed · Priority: high**

Client behind the projects flag (plus a test-only server addition). A new Activity tab (/projects/:projectId/activity) lists the project's activity newest first, paging older entries on request with the server's opaque cursor, and the project Overview shows the newest 5 with a link to all of it (only while the project answer is fresh from the server; archived projects included). The feed is read online only and never saved. Pages are believed only in their exact pinned shape (exact keys per page, entry, person and per-type data, ISO instants, 24-hex ids, at most the asked limit, newest first by (at, id), no repeats, a cursor only after a non-empty page, taskId exactly on task and assignment entries); anything else is treated as no answer and nothing of it is shown. Every piece of state is tagged by session, project and view, so another project or session never shows old entries and a late answer changes nothing; one older-page request at a time. A 45 s poll while the page is visible asks for the newest page again and merges it on top, starting again from the new first page when more than a page arrived; a failed or unbelieved poll changes nothing. Each entry is one sentence built from the entry only (no e-mail, no values; an empty name is 'A former member'). The 503 ACTIVITY_BACKLOG answer (exactly code and message, the change was not recorded so nothing changed) is now a pinned refusal in every write flow: task, assignment, settings, leave, remove, transfer, invite, revoke, project creation and invitation accept; any other 503 stays an unknown outcome. The server contract file tests/contracts/projectActivity.json now holds the backlog body and the server route tests assert the real app produces exactly it. The client pins the contract file (constants, fixtures, urls, requests) and the server source (backlog text, kinds) in drift tests. Known limits: the feed is eventually consistent (your own change may show a moment late); no filtering; the poll refreshes only the top page; no real-browser run. Verification: see the report of the patch (clean export of origin/main 71ed1e2, client and server suites, tsc, build, mutation checks).

### December 2026

#### My Work, server: bound the scan, repair the evidence (Team/Projects P7a fix)

**2026-12-15 · Feature · completed · Priority: high**

Review of PR #91. (1) The assignment cap bounded returned rows but not examined rows: the status filter sat after the unconstrained _id sort key in the userWork index, so a user with a long history of done assignments could make the scan read them all before the 1,001-row limit was met. The index is now {userId, status, removedAt, projectId, _id} and the read is one bounded query per open status (todo, doing), each an equality on userId, status and removedAt with $in on projectId, sorted by (projectId, _id) and limited, merged in memory and cut at the limit: exactly the first rows by (projectId, _id), with nothing but open rows examined. tests/myWork.realmongo.test.ts now asserts from executionStats that keys examined stay within the limit plus one seek per project and documents examined equal those returned, with 3,000 done rows and 4,000 other users' rows present, as well as the winning plan (IXSCAN of userWork only, no SORT, no COLLSCAN) and the merged result against an expected order (CI gate, not runnable locally). (2) Mutation evidence: the mut7a.py and mut7a.out files that had been added to the repository are removed; the mutation script now lives outside the repository, treats a pattern that is not found as an error instead of a catch, and restores every file in a finally block, on SIGTERM/SIGINT and on exit. Regenerated: 33 mutants applied, 33 caught, 0 survivors. The run exposed real gaps now closed by tests: the read merge order and cut, the row/task project cross-check, the task field projection, and the index key ORDER (toContainEqual ignores key order, so the structure test now compares ordered entries). One mutant (dropping the redundant active-project membership check in the service) is equivalent by construction because the reader already restricts rows with projectId $in, and is documented as not run. (3) CI failure in ProjectTasksPage.test.tsx 'the closed list is read on request, shown, and never saved': the assertion read the offline store before the open list's asynchronous cache save had landed; it now waits for it, as the test of the open list already did. Not related to P7a; the client is otherwise untouched. (4) Documented limit: listProjects reads every active membership of the viewer and there is no cap on projects per user, so the assignment cap does not bound everything the endpoint does.

### December 2026

#### My Work, client (Team/Projects P7b)

**2026-12-15 · Feature · completed · Priority: high**

Client only. New page /projects/work (a child of the protected /projects frame) and a My Work link in the projects navigation show the tasks assigned to you across your projects, read from GET /api/me/work (P7a). Read only: each task links to its project's tasks page; nothing here changes anything, and the personal dashboard and task list are untouched. Online only and never saved (the page says so offline): the answer is held in memory, tagged by session and view and hidden in render unless current, so a late answer after a sign-out or account change changes nothing. The answer is believed only in its exact pinned shape (tests/contracts/meWork.json): exactly {work, truncated}, at most 200 items, each with exactly the eight keys, myStatus todo or doing, a known priority, a dueDate that is null or exactly YYYY-MM-DDT00:00:00.000Z of a real day, a dueTime that is null or HH:mm and never without a day, no task twice and the promised order; anything else is an error and none of it is shown. Buckets are decided by the day only: the stored calendar day (dueDayKey) against today in the viewer's zone (dateKeyInZone of now): before today Overdue, today Today, later Upcoming, none No date, server order kept inside each. No instant is ever built from a day and a time (R1): a task due today whose time has passed stays in Today until the day ends, a time is shown as entered (Dec 24, 17:30) and never converted, and the page says so. The page re-checks the day every 30 s and when it becomes visible, so tasks move to Overdue when the viewer's day turns. A 45 s poll while visible and online replaces the list; a failed or unbelieved poll changes nothing; the exact route-missing 404 means projects are off. A partial-list notice appears only when the server says truncated, and no total is ever shown. Tests: parser (every rejection), buckets across zones including days where the UTC day and the local day differ, hook (identity, late answers, poll, offline, nothing written to the offline store or web storage), page, contract replay against meWork.json, a drift test against the server source and source guards (no write, no personal store, no saving, no due-state helpers, no instant from a day or time, nothing outside src/projects reaches My Work). Known limits: no filtering or search; point-in-time (45 s poll); overdue-by-time is deliberately not computed.

### December 2026

#### Push sign-out: all outstanding registrations, and cross-tab policy (P8a fix 4)

**2026-12-17 · Security · completed · Priority: high**

Fourth review of the P8a sign-out release. (1) Only the latest in-flight subscribe request was tracked, so overlapping subscribePush calls (remount, second hook instance) let sign-out wait for one while an earlier one was still on the wire and could land after the unsubscribe. Outstanding requests are now a Set (each removes itself when it settles, success or failure) and the release waits for all of them, inside the same 4 s bound with the session re-checked after each wait. (2) Cross-tab: the browser push subscription is shared by every tab of the profile while the auth session, generation counter and module state are per tab (no cross-tab auth sync), so tab 1 signing out A called subscription.unsubscribe() and destroyed the subscription tab 2 (signed in as B) was using; no per-tab check can fix a profile-wide lifecycle. Policy: sign-out NEVER removes the browser-level subscription; it releases the endpoint on the server only, which is ownership-checked and therefore safe when late, repeated, or after another account took the endpoint over. This removes pendingUnsubscribe, releaseSettled and the wait inside subscribePush. NOTE: this narrows the earlier design text 'sign-out calls unsubscribePush()' (which also unsubscribed at the browser); it needs the owner's confirmation. Accepted costs: an offline sign-out leaves the old owner owning a live endpoint until the next account subscribes; a second tab of the same account loses relay until it subscribes again (next mount). Tests (fake browser shared by two module graphs = two tabs): tab 1 signs out A while tab 2 is B (only A's token used, shared subscription never unsubscribed, B's session intact); both tabs signing the same account out (idempotent, subscription intact); B subscribing right after A signs out is never held back and keeps the shared subscription; two deferred subscribe requests with the second answered first (the release waits for both: order sub1-sent, sub2-sent, sub2-answered, sub1-answered, unsubscribe-sent); a failed request leaves the set; a settled request is not waited for; existing release tests now assert the browser unsubscribe is NOT called. Mutants run outside the repo. Known limits: a subscribe request outlasting the 4 s bound is still applied by the server after the release gave up (needs a client sequence + server tombstone; NOT built); a real multi-tab browser was not used (two module graphs over one fake browser).

#### Push registration in flight during sign-out (P8a fix 3)

**2026-12-17 · Security · completed · Priority: high**

Third review of the P8a sign-out release: a subscribePush of the account that signs out could still be in flight, so its /api/push/subscribe request could reach the server AFTER the sign-out's unsubscribe and leave the signed-out account as owner of the endpoint. subscribePush now records the auth sessionGeneration when it starts and stops (returns false) after each await boundary (service worker ready, the wait for a pending sign-out unsubscribe, the browser subscribe) once it changed, so it never sends a registration for a signed-out or replaced account. A subscribe request that was already SENT is tracked (pendingSubscribePost) and the sign-out release waits for it, inside its existing 4 s bound and with the session re-checked afterwards, before it looks at the subscription or sends anything, so the server receives subscribe, then unsubscribe, and the release sees the subscription that registration produced. Tests (fake browser): sign-out while waiting for the service worker; while the browser creates the subscription (no registration is sent); B signing in while A's registration is pending; sign-out of the waiting account while an earlier unsubscribe is pending (stops at once, and does not subscribe once it settles); a request on the wire is applied before the unsubscribe (order subscribe-sent, subscribe-answered, unsubscribe-sent, and the release holds back until then); after the bound nothing is sent even when the request settles later; an unaffected registration still completes. 9 new mutants applied, 9 caught; the 17 from fix 2 re-run, 17 caught. Known limits: a subscribe request that outlasts the 4 s bound is still applied by the server after the release gave up, leaving the signed-out account as owner of that endpoint until the next account subscribes from this browser (project delivery in P8b would be the first thing to use that owner). Closing it needs a client-supplied sequence on subscribe/unsubscribe and a tombstone on the server, which changes the personal push request shape and is NOT built; it needs a decision. A sign-out in the one microtask between the final session check and the request being created is not separately testable with mocks (the real apiClient also rejects a request whose session changed). No real browser was used.

#### Push sign-out release survives neither later sessions nor a pending unsubscribe (P8a fix 2)

**2026-12-17 · Security · completed · Priority: high**

Second review of the P8a sign-out release found two gaps in the late-start guard. (1) It only checked that the store held no token, so 'A signs out, B signs in and out, then A's delayed serviceWorker.ready resolves' passed the check and A's cleanup could unsubscribe B's browser subscription. The release now records the auth sessionGeneration when it starts and acts only while it is unchanged (every sign-in and sign-out changes it), in addition to the bound and the no-active-session check; signOut therefore reads the token, ends the session, and only then starts the release. (2) Once subscription.unsubscribe() has started it cannot be cancelled, and a browser hands the same subscription to whoever asks, so B subscribing while A's unsubscribe was pending could be handed the subscription about to be removed. The started unsubscribe is now tracked (pendingUnsubscribe) and subscribePush waits for it, bounded by the same 4 s, and fails closed: it returns false without subscribing or telling the server, and the next dashboard visit retries. Tests use a fake browser that behaves like a real one (one shared subscription, an unsubscribe that stays pending until released): A out then B in and out then A's late ready; the same with a late getSubscription; A's unsubscribe pending while B signs in and subscribes (B waits, then gets a NEW subscription that survives, in the right order); the bound expiring while the unsubscribe is still pending (B is not handed the old subscription, and subscribes once it settles); no waiting when nothing is pending; a call while a session is active does nothing. 17 mutants applied, 17 caught. Known limits: a subscribePush of the SAME account that was already in flight when it signed out can still race its own cleanup; the guard blocks the release when the same person signs straight back in (the next subscribe re-creates it); no real browser was used.

#### Activity real-MongoDB tests no longer use fixed dates that the TTL index deletes

**2026-12-17 · Fix · completed · Priority: medium**

tests/projectActivity.sweep.realmongo.test.ts failed at random in CI (a different test each run: 'keeps exactly the newest ... entries' got trimmed 0 instead of 3; 'counts a project at the cap as fine' got [] instead of the project). Cause: the tests inserted ProjectActivity rows dated 2026-01-01 / 2026-07-01, and ProjectActivity has a TTL index (ACTIVITY_RETENTION_DAYS = 180). Once the calendar passed those dates plus 180 days the rows counted as expired, and MongoDB's TTL monitor (one pass per minute) deleted them in the middle of a test, so a project was no longer over the cap. The tests are now relative to the current time (one day ago). The same hazard was latent in projectActivity.feed.realmongo.test.ts (T0 = 2026-06-01, already past 180 days): its T0 is now relative too (only differences from T0 matter there). No production code changed. Known limits: the real-MongoDB suites cannot run in the authoring sandbox, so this is verified by typecheck and by reading, and by CI; other fixtures with fixed dates were checked and only the TTL-indexed ProjectActivity ones are affected (due dates and task times are not TTL-indexed).

#### Push sign-out release no longer outlives its moment (P8a fix)

**2026-12-17 · Security · completed · Priority: high**

Review finding on P8a: the 4 s bound on releasePushOnSignOut stopped the WAIT, not the work. If serviceWorker.ready (or getSubscription) settled after the bound, the old cleanup resumed and called subscription.unsubscribe() after another account had signed in and subscribed on the same browser, killing that account's subscription (the browser hands the same subscription to whoever asks). Every side effect is now guarded immediately before it, with no await in between: nothing runs once the bound has passed (an abandoned flag set by the timer) and nothing runs while any session is active (the auth store holds a token; sign-out ends the session synchronously right after starting the release, so a token here means someone else signed in since). The check runs after ready resolves and again after getSubscription resolves. Tests: ready resolving after the bound, getSubscription resolving after the bound, account A signing out through the real signOut() then B signing in before the late ready resolves (B's subscription untouched and getSubscription never called), a session starting while getSubscription is pending, and the ordinary sign-out inside the bound still releasing. 42 mutants applied, 42 caught. Known limits: a session that is active when the release's awaits settle blocks the release even if it is the same person signing straight back in (the next subscribe re-creates it); no real browser was used.

#### My Work page tests no longer assume an English (US) locale

**2026-12-16 · Fix · completed · Priority: low**

Four MyWorkPage tests compared the rendered due day with the literal 'Dec 24' / 'Dec 15'. formatDayKey formats with the device locale (toLocaleDateString(undefined, ...)), so on an en-IN machine the page correctly shows '24 Dec' and the tests failed. The page is unchanged and stays locale-aware; the tests now compare against formatDayKey itself (the time text '17:30' is still pinned literally, and the day is still proven unshifted by the day assertions). Verified with LC_ALL=en_US, en_IN and de_DE, and the whole src/projects folder under en_IN. Known limit: other client suites were not run under non-US locales; only these four failed in the report that prompted this.

#### Push endpoint ownership (Team/Projects P8a)

**2026-12-16 · Security · completed · Priority: high**

Groundwork for server-initiated notifications; changes personal push (authorized for P8a). An endpoint identifies a browser profile, not an account, and two accounts' arrays can hold the same one (A signs out, B signs in). New collection PushEndpointOwner (one document per endpoint: sha-256 hex of the endpoint, userId, updatedAt; UNIQUE index on the hash; no TTL; the raw endpoint is not copied) and one shared module utils/pushOwnership.ts decide who may be sent a push. Ownership is created ONLY by the authenticated POST /api/push/subscribe: after storing the subscription on the caller it makes the caller the owner with one atomic upsert (last writer wins, exactly one record; a collision of two simultaneous first claims on the unique index is repeated once, any other error propagates). Nothing else creates or claims a record. POST /api/push/relay now sends only to stored subscriptions whose record names the caller; a subscription with no record (stored before this change) or owned by another account is skipped, never claimed, and the response shapes are unchanged ({ sent: 0 } when nothing is owned); a failed ownership lookup is an error and nothing is sent. POST /api/push/unsubscribe and the 404/410 prune delete a record only where it names the caller, and the prune releases it only after the subscription was really removed (a failed prune is still retried by the next relay). The stale copy another account holds in its own array is deliberately not edited: removing it races with a simultaneous subscribe by that account and could delete the winner's entry; it is inert because delivery requires the record. Client: the ordinary sign-out releases this browser's subscription best effort (releasePushOnSignOut: a plain axios call carrying the token the person signed out with, so the next account's credential can never be attached, bounded by 4 s, never awaited, never able to fail the sign-out) and always unsubscribes at the browser level even when the server call fails. Cost, stated: legacy subscriptions are unavailable until their browser calls subscribe again (the dashboard does on its next visit with notification permission granted), so relayed reminders to that device pause until then; the device's own local notifications are unaffected. Tests: in-memory route suite (ownership created only by subscribe, takeover, stale client cannot release, legacy skipped and never claimed, fail-closed lookup, collision retry, prune and release ordering, hash-only storage), a real-MongoDB suite for the unique index and repeated simultaneous subscriptions by two accounts (CI-gated), client sign-out and release tests and a source guard. The existing push suite is unchanged apart from an additive harness (an ownership double; seeded accounts count as registered). Known limits: after an offline sign-out the old owner stays the owner until the next account subscribes from that browser; session expiry and 'Use another account' do not release; a takeover and a relay in flight can cross within one request.

### December 2026

#### P8b tests: platform-independent paths; stale state-machine comment (P8b fix 3)

**2026-12-19 · Bugfix · completed · Priority: high**

Three tests in projectNotifications.models.test.ts (who writes the ledger, who imports the models, who writes the preference) listed source files with fs.readdirSync(recursive), which returns backslash paths on Windows, so they compared 'services\\projectNotifications.ts' with 'services/projectNotifications.ts' and failed there (the same walk also made the models/ exclusion ineffective). A sourceFiles() helper now normalizes separators to forward slashes. The top-of-file state-machine comment in services/projectNotifications.ts still said nothing is ever retried and no row returns to pending; it now states the one bounded exception (a throw in the pre-send checks releases the claim, at most MAX_LOOKUP_ATTEMPTS) next to the unchanged rule that nothing is retried once the send may have started. No behaviour change. Not run on Windows in the authoring sandbox (Linux): the separator handling is by construction.

#### P8b real-MongoDB test: respect the ProjectActivity write guard (P8b fix 2)

**2026-12-19 · Bugfix · completed · Priority: high**

CI run 125 failed 13 tests in projectNotifications.realmongo.test.ts: the suite cleared the activity feed with ProjectActivity.deleteMany, which the model's create-only guard rejects (only services/projectActivityOutbox.ts writes entries). The suite now creates and clears entries with the native collection (insertOne, collection.deleteMany), exactly as the existing projectActivity*.realmongo tests do. Test-only change: the production guard and all source files are unchanged. Known limit: the real-MongoDB suite cannot run in the authoring sandbox (MongoDB binary download blocked), so it is typechecked only and CI is the gate.

#### Project notifications: retry failures that happen before any send (P8b fix 1)

**2026-12-18 · Bugfix · completed · Priority: high**

Review finding on PR 94: deliver() settled a notification skipped/lookup_failed, terminally, when a pre-send check threw (assignment, task, project, membership, preference, ownership or cap lookup), so a transient MongoDB fault permanently lost a legitimate notification although nothing had been sent. Now such a failure releases the claim back to pending (conditional on the row still being claimed, claimedAt and leaseUntil cleared) with a new attempts counter, at most 3 attempts in total, after which it settles skipped/lookup_failed so a persistent fault cannot loop. A row is tried once per pass (the retry comes with the next trigger) and the 6 h window still bounds it; a retry runs the full recheck again, so a notification whose assignment changed meanwhile is skipped. Failures after the send may have started (send_error, ambiguous outcomes, a crash after the claim) stay terminal unknown, and a row whose lease ran out and was settled unknown is never reverted. The hourly counter may be incremented before a failing lookup, so a retry can count a slot twice (errs towards sending less). Tests: lookup failures go back to pending and are delivered once after the fault clears, once per pass, bounded, send errors not retried, retry rechecks, release never reverts a settled row, a failing release write does not throw; real-MongoDB cases added (CI-gated). Mutants run outside the repo.

#### Project assignment push notifications, server slice (P8b)

**2026-12-18 · Feature · completed · Priority: high**

Server side of assignment notifications (client settings and click-through are P8c; email is P8d, not built). A ProjectNotification ledger holds one row per (recipient, task.assigned event, channel push), unique; states pending, claimed (2 min lease), sent, failed, unknown, skipped are all terminal and nothing is retried, so a notification can be lost but never delivered twice. Rows are materialized from durable task.assigned ProjectActivity rows of the last 6 h (new typeAt index on type, at, _id), by a detached trigger after the assignment write, both sweeps and startup. After the claim a recheck requires: assignment active, not done and assignedEventId matching (new field), task open, project active, recipient a current member and not the actor, and the new User.projectNotifications.push preference (default off, GET/PUT /api/me/notifications). Delivery uses only endpoints the recipient owns (P8a), a 30/hour fixed-bucket cap (NotificationCounter), per-endpoint outcome classification (201/202 accepted, 404/410 gone and pruned, 401/403 rejected, all else ambiguous) and a size-checked payload. No-op without VAPID keys. Tests: pushOutcome, projectNotifications, pushDelivery, preference routes, incarnation, models, plus a real-MongoDB suite (CI-gated). Known limits: not run against real push services or devices; real-MongoDB tests could not run locally; fixed hourly bucket; legacy endpoints must re-subscribe; detached trigger not durable (sweep covers it). P6 files unchanged.

### December 2026

#### Push ordering: a sequence-less subscribe cannot strip the sequence from a stored copy (PR 96 review, round 2)

**2026-12-19 · Security · completed · Priority: high**

Second review of PR 96 found that the stored-copy write of a request WITHOUT a client sequence (storeForCaller) still refreshed an existing copy unconditionally, so it could remove the seq of a newer copy stored by a sequenced subscribe that had not yet written ownership; an older release could then remove that copy and leave a newer owner record without a stored subscription (the relay skips it silently). The legacy refresh is now conditional inside the update (it matches only a copy with no seq, via $elemMatch), the append still refuses an endpoint that already exists, and when the endpoint already has a sequenced copy the request is answered 200 applied false, not 401 (a missing account is still the only 401). The function moved to utils/pushStoredCopies.ts next to the ordered writes. This closes the limit the previous patch had documented. Tests: a route test that pauses an ordered subscribe after its stored-copy write, runs a sequence-less subscribe, completes the ordered one and releases with an older sequence (copy, owner and relay survive), a test that unsequenced copies are still refreshed and new endpoints still appended, real-MongoDB cases (the conditional refresh, the same interleaving, and a sequenced store racing a sequence-less one 40 times) which are CI-gated; the old ownership test doubles understand the new filter. 4 mutants run outside the repo, all caught. Known limits: the real-MongoDB suite could not run in the authoring sandbox (MongoDB download blocked); the earlier limits about old-bundle tabs (tombstone for 7 days, cannot unsubscribe sequenced state) are unchanged.

#### Push ordering: conditional stored-copy removal and sequence-less requests cannot undo ordered state (PR 96 review)

**2026-12-19 · Security · completed · Priority: high**

Review of PR 96 found two holes in the P8a ordering. (1) The release checked whether a newer subscribe owned the endpoint and then removed the stored subscription in a separate update, so a newer subscribe landing in between left a valid owner record with no stored copy and the relay silently skipped it. Each stored copy in User.pushSubscriptions now keeps the seq that stored it (new optional field), an ordered store replaces a copy only if it is older, and the release removes a copy only through two single updates whose condition is part of the update ($pull of endpoint with seq below the release, and of endpoint with no seq), so there is no check-then-remove window; the compensation after a release that landed mid-subscribe removes only that request's own copy (endpoint and seq). The stored-copy writes moved to utils/pushStoredCopies.ts so they can be tested against a real database. (2) Requests without a sequence (a tab still on the old bundle) bypassed the ordering. Now a sequence-less subscribe is ignored (200, applied false) when the endpoint owner record carries a sequence, whoever owns it, or this account has a release tombstone for the endpoint, and its owner write is itself atomic (takeOwnership only matches an unsequenced record, so a sequenced subscribe landing between its check and its write wins; a second duplicate key means ignored, not an error). A sequence-less unsubscribe deletes only an unsequenced owner record and removes only an unsequenced stored copy. Where nothing ordered exists, legacy requests behave as before. Tests: ordering route tests extended (newer subscribe in the middle of an older release, older subscribe never replaces newer keys, release only removes older copies, every sequence-less case incl. the in-between interleaving), the old ownership tests updated for the new filters, and the real-MongoDB suite extended (conditional $elemMatch and $pull semantics, concurrent subscribe and release repeated 40 times, legacy writes against the real unique index) which is CI-gated. 14 mutants run outside the repo, all caught. Known limits: the real-MongoDB suite could not run in the authoring sandbox (MongoDB download blocked); an old-bundle tab cannot subscribe an endpoint this account released until its tombstone expires (7 days) or it reloads, and cannot unsubscribe state a sequenced client set; a sequence-less subscribe landing between a sequenced subscribe's two writes can still replace the same account's copy without its seq.

#### Push endpoint ordering by client sequence, with a release tombstone (P8a follow-up)

**2026-12-19 · Security · completed · Priority: high**

Closes the documented residual of the P8a sign-out release: a subscribe request that outlasted the 4 s bound was still applied by the server after the release gave up, leaving the signed-out account the owner of the endpoint. Every /api/push/subscribe and /api/push/unsubscribe the client sends now carries seq (wall-clock milliseconds made strictly increasing per tab; the sign-out release takes its seq when sign-out starts, so every subscribe of the ending session is lower). The server applies an operation on an endpoint only if it is newer: PushEndpointOwner keeps the seq of the request that set it and an owner write only matches an older record (otherwise the unique index rejects it: stale), and a release writes a tombstone, the new PushEndpointRelease collection (one document per endpoint hash and account, highest seq via $max, unique, TTL 7 days), BEFORE it deletes the owner record, so a subscribe of that account with a seq not above it is ignored even when there was no record to delete. A subscribe re-reads the tombstone after its owner write and undoes itself (record and stored copy) if a release landed in between, so every arrival order ends in the state the sequences dictate. A stale request is answered 200 { ok: true, applied: false }. seq is optional: a request without one behaves exactly as before; a malformed or more-than-a-day-ahead seq is a 400. Because the server orders, the client release no longer waits for in-flight subscribe requests (the pendingSubscribePosts set and wait loop are removed) and is sent at once, so the 4 s bound can no longer drop it. Not changed: the cross-tab policy (sign-out releases server-side only), the relay, project delivery. Tests: ordering route tests against in-memory doubles (every order of subscribe, release and another account's subscribe, the in-between interleavings, legacy requests, validation), sequence validator, client sequence and release tests (the old wait tests rewritten), a real-MongoDB suite (CI-gated: indexes, all permutations, concurrent runs). 24 mutants run outside the repo, 22 caught, 2 equivalent (the subscribe pre-check is redundant with the post-write re-check by design). Known limits: the real-MongoDB suite could not run in the authoring sandbox (MongoDB download blocked); a release that never reaches the server (offline, tab killed) is still never recorded; two tabs creating a request in the same millisecond can tie (first to arrive wins); a client clock set far back loses to older records of its own browser until it catches up.

### December 2026

#### Search box for the time zone selector (Issue #80)

**2026-12-21 · Frontend · completed · Priority: low**

The Settings time zone list holds every zone the runtime knows (about 420), grouped by region, which is hard to scan. A search box above the selector now narrows it as the person types, locally and with no request. A zone matches when every typed word appears in its identifier ("asia/kolkata"), its identifier with underscores read as spaces ("new york"), or the runtime's own long name ("india standard time", which is how "India" finds Asia/Kolkata); words match in any order and case is ignored. Many runtimes still list renamed zones (Asia/Calcutta, Europe/Kiev, Asia/Saigon and seven more), so a small table of modern spellings is added to the SEARCH text only (timeZone.ts MODERN_NAME_ALIASES): typing Kolkata finds the zone the list calls Calcutta, and what is listed, selected and saved is unchanged. The currently selected zone and the "Use this device" option always stay in the list, so filtering can never change or drop the choice; a draft picked from one search survives changing the search text. A polite live region says how many zones match, or that none do and the selection is unchanged. Clear and Escape restore the full list; the search box comes before the selector in tab order. New in utils/timeZone.ts: timeZoneSearchText and timeZoneMatchesQuery (cached per zone). Tests: components/settings/TimeZoneSetting.search.test.tsx (26 cases: identifier, city, country name, no match, selecting a filtered result and saving it, selection kept while filtering, clear restores, grouping, keyboard) and one existing accessibility test updated for the new tab order; 4 mutants run outside the repo, all caught. Client suite 173 files / 3646 tests passed, tsc clean, also run under two other process time zones. Not run here: a real browser, and the search is not wired into any selector other than Settings. Known limit: Intl.supportedValuesOf still lists the old spellings, so the list itself still shows "Asia/Calcutta" even when you search "Kolkata".

#### Typing a tag is no longer lost when a preset tag is added (Issue #81)

**2026-12-21 · Bugfix · completed · Priority: low**

In the task forms, clicking a preset tag chip while a tag was half typed emptied the tag box, because the chip went through the same commit path as the typed text, which always clears the box. The edit form had the same loss from a second place: addEditTag in useDashboardTasks reset tagInput on every add. Now the box is cleared only by committing the typed tag itself (Enter, comma, or picking a dropdown suggestion that completes it): TagInput.commitTag takes a clearInput flag that preset chips pass as false, and addEditTag no longer touches tagInput. Adding or removing any other tag (preset chip, selected-tag x button, Backspace on an empty box) leaves the text alone, and a refused typed tag (for example over the 5-tag limit) keeps its text, as the create form already did. Task creation still resets the box and a reload starts empty, unchanged. Tests: components/shared/TagInput.test.tsx (7, stateful parent like the dashboard) and hooks/useDashboardTasks.tagInput.test.ts (2, create and edit state through the real hook); with the fix reverted, 2 of the 9 fail (preset add and edit-form add). Client suite 172 files / 3620 tests passed, tsc clean. Not run here: a real browser. Behaviour change to note: in the edit form a refused typed tag now keeps its text instead of clearing it.

#### Header greeting follows the local time, not the selected theme (Issue #78)

**2026-12-20 · Bugfix · completed · Priority: low**

The greeting in the header was chosen from the theme name, so picking the Night theme at noon showed "Good night". It now comes from the local clock only: new utils/greeting.ts maps the hour to the morning (5-10), afternoon (10-16), evening (16-21) and night (21-5) ranges the adaptive theme documents, written out so the file imports no theme name. useTimeGreeting recalculates at each top of the hour and when the tab becomes visible again, with no reload and no theme change needed; AppLayout no longer reads the theme at all. Greeting text, format and styling are unchanged. Tests (utils/greeting.test.tsx, 15): every boundary hour, the time to the next hour, the hour rolling over while mounted, a tab coming back visible, and the regression that the Night theme applied at noon still gives "Good afternoon" and a daytime theme at 23:00 still gives "Good night". Client suite 170 files / 3611 tests passed, tsc clean. Not run here: a real browser, and no server code changed. Known limit: the hour is read from the browser clock, not the account time zone setting.

#### Notification click focuses only a window that really shows the destination (PR 97 review)

**2026-12-20 · Bugfix · completed · Priority: high**

Review of PR 97 found that the service worker decided which open window already showed a notification's destination with client.url.includes(targetUrl), a substring test, so a notification for /projects/abc/tasks could focus a tab at /dashboard?next=/projects/abc/tasks or /projects/abc/tasks-archive instead of opening the task page. The comparison is now made on parsed addresses (showsDestination in public/sw.js): the window must be on the app's own origin and on the same route (one trailing slash ignored), and a query or fragment is compared only when the destination has one; a substring never counts. The root destination used by every personal reminder is still shown by any window of the app. Tests: misleading substrings in a query, a fragment, a longer route, a sub-route, a prefixed route and other origins (including a look-alike) open the destination instead of focusing, a trailing slash, an extra query or an extra fragment still count as the same page, a destination with its own query or fragment needs the same one, the first real match wins over an earlier misleading window, and the personal reminder path is unchanged; 8 mutants run outside the repo, all caught. Not proven here: a real browser service worker and a real notification click. Known limit: a click opens a new window when none shows the destination; it does not navigate an existing window.

#### Project notifications, client (P8c): settings switch and notification click-through

**2026-12-19 · Frontend · completed · Priority: high**

Client slice of the assignment push notifications (the server slice is P8b). Settings gets a Project notifications section, shown only when projects are enabled on the server, with one switch, off by default, backed by GET/PUT /api/me/notifications. It shows only what the server confirmed (the body is exactly { push: boolean }, anything else is not believed), is online only and never cached, binds every request to the session that asked, and never asks for notification permission or subscribes: it can be turned on only where push is supported and permission is already granted, and can always be turned off. There is no email control. The service worker now honours the push payload's url: it is accepted only when it parses to the app's own origin, the worker uses the parsed path, query and fragment, and anything else, including a path that would read as another host after dot-segment resolution (/.//evil.example), goes to the root; personal reminders carry no url and behave exactly as before. A test-only canonical contract, tests/contracts/notificationPrefs.json, is read by the real-app server test and by a client contract test; a drift test reads the server source for the route, the body validator and the payload. Tests: the worker script run in a fake scope (every URL case, unchanged personal payloads, focus or open on click), the component against the real API client with a fake server (default off, confirmed values only, permission and offline states, failed and unconfirmed saves, late answers after an account change), the settings page (absent unless projects are enabled, no request of its own), source guards, 18 mutants run outside the repo. Not proven here: a real browser service worker, a real push service and notification click, a real server and MongoDB (CI). Known limits: the permission is read when the section renders; a click opens a new window when none shows the destination. No server behaviour changed.

### December 2026

#### Time-based theme: pick a palette by hand, kept until Automatic

**2027-01-02 · Enhancement · completed · Priority: medium**

With Time-based on, Settings > Appearance now shows Palette: Automatic (follow the clock) and Sunrise, Midday, Sunset and Night. A hand-picked palette is applied at once and saved on the device; it stays while the clock moves on, and is cleared by choosing Automatic or by switching Time-based off or on again (so turning Time-based on always starts on Automatic). It is never applied while Time-based is off, and the first-paint script in index.html reads it, so there is no flash. Tests: full client suite 3867 passing (190 files, with the Projects loading-spinner patch also applied), tsc clean; new tests for the model, the hook (including storage sync between tabs), the Settings controls and the startup script. Not run: the live app or a visual check of the new Palette cards.

#### Projects: a small spinner replaces the bare "Loading..." line

**2027-01-02 · Enhancement · completed · Priority: low**

Switching between the Projects tabs showed plain "Loading..." text while the page asked the server again. All Projects loading states (project reads, My Work, Activity, closed tasks) now use one LoadingLine: a small spinner and the same word. It fades in after 0.2s so a fast answer shows nothing, and the spinner stands still for people who prefer reduced motion. The loading itself is unchanged: each tab still asks the server, and a saved copy is still shown only when the server cannot answer. Tests: 1250 Projects tests passing (53 files), tsc clean; the full suite was not rerun because only Projects files changed. Not run: the live app or a visual check.

#### Header Projects button matches the theme; Projects list date test no longer depends on the year

**2027-01-02 · Fix · completed · Priority: low**

The Projects button in the personal header used the plain global button style and stood out from the themed Sign out button next to it. It now uses the same header button class, guarded by a source test. Separately, a Projects list test expected "2 Nov" without pinning the clock, so it began failing when the year turned to 2027 (the app hides the year only for the current year); the test now pins Date.now. Tests: 3855 client tests passing (189 files), tsc clean. Not run: the live app or a visual check of the header in each theme.

#### Projects: My Work page as task cards (Issue #84, step 7)

**2026-12-31 · Enhancement · completed · Priority: low**

My Work used the old shared cards and badges. Each assigned task is now a bordered card linking to its project in the tasks-page card style, with status and priority badges (high priority in the warning colours), the project and due date in secondary text, the due date in the danger colour under Overdue, and a visible focus ring. Styling only: the read side and the bucketing are unchanged. Tests: 3854 client tests passing (188 files), tsc clean; a style-contract test added. Not run: the live app, other themes, narrow widths, screen readers.

#### Projects: Activity page in the shared activity card (Issue #84, step 6)

**2026-12-30 · Enhancement · completed · Priority: low**

The full activity feed now sits in the same card as the Overview's recent activity, with a hairline and an outlined control for "Show older activity" and a muted empty state. Styling only: the feed is still read only, online only and never saved. Tests: 3853 client tests passing (188 files), tsc clean; a style-contract test added. Not run: the live app, other themes, narrow widths, screen readers.

#### Projects: Members page as compact rows with a "..." menu and an invitations card (Issue #84, step 5)

**2026-12-30 · Enhancement · completed · Priority: medium**

The Members page used the old stacked cards with unstyled Remove / Make owner buttons. Members are now hairline-separated rows (name, role tag, join date); an owner's Remove and Make owner sit behind the same "..." menu as the task cards, and the confirmations stay inline under the row (danger-coloured for remove and transfer). Invitations are one card with an inline email field and pending rows with Resend / Revoke. Layout and styling only: the write locks, owner-only rules, fresh-answer-only controls and confirmations are unchanged. Tests: 3852 client tests passing (188 files), tsc clean; MemberAdmin and Invitations tests updated for the menu, new row, menu and style-contract tests added. Not run: the live app, real MongoDB suites, screen readers.

#### Projects: sharper shapes, a real assignee panel and measured colours (Issue #84, step 4 follow-up)

**2026-12-30 · Enhancement · completed · Priority: medium**

The first tasks-page pass left oversized rounded shapes (the global 12px radius on every input and button, pill chips and badges) and an assignee "Manage" state that stretched a chip into an oval around a select. Every Projects page now uses one small scale set on the shell: 6px for surfaces (cards, panels, popovers, the segmented control) and 4px for controls, badges and chips, with a nested shape smaller than its container by the gap between them; inside the shell inputs, selects, textareas and buttons follow the same scale over the global radius. Separation now uses one device per boundary: whitespace groups the title, description and meta, and a 1px hairline separates a card from its assignee zone and the rows of the Manage panel; cards use 1px borders. With Manage open the assignees become rows in one bordered panel (name, status select, Unassign) with the picker as its last row; closed, they are small rectangular chips with the status in a quieter tone. Selects use a class (miniSelect) instead of a bare element selector and the :has() rule is gone, so the compact look no longer depends on selector specificity against the global input rule. Colours were measured in all six themes with translucent colours composited, and three real problems were fixed: the high-priority badge was primary text on the warning tint (1.3:1 in Dark Mono) and is now the warning colour on its tint (4.8:1 or better); chip and badge text no longer uses tertiary grey on the sunken surface (4.2:1 in Sunrise); and controls are outlined with a new --pr-control-border (55% text colour over the surface, 3.0:1 or better in every theme) because the shared --color-btn-secondary-border and --color-input-border measured only about 1.5-2:1 in Sunrise, Midday, Sunset and Night; danger buttons are outlined in --color-danger (4.5:1 or better). The global inputs outside Projects are not changed. No behaviour changed: the same 119 task-page tests pass unmodified in meaning, with the chip text ("Ada (Doing)") unchanged. Tests: new projectsStyle.test.ts (6) guards the radius scale, the control-border and warning colour pairs and the no-tertiary-on-sunken rule by reading the stylesheet; ProjectTasksPage.layout.test.tsx gained panel structure checks. Mutants run outside the repo: a pill radius returning, high priority back to primary text, a faint icon-button outline, a weakened control-border mix and the shell radius override removed were all caught; moving the picker out of the panel class passes because under vitest the panel is only a CSS class (covered by the visual check instead). Client suite 188 files / 3847 tests passed, tsc clean. Checked visually in headless Chrome from the real stylesheets on a static page that copies the markup (Light Mono desktop; Dark Mono at 375px). Not run: the live app, the other three themes visually (their contrast was measured, not looked at), tablet widths, screen readers. Docs: docs/context.md, section Projects shape and colour rules. Applies on top of the step 4 patch.

#### Projects: tasks page with a segmented filter, task cards, assignee chips and a "..." actions button (Issue #84, step 4)

**2026-12-29 · Enhancement · completed · Priority: medium**

The project tasks page showed the plain Open / Closed buttons, a loose New task button, and every task as a shared plain card with inline Edit / Close / Delete buttons that all looked alike, a bare priority word, and assignment selects and buttons on every open card. New task now sits in the heading row (primary button, shown only when writing is possible and the form is not open); the create form opens as a card under the filter. Open | Closed is one segmented control (the same aria-pressed buttons). Each task is a card: title, a priority badge (the word is always shown; only "high" has its own warning tone, so colour is never the only cue), the description, the "Due ... and tags" line exactly as before, and a sunken look for closed tasks. Edit, Close or Reopen, and Delete moved behind one "..." button per card (new TaskActions): a disclosure of ordinary buttons, not an ARIA menu, so Tab and Enter work as elsewhere; Escape closes it and returns the focus, so does a click elsewhere or choosing an action; items keep their accessible names (Edit <title>, Close <title>, Reopen <title>, Delete <title>), Delete is last in the danger tone, items are disabled while a write is out, and Delete still asks first (while it asks, the button gives way to the confirmation, whose wording is unchanged). Assignees show as chips with each status ("Ada (Doing)"); on a fresh open task a Manage button (Assign... when nobody is on it) reveals the status select, Unassign and the Assign picker. Closed and saved-copy cards keep the read-only "Assigned: ..." text. The create and edit forms got a card look, a primary submit and a secondary Cancel. No write logic changed: the write queue, the unconfirmed-change lock, Try again / Discard, mayClose, fresh-answer-only controls and as-entered due dates are untouched, and the source guards (projectTasks.structure and projectTaskWrites.structure tests) now also cover TaskActions.tsx. Tests: new ProjectTasksPage.layout.test.tsx (15); the write and assign tests now open the actions menu or Manage as a person would, and every "no controls" check now asserts the "..." or Manage button itself is absent (a closed menu would otherwise make those checks pass for the wrong reason). Mutants run outside the repo and all caught: menu starting open, Escape removed, outside click removed, items never disabled, "..." kept during the delete confirmation, Manage open by default, Manage label fixed, New task kept while the form is open, high priority losing its tone, chip status text dropped, Reopen label lost. Client suite 187 files / 3841 tests passed, tsc clean. Checked visually in headless Chrome from the real tokens.css, app.css and projects.module.css on a static page that copies the markup (Light Mono and Dark Mono, with the menu open, Manage open, a closed task, the delete confirmation and the form; a 375px frame); that check found and fixed oversized selects and a pill-shaped chip around a select, and oversized plain Cancel buttons. Not run: the live app, the real component in a browser, tablet widths, screen-reader behaviour, and the menu with a real keyboard beyond the Escape / outside-click tests. Next steps (separate patches): members, activity, My Work. Docs: docs/context.md section Project Tasks Page.

#### Projects: overview page, section tabs, collapsed Settings and a Danger zone (Issue #84, step 3)

**2026-12-29 · Enhancement · completed · Priority: medium**

The project overview had a bare "back" link, text links separated by dots for Tasks / Members / Activity, a bullet list of activity with long locale timestamps, an always-open settings form with a plain border, and Archive / Leave as unstyled buttons in the same flow. New ProjectTabs (a nav named "Project sections": Overview | Tasks | Members | Activity, aria-current="page", Overview matched exactly) now sits on all four project pages and replaces the "All projects" and "Project" back links (the shell already has All projects). The header shows the name as the h1 with role and archived badges (the role keeps a visually hidden "Your role:") and the description under it. Recent activity is a card with an "All activity" link; each entry shows the sentence and a short time from the new formatActivityTime ("27 Dec, 14:05", the year only when not the current one, in the person's effective time zone, full time as the tooltip); the full Activity page uses the same list. Settings (owner, fresh answer only, as before) is a card with an "Edit details" button (aria-expanded, aria-controls) and the fields start closed on the page; the draft, the write lock and the result line live in ProjectSettings outside the fields, so closing them loses nothing and "Saved." / "Check again" stay on screen. Archive / Unarchive and Leave are grouped in a new DangerZone card with a warning tone: an owner sees Archive and the note that an owner cannot leave (with the Transfer ownership link), a member sees Leave only; each action keeps its own confirmation, and nothing is offered on a saved copy. No API, route, role rule or write logic changed; ProjectSettings gained two optional props (startOpen, children). Page-specific classes were added to projects.module.css from theme tokens only; the shared .card, .badge, .notice, .list and .form are untouched. Tests: new ProjectOverview.test.tsx (13) and 2 formatActivityTime tests; existing tests updated for the collapsed Settings (the shared helper opens it), the header badge and the tab links. Mutants run outside the repo: always-open Settings (42 tests fail), Overview tab not exact, tabs removed from Members, tabs removed from Tasks, Danger zone frame removed, activity time as locale string, year ignored, Leave removed for members were all caught. One mutant, unmounting the Settings fields when closed, is equivalent and passes: the draft and lock live in the parent, so unmounting loses nothing. Client suite 186 files / 3823 tests passed, tsc clean. Checked visually in headless Chrome from the real tokens.css, app.css and projects.module.css on a static page that copies the markup (Light Mono closed, Dark Mono open with Archived badge, a 375px frame); that check found and fixed inputs overflowing the card by 2px and a full-width Archive button. Not run: the live app, the real component in a browser, tablet widths, screen-reader behaviour, and the Tasks page tab bar beyond its test. Next steps (separate patches): tasks, members, activity, My Work. Docs: docs/context.md section Project Overview and Section Tabs.

#### Projects: list page with a New project button, richer cards and dates (Issue #84, step 2)

**2026-12-28 · Enhancement · completed · Priority: medium**

The Projects list page showed the create form open on top of the page (pushing the list down) and plain, unstyled project links. The form now sits behind a New project button in the page heading (aria-expanded, aria-controls): closed when there are projects, open when there are none, and the person's own choice is kept after that. A successful create closes the fields. The form is hidden, never unmounted, so its safety logic is untouched (online only, an unclear answer is never retried, the unresolved lock and the re-read as the same session), and the created / refused / unresolved notices stay on screen outside the collapsed panel. Each project is now a card (the whole card is the link) with the name, a role badge, a 2-line description (not shown for archived projects) and "Updated 2 Nov" (the year only when it is not the current year, both decided in the person's effective time zone, new projects/projectDates.ts). Archived projects sit in their own section with a sunken card and an archived badge. The empty state now explains what a project is. Offline or on a saved copy the toggle is not offered, as before. Page-specific classes were added to projects.module.css from theme tokens only; the shared .card, .badge, .notice, .list and .form classes are untouched because 71 places on other pages use them. NewProjectForm gained two optional props (open, default true; onCreated) and no logic change. Tests: new ProjectsListPage.test.tsx (12) and projectDates.test.ts (5); NewProjectForm.test.tsx updated for the collapsed form (openForm and expectNoForm helpers, because a hidden heading alone would make "no form" checks pass for the wrong reason). Mutants run outside the repo and caught: always open, create does not close the fields, form shown regardless of the open flag, aria-expanded removed, form unmounted when closed (breaks 8 tests), year always shown. Client suite 185 files / 3808 tests passed, tsc clean. Checked visually in headless Chrome from the real tokens.css, app.css and projects.module.css on a static page: Light Mono (closed), Dark Mono (open, with the Created notice) and a 375px frame. Not run: the live app, the real component in a browser, tablet widths, screen-reader behaviour. Next steps (separate patches): project overview, tasks, members, activity, My Work. Docs: docs/context.md section Projects List Page.

#### Projects: shared brand header with a Personal | Projects workspace switcher (Issue #84, step 1)

**2026-12-27 · Enhancement · completed · Priority: medium**

The Projects pages sat in a bare top bar (a few text links and an unstyled Sign out button) that looked like a different app from the Personal workspace. ProjectLayout now uses the same brand-coloured header as the dashboard (logo, name, account, Sign out) with contents of its own: a Personal | Projects workspace switcher (Personal goes to /dashboard; Projects is marked aria-current=true), and Projects navigation (All projects, My Work) with the current one marked aria-current=page. It still has no sync status line, because that line says changes are saved and sync later, which is false for projects (the earlier decision to keep a layout of its own stands). The brand name is a span so each page keeps the only h1. The page column now uses the shared --content-width token (Issue #53) instead of a fixed 48rem, so switching workspace does not change the column. At 767px and below the switcher and navigation each take a full row under the brand and account. All colours come from theme tokens (header-bg, header-text, header-subtext); no fixed colours. Layout and styling only: routes, data, and the pages inside the shell are unchanged. Tests: new projects/ProjectLayout.test.tsx (11: switcher, return to Personal, navigation current-state on list/My Work/single project, one h1, no sync status, sign out, no-name case, and three style-contract checks); 7 mutants run outside the repo, all caught. Client suite 183 files / 3791 tests passed, tsc clean. Checked visually in headless Chrome from the real tokens.css, app.css and projects.module.css on a static page, at 1280px (Sunrise) and 390px (Light and Dark Monochrome). Not run: the live app, the Projects pages inside the new shell, tablet widths between 390 and 1280, or screen-reader behaviour. Next steps (separate patches, one page at a time): projects list, project overview, tasks, members, activity, My Work. Docs: docs/context.md section Projects Shell and Header.

#### Server tests: retry a MongoDB port conflict at startup (flaky "Port already in use" in *.realmongo suites)

**2026-12-27 · Bugfix · completed · Priority: medium**

A full server run intermittently failed one real-MongoDB suite with: Error: Port "38640" already in use (seen in tests/pushOwnership.realmongo.test.ts; the other 115 suites and 4604 tests passed). Cause: mongodb-memory-server picks a free port by briefly listening on port 0 and starts mongod shortly after. Its protection against two instances getting the same port is a cache inside one process, but vitest runs each test file in its own worker process, and about 26 suites start a MongoDB at the same time, so two can be given the same port; the loser fails and the library does not retry. Which suite loses changes from run to run, so the failing file is not the cause. Fix: tests/helpers/mongoMemory.ts exports createMongoMemoryServer and createMongoMemoryReplSet, which call the library and retry up to 5 times, with a short random pause, only when the error is a port conflict (already in use, EADDRINUSE, Max port tries exceeded). Any other startup error, such as a missing binary or a timeout, is thrown at once. All 26 suites that started their own MongoDB now use the helpers (mechanical change: one import and one call per file, no test logic touched). New tests/mongoMemoryHelper.test.ts (9 tests, library mocked): error matching, no retry on success or on other errors, retry then success, random pause bounds, attempt limit and default of 5, and that both wrappers pass their options through and retry. 8 mutants run outside the repo; all caught (one, "never gives up", is caught by hanging until the timeout rather than by an assertion). Checked: server tsc and tsconfig.test.json typechecks clean; the 91 server test files that do not start MongoDB passed (4247 tests, run with 2 workers). NOT run: the real-MongoDB suites themselves and tests/api.routes.test.ts, because the MongoDB binary download (fastdl.mongodb.org) is blocked in the sandbox, so the race could not be reproduced here and the fix is proven by the helper tests and by reading the library, not by a repeated full run. CI is the gate for those suites. Test-only change: no application code touched. If a port conflict still fails a suite after 5 attempts, the error is thrown unchanged.

#### README and docs index: fix dead links, remove false claims, state what is delivered vs unverified (Issue #38)

**2026-12-24 · Documentation · completed · Priority: medium**

The README linked to docs/DEPLOYMENT.md, docs/CORS.md, docs/06_API_Contract.md, docs/PASSWORD_RESET_FLOW.md and docs/product/, none of which exist (they were deleted in May 2026 as outdated, commit d837f9d), and docs/HaloTaskPro-Documentation-Index.md pointed at those same files plus ops/todo.md, bugs.md, metrics.md and master-ai-prompt.md. Fixed by repointing, not restoring: links now go to the current sections of docs/context.md (Auth Architecture, Task API Contract, Server Lifecycle/CORS/Request Limits, Session Invalidation After Password Reset, Rate Limiting, Email Delivery), docs/ops/email-reminder-cron.md, docs/theme-model.md, docs/DEMO_ACCESS.md and the README's own Production Build and Environment Variables sections. The docs index was rewritten to list only files that exist, with a short note on what was removed and where its replacement is, and it is now the one canonical entry point; the README links to it. Status section reconciled against the code: three groups (Delivered, Implemented but not verified in production, Planned). Moved out of Planned because they exist: landing page with smart entry routing, Insights page, dark mode (System / Light / Dark Monochrome), and Growth Tree state, which is server-authoritative since Issue #24 (so "Cloud sync for Growth Tree state" was wrong). Projects (team mode) is now listed as implemented behind PROJECTS_ENABLED with production status tracked in Issue #85, not as planned. Password recovery is described once, consistently, as implemented and tested (single-use 6-digit code, hashed, 20 minutes by default, rate limited, older sessions invalidated) with delivery depending on the deployment's SMTP / Brevo configuration. Removed the "Docker-ready" claim (the repo has no Dockerfile) and the "Production-ready" and "Production-grade" wording; added the real CI claim. The "password recovery is currently broken" warning named in the issue was no longer in the README. Checked: every internal link and anchor in README.md and docs/HaloTaskPro-Documentation-Index.md resolves (scripted check of files and heading anchors); claims checked against the code (JWT 7 days, 6-digit code via crypto.randomInt, 20-minute default, forgot-password limits, no Docker files, tree.controller). Server tests passwordResetEmail, authInput, rateLimitRoutes and sessionInvalidation: 144 passed. Not done: password recovery and email delivery were NOT tested against the live deployment (no network access from the sandbox), so they are listed as unverified; the automated link check the issue mentions for CI was deliberately skipped by decision. Documentation only: no application code changed.

#### Tests: fix flaky "sends the version it holds after 45 seconds" in ProjectTasksPage.test.tsx

**2026-12-23 · Bugfix · completed · Priority: low**

The test failed intermittently ("expected null to be truthy" at the cache check). Cause: the poll tests fake setInterval, and Testing Library's waitFor re-checks on setInterval, so when the IndexedDB write for the first response had not finished at the first check, the check was never run again and the test timed out after 1 second. Fix: a small eventually() helper in the test file re-checks on a real setTimeout (10 ms steps, 5 s limit), used for the two cache waits inside the poll tests that run with the faked interval; the other waitFor calls run on real timers and are unchanged. Test-only change: no application code touched. Before: the test failed 6 of 6 isolated runs on current main in the sandbox. After: 0 of 10 isolated runs failed, the whole file passed 3 runs in a row, and the full client suite passed (181 files / 3773 tests), tsc clean. Not applicable: no real-MongoDB suites involved.

#### Layout: one shared content width for Settings, Reminders and Insights, and a readable width for the auth cards (Issue #53)

**2026-12-23 · Enhancement · completed · Priority: medium**

Before: Insights was fixed at 440px, Settings and Reminders had no cap of their own (they filled the app shell, up to 1920px), and the Login, Register, Forgot password and Reset password cards had no maximum width, so they stretched across a wide desktop window. Now Settings, Reminders and Insights share the .settings-page column, whose width is one token, --content-width: max(min(60vw, 960px), min(100%, 640px)), i.e. 60vw up to 960px but never narrower than 640px, or the full width of a screen smaller than that, so phones and small tablets are unchanged. Insights lost its own narrower rule and the insights-page class. The four auth cards share AuthPages.module.css and are capped by --auth-card-max-width (560px) and centred; at 360px and below they stay edge to edge as before, and between 361px and 559px they keep their 20px side margins. Layout only: no change to auth behaviour, validation, routing or accessibility semantics. Measured in headless Chrome against the real tokens.css, app.css and AuthPages.module.css on a static page: content column 640px at 768, 768 at 1280, 864 at 1440, 960 at 2560; auth card 560px at 768 and above; at 320px, 360px, 361px and 400px both fit with no horizontal scroll and the same widths as before. Tests: styles/contentWidth.test.ts (7; reads the CSS from disk because Vitest blanks CSS imports); 4 mutants run outside the repo, all caught. Client suite 182 files / 3779 tests passed, tsc clean. Not run: the live app (the real pages, with sign-in, real content and the bottom nav), and no check of long Insights charts or the Reminders list at the new width. Known limits: the dashboard and other pages are untouched; at 361-559px the auth card margins are unchanged, and the issue's 1280/1440/wide checks used a static page, not the app.

#### Home page: palette preview caption no longer says it auto-adjusts to local time (follow-up to Issues #82 and #83)

**2026-12-23 · Bugfix · completed · Priority: low**

After #82 and #83 the Home page palette dots are a manual, session-only preview and Time-based switching is a separate opt-in setting in Settings, but the caption above the dots still read "Tap a dot to preview a theme - Auto-adjusts to your local time", which described the old behaviour. It now reads "Tap a dot to preview a colour palette. Previews are not saved; turn on Time-based theme in Settings to follow your local time." Copy only: no logic, styling or behaviour changed. Test added to pages/HomePage.themePreview.test.tsx (the caption says previews are not saved, points to Time-based theme in Settings, and no longer says auto-adjusts); it fails against the old text. Not run in a browser.

#### Theme: System, Light and Dark monochrome modes, and Time-based as a separate switch (Issues #82, #83)

**2026-12-22 · Feature · completed · Priority: medium**

Two issues, one model. (#82) The app now has two monochrome themes, Light Monochrome and Dark Monochrome (greys plus status colours only), and a Mode choice: System (default, follows the device and its changes), Light, or Dark. Both themes use one shared mapping onto all --color-* tokens, so nothing is duplicated; their text pairs measure at least 4.5:1 and borders at least 3:1 (checked by a test). (#83) Time-based is its own switch, off by default, no longer tangled with a manual override. When on, it uses the existing Sunrise 05-10, Midday 10-16, Sunset 16-21 and Night 21-05 palettes and takes precedence over Mode; the saved Mode is kept for when it is turned off. Settings > Appearance is now a Theme radio group, a Time-based switch, a schedule list and a status line stating what is active and why. The Home page palette dots are now a session-only preview (labelled "not saved") that is cleared on leaving the page. Migration, once, when neither new key exists: a pinned Night becomes Dark, a pinned Sunrise/Midday/Sunset becomes Light, Time-based off; nothing pinned becomes System, with Time-based on only if the old adaptive key was exactly "true". New keys halotasks:theme_mode and halotasks:theme_time_based; the old keys are only read. A pre-paint script in index.html applies the same rules before React loads (no flash), read-only, and a test runs it against the TypeScript rules for 16 saved states x 2 OS settings x 10 hours. The hour timer runs only while Time-based is on; OS changes, tab visibility and other tabs (storage event) are followed. Docs: docs/theme-model.md (new), docs/context.md updated. Tests: theme.test.ts, theme.bootstrap.test.ts, theme.hook.test.tsx, SettingsPage.theme.test.tsx, HomePage.themePreview.test.tsx, styles/tokens.monochrome.test.ts, plus the two existing Settings tests updated; 9 mutants run outside the repo, all caught. Client suite 181 files / 3772 tests passed, tsc clean. Checked in headless Chrome only as a static page built from the real stylesheets (Light and Dark Monochrome); the live app, the sign-in-gated Settings page and the Home sky scene were not run in a browser. Known limits: the preference is per device (localStorage), not synced to the account; manifest theme_color is static. Note: src/projects/ProjectTasksPage.test.tsx "sends the version it holds after 45 seconds" is flaky on unmodified main (failed 4 of 6 isolated runs there) and passed in the final run.

#### Task creation: required title, a reason for the disabled button, and the AI button in the sidebar (Issue #79)

**2026-12-21 · Bugfix · completed · Priority: low**

Three gaps in the sidebar Task Panel. (1) The subheading "Fast capture first, polish later." said nothing useful about creating a task and is removed; the form itself now carries the guidance. (2) The title was required in practice (an empty title kept Add Task disabled) but nothing said so. The field is now announced as required (aria-required) and its placeholder reads "Task title (required)". While the title is empty, or only spaces, a plain-text line above the button says "Task title is required. Enter one to enable Add Task." and is tied to both the title field and the button with aria-describedby, so the reason is read out and does not depend on colour. Typing a real title removes the line and the descriptions and enables the button. The id comes from useId, because the sidebar form and the mobile sheet can be mounted together. (3) The AI button was only wired into the mobile New Task sheet: DashboardPage now passes the same existing useAiTaskCreation handlers to the sidebar form, so the sparkle button appears there and opens the same AI panel in place of the manual fields, with Close returning them. No second AI implementation, and no change to who may use AI (the hook still checks online state when parsing). Submit behaviour, the Add Task wording and Saving… state are unchanged. Tests: components/dashboard/TaskCreateForm.requirements.test.tsx (12: required semantics, spaces-only title, valid title, clearing it again, an empty title cannot be submitted, unique hint ids, AI button present/absent/click, AI panel replaces the fields) and pages/DashboardPage.taskPanel.test.tsx (4, the real page: subheading gone, required title, hint, AI button, open and close the AI panel, manual creation enabled by a title); 4 mutants run outside the repo, all caught. Client suite 175 files / 3662 tests passed, tsc clean. Not run here: a real browser, and a real AI parse request. Known limit: the edit form shares the title field, so it also reads "(required)" and aria-required, but it has no hint line (its Save button is unchanged).

#### cleanup of accidentally committed changelog and patch file.

**2026-12-21 · Refactor · completed · Priority: low**

Cleaned accidentally committed patch and changelog file for issue 80 by deleting them.
