# HaloTaskPro Project Context

This document is the long-lived working context for HaloTaskPro. It is meant to help an AI agent quickly recover the project shape, the important implementation details, the current priorities, and the constraints that matter when making future changes.

## Project Summary

HaloTaskPro is a productivity app with:
- A React + TypeScript + Vite frontend
- A Node.js + Express + TypeScript backend
- MongoDB persistence
- Offline-first behavior with IndexedDB caching and a sync queue
- Auth, password recovery, reminders, and a Growth Tree progression system

The product is designed to help users capture tasks, prioritize them, work offline, recover from sync interruptions, and stay motivated with visible progress feedback.

## Workspace Layout

Primary workspace folder:
- `d:\Desktop\College\PROJECT\HaloTaskPro`

Important directories:
- `halotasks-client/` - main frontend client
- `docs/` - project documentation, logs, and upgrade plans
- `server/` - backend implementation
- `assistance/` - reference snapshots used during staged feature work
- `assets/` - shared asset content

## Current Frontend Architecture

The main client is in `halotasks-client/`.

Key frontend structure:
- `src/App.tsx` - router and theme context provider
- `src/components/` - shell, protection, dashboard UI, and shared controls
- `src/pages/` - top-level pages such as dashboard, auth, and settings
- `src/hooks/` - task, sync, growth, filter, selection, and auth hooks
- `src/offline/` - IndexedDB cache, queue, network, and processor logic
- `src/store/` - Zustand auth store
- `src/growth/` - tree state, storage, and logic
- `src/reminders/` - reminder permissions, scheduler, and notification logic
- `src/styles/` - global app CSS and tokens

## Routing and Shell

Current protected dashboard routes:
- `/dashboard`
- `/dashboard/insights`
- `/dashboard/reminders`
- `/dashboard/settings`

These routes are wrapped in the same pattern:
- `ProtectedRoute`
- `AppLayout`
- page component

This means unauthenticated users are redirected consistently instead of reaching a broken page.

## Theme System

Two independent saved choices: Mode (System, Light Monochrome, Dark Monochrome; default System) and Time-based (off by default, uses the Sunrise, Midday, Sunset and Night palettes by local hour). A session-only preview on the Home page beats both. Full model, precedence, storage keys and migration: `docs/theme-model.md`.

Theme logic lives in `src/theme.ts`; `index.html` has a matching pre-paint script. The hook `useAdaptiveTheme` returns `theme`, `mode`, `timeBased`, `systemDark`, `setMode()`, `setTimeBased()`, `previewTheme`, `setPreviewTheme()` and `themes`.

## Content Width (Issue #53)

- Settings, Reminders and Insights share `.settings-page`, whose width is the `--content-width` token in `styles/tokens.css`: 60vw up to 960px, never narrower than 640px (or the full width of a smaller screen), so phones are unchanged
- The Login, Register, Forgot password and Reset password cards share `AuthPages.module.css` and are capped by `--auth-card-max-width` (560px) and centred; at 360px and below they stay edge to edge
- Change a width in the token, not per page

## Settings Page Behavior

The Settings page is now a real settings surface, not a stub.

Appearance section (Issues #82, #83):
- A "Theme" radio group (System, Light Monochrome, Dark Monochrome). System shows the device's current light/dark setting
- A separate "Time-based theme" switch, off by default. While on, it overrides the Theme choice, which is kept for when it is turned off
- A schedule list shows the four palettes and their hours; a status line states which theme is active and why
- Home page palette dots are a session-only preview and do not change what is saved

Time zone section (Issue #41, `components/settings/TimeZoneSetting.tsx`):
- A labelled `<select>` ("Time zone for task times") whose options come from the runtime's own zone data (`Intl.supportedValuesOf`), grouped by region, plus a first option "Use this device (<zone>)" that saves no choice. A saved or device zone the runtime does not list (for example `UTC`, or an alias) is still offered so the control can always show it
- Shows the effective zone and where it comes from ("your saved preference" or "this device, not saved"); an unsaved selection is marked "Unsaved change: not applied until you save." and changes nothing until saved
- Loads the server's value on mount (so a change made on another device is picked up), with a loading state; if the server cannot be reached it says so and keeps the last known value
- Save is a normal button; saving disables the control, shows "Saving…", and only a server-confirmed value is applied. A failed save shows an alert, keeps the previous saved value and keeps the user's selection so they can retry. A save that finishes after the user signed out is ignored
- Preference changes need a connection: they are not queued for the offline sync

Account section:
- Displays user name and email from the auth store
- Includes a Change password form (current, new, confirm; Issue #46, section "Changing the Password While Signed In"). It used to be a button to `/forgot-password`, which redirects a signed-in user to the dashboard, so it did nothing useful

## Dashboard and Growth Tree UX

The dashboard includes:
- task list and filters
- bulk actions
- smart sections
- create/edit task forms
- a floating orb tied to the Growth Tree
- a growth sheet on mobile
- a desktop tooltip fallback for the orb

Important orb behavior:
- The orb tap handler only opens the Growth Tree sheet on mobile
- Desktop tap behavior falls back to tooltip interaction to avoid scroll-lock issues
- Orb data is derived from tree state so the display reflects live XP/progress/stage data

### Growth Tree storage contract (user-scoped, Issue #30)

Client Growth Tree persistence (`growth/treeStorage.ts`) is strictly per-user:

- Identity: `useAuthStore.getState().user.id`. It comes from the same login response as the token the API client sends, so the server updates the same user the client keys locally.
- IndexedDB key: `growth_tree:<userId>` (via `offlineDb`; no new store or DB version).
- In-memory cache records its owner. `getTreeState()` never returns another user's cache (returns initial state instead); `applyServerGrowth()` throws `TreeIdentityError` unless `initTreeStorage()` has completed for the current user.
- `initTreeStorage()` throws `TreeIdentityError` when no user is authenticated, and discards its result (no cache write, no IndexedDB write) if the authenticated user changes while it is awaiting local or server state. Callers must handle the rejection (`useDashboardGrowth` and `InsightsPage` both do: log and show no tree).
- Since Issue #24 there is NO merge: the server tree is adopted as is, and the stored copy is only an offline display fallback (see "Growth Tree integrity model" below). The old "higher XP wins" merge and every client push to `/api/tree` were removed.
- `clearAuth()` deliberately does not clear Growth Tree state. Owner-scoped keys and cache already prevent cross-user reads. Consequence: a user's tree record remains in that browser's IndexedDB until they log in again or `clearTreeState()` is called.

Legacy unscoped data decision: the old global IndexedDB key `growth_tree` and localStorage key `halotask:growth_tree` recorded no owner, so they are never read or migrated to whichever user logs in next. `initTreeStorage()` deletes both. The server tree is the recovery path for the real owner; progress that was never successfully synchronized under the old code is lost.

### Growth Tree integrity model (server-authoritative, Issue #24)

XP and the awarded-task ledger are created **only by the server**. The client cannot write reward state.

| Field | Authority |
| --- | --- |
| `xp`, `awardedTaskIds` | Server only. Changed solely by `utils/treeAward.ts` when a task is completed; append-only ledger. |
| `activeDays` | Server only. The retained award-day history (UTC days, one per day; Issue #16 AC8). **Canonical** for the streak and last-active date; written only by the atomic award (and the one-time adoption below). |
| `streakDays`, `lastActiveDate` | A materialised copy of the fold of `activeDays` (`utils/treeRules.ts`, the existing UTC rule). Written by the award's step 2; may be validated and repaired from the history at any time. |
| `leaves`, `stage`, `health` | Derived: leaves = floor(xp / 20), stage thresholds 0/20/60/120/250, health from streak + date. Stored values are only a cache; every read recomputes them. |
| `lastCalculatedAt` | Server-stamped. |

**Award triggers.** `PUT /api/tasks/:id` on an incomplete -> complete transition, and `POST /api/tasks` when the task is created already `completed:true` (an offline create-then-complete arrives this way). Both return an additive `growth` block: `{ taskId, awarded, xpGained, reason?, treeState }` (`treeState` = the tree without the ledger). No other request changes XP. `XP_PER_COMPLETION = 10`; there is deliberately no daily cap, rate limiter or anti-cheat layer.

**Award day (Issue #24, G1).** The UTC day an award is recorded under (`activeDays`, and so the streak and health) is the day the user acted, not the day the server heard about it, but only inside a small window. `awardDayFor(completedAt, now)` in `utils/treeRules.ts` is the one rule; `completedAt` is the instant of the completion event the server has ALREADY validated and accepted on `PUT /api/tasks/:id` or `POST /api/tasks` (no other input is read):

| Event | Award day |
| --- | --- |
| no accepted completion event (a legacy client) | today (the server's UTC day), as before |
| event day from 7 days before today up to today | the event's own UTC day |
| event day in the future (clock skew; the history window allows 5 minutes) | today, never a future day |
| event day more than 7 UTC days before today | today: the completion is too old to claim its own day |

Days are whole UTC calendar days (the unit the streak already uses); exactly 7 days before today is inside the window, 8 is not. `GROWTH_AWARD_BACKDATE_DAYS = 7` is deliberately **not** the CompletionRecord window (90 days back): history may keep an old completion exactly, whereas here the timestamp is a client-influenced input to progression, so it gets much less authority. A completion outside the Growth Tree window is still a valid history record; it just counts for today. Example: tasks completed offline on Monday and Tuesday and on Wednesday, all delivered on Wednesday, give `activeDays` Monday, Tuesday, Wednesday and a streak of 3 (before this change: Wednesday only, streak 1). The streak is a pure fold of the SET of days, so the order in which days arrive does not matter (Wednesday first, then Monday and Tuesday, gives the same streak). Only the day changes: XP (+10), the ledger (`awardedTaskIds`, idempotent by task id), the caps (`ledger_full`, `history_full`, `xp_ceiling`) and the refusal rules are exactly as below, and the day chosen is the one the capacity checks and the legacy-adoption reservation use. A retry or re-completion of an already-awarded task never adds a day, whatever timestamp it carries. A backdated day claimed for a task the server has validated is the most a client can influence; a client still cannot create XP, tasks it does not own, or days outside the window.

**Atomic award** (`awardTaskCompletion`). Step 1 is one conditional update on the user document:

```
filter  { _id, 'treeState.awardedTaskIds': { $ne: taskId },
          'treeState.awardedTaskIds.19999': { $exists: false },      // ledger not full
          'treeState.xp': { $gte: 0, $lte: MAX_SAFE_INTEGER - 10 }, // xp is a usable number
          'treeState.activeDays': { $type: 'array' },                // history adopted ...
          $or: [ { 'treeState.activeDays': <award day> },            // ... and the award day already in it,
                 { 'treeState.activeDays.19999': { $exists: false } } ] } // or room for it
update  { $inc: { 'treeState.xp': 10 },
          $push: { 'treeState.awardedTaskIds': taskId },
          $addToSet: { 'treeState.activeDays': <award UTC day> } }   // retained history (below)
```

A single-document update is atomic, so of any number of concurrent requests for one task exactly one matches; different tasks each `$inc` atomically and none is lost. XP, the ledger entry and the award day change together or not at all. Only simple operators are used (no pipeline), so no MongoDB/Atlas version feature is required. Step 2 writes streak/date/derived values with a compare-and-set pinned to the xp, streakDays and lastActiveDate it observed. `activeDays` is deliberately not part of the pin: days are only ever added together with an xp `$inc`, so the pin on xp already fails if a day was added after the read. On a lost race it re-reads and recomputes (up to 5 attempts); the result is the same for everyone because it is a pure function of the history.

**Retained award-day history (`treeState.activeDays`, Issue #16 AC8).** Server-internal: never returned by any endpoint and not client-writable. It is the SET of UTC days (`YYYY-MM-DD`, one entry per distinct day) on which at least one award was recorded, added with `$addToSet` in the same atomic update as the XP and the ledger entry, so "an award happened on this day" cannot be separated from the award itself. It carries no XP. It is the canonical source of the streak: `replayAwardDays(0, null, activeDays)` is THE recalculation, and the stored `streakDays`/`lastActiveDate` are a materialised copy of it. A copy that differs from the fold (`needsReconcile`) means "an award is recorded whose copy never landed" (or the copy was damaged); it is visible in the data itself, not only in a request that may have died. Example: derived writes fail on Monday and Tuesday and succeed on Wednesday: both days are in the history, so a streak of 0 becomes 2 (last active Tuesday) on a reconciling retry, or 3 (last active Wednesday) when Wednesday's own award is the one that reconciles; a skipped day still resets the streak to 1. XP and task-award de-duplication keep their own authority (the atomic award and the ledger); the history never changes either.

**Bound and cap policy.** At most `ACTIVE_DAYS_MAX = 20,000` days (one per calendar day: about 55 years, roughly 220 KB). The history is never truncated. A NEW day that would not fit is refused with `reason:'history_full'` (nothing changes), exactly like a full ledger; an award on a day the history already holds is still accepted. This is what keeps a strict reconstruction honest: the history either holds every recorded day or the award is refused, it never silently forgets one.

**Adoption (legacy trees and the old recovery marker).** A tree stored before this change has no `activeDays` (the field has no default, so absent means "not adopted"). Before its first award, or when a retry finds a stale legacy marker, the award adopts the history in ONE write pinned to the xp, streakDays and lastActiveDate it read: `activeDays` becomes the days IMPLIED by the stored fold plus every valid day left in the old `pendingDerivedDays` marker, and the marker is removed in the same write. What is inferred is only what the stored fold defensibly expresses: a streak of N ending on D is N consecutive days ending on D; D one day ahead of today (clock skew) counts as today, as `nextStreak` does; **a streak of 0 or less, a missing or invalid last-active date, or a last-active date two or more days ahead of today implies NO days** (no streak is fabricated; the award then starts a streak of 1 on its own day). The COMPLETE set (implied days, marker days, and the day being awarded) is validated before anything is written: it is never clamped, and if it would exceed `ACTIVE_DAYS_MAX` (including a stored streak larger than the cap) the award is refused with `history_full` and the legacy record is left untouched. **Activity before the first recorded day is not recoverable and is not claimed to be.** Until a legacy tree adopts, reads fall back to its stored fold plus any marker day, in memory. A forged legacy streak that fits under the cap cannot be told from a real one.

**Stored-history integrity.** Before any write, and again whenever an award misses, the stored `activeDays` is validated (`validateActiveDays`): it must be absent (legacy) or an array of at most `ACTIVE_DAYS_MAX` distinct, valid `YYYY-MM-DD` strings. Anything else (not an array, over the cap, an invalid date or non-string entry, a duplicate) is malformed: the canonical history is NEVER rewritten, the award ends in `TreeAwardError('conflict')` (HTTP 500) and nothing changes, including an already-awarded retry. The check costs one lean read of `treeState.activeDays` per award.

**Failure and retry semantics**
- PUT, award not recorded (step 1 failed): 500, the task is untouched; a retry sees the same transition and awards once.
- PUT, award recorded but step 2 not persisted (database error or 5 lost compare-and-sets): the call throws `derived_unpersisted` and the request is a 500 with the task untouched. It never reports an unpersisted projection as the tree. XP, ledger and the recorded award day are durable. The retry finds the id in the ledger (no second award), sees that the stored copy no longer matches the history, rewrites it from the recorded award days, completes the task, and answers `growth: { awarded:false, reason:'already_awarded', treeState: <persisted> }`.
- PUT, award succeeds but the task write fails: 500; the retry completes the task and awards nothing more.
- POST, award not recorded: the just-created task is deleted again and the request fails (500), so a retry creates and awards once. If that cleanup also fails it is logged and the request still fails; a completed task without an award then remains (accepted, rare, visible in the log).
- POST, award recorded but step 2 not persisted: the task and its XP are KEPT (deleting the task would orphan the XP and a retry would create a second task and award again). The 201 carries `growth` read back from storage (`awarded:true`, streak not yet advanced; never projected), or no `growth` if even that read fails. The next award folds the whole history (the earlier day and today), so no streak day is lost, even when several days in a row are unreconciled.
- Retries, duplicates, concurrent requests and uncomplete -> re-complete never award twice (the ledger is keyed by task id, not by task state). An already-awarded retry whose stored copy already matches the history writes nothing, so re-completing an old task can never keep a streak alive.
- A task is looked up with `{_id, userId}` before awarding, so only the caller's own tasks can be awarded. Deleting a task never removes awarded XP.

**Bounds.** The ledger holds at most `AWARDED_TASK_IDS_MAX = 20,000` ids of at most 64 characters each. A full ledger refuses further awards (`reason:'ledger_full'`); it is never truncated. The award-day history is bounded and refused the same way (`reason:'history_full'`, see above). XP is capped at `Number.MAX_SAFE_INTEGER - 10` (`reason:'xp_ceiling'`).

**Legacy data and repairs: what is persisted and what is response-only.** Existing XP is preserved as the baseline and is never clamped against ledger length (XP can legitimately belong to since-deleted tasks). Stored values that are structurally impossible are handled as follows (`normalizeTreeState` is the single definition of "repaired"):

| Where | What happens | Written to the database? |
| --- | --- | --- |
| `GET /api/tree`, `PATCH /api/tree` `{}` | Response is normalised: non-finite, negative, non-number xp/streak become 0; fractions floored; unsafe integers capped at `MAX_SAFE_INTEGER`; junk `lastActiveDate` becomes null; leaves/stage/health recomputed; implausible ledger entries left out of the response. | **No.** Reads never write (no race, no write amplification). The recompute is deterministic, so it needs no persistence to stay correct. Stored `leaves`/`stage`/`health` may therefore be stale in the database; nothing reads them. |
| Award step 1, usable-xp guard fails (xp missing, Infinity, NaN, negative, string) | xp is set to the repaired value, then the award is retried. | **Yes**, as one update pinned to the exact stored xp it saw, so a concurrent change is never overwritten. Valid xp is never reduced. |
| Award step 2 (and reconcile) | streakDays, lastActiveDate, health, leaves, stage, lastCalculatedAt are written from the normalised state; a fractional xp is floored in the same write; the copy is rewritten from the fold of `activeDays`. | **Yes**, one compare-and-set pinned to xp, streakDays and lastActiveDate. |
| Award step 1, history not adopted yet (no `activeDays` array) | `activeDays` is set from the implied streak days and any legacy marker days; the marker is removed; then the award is retried. | **Yes**, as one update pinned to the xp, streakDays and lastActiveDate it saw. |
| Awarded-task ledger | Never rewritten, filtered or truncated in storage: only appended to. Implausible entries stay stored (they only occupy ledger space, which counts toward the 20,000 bound). | **No** (append only). |

So a damaged tree is shown repaired immediately and is repaired in storage the first time its owner earns an award.

**`PATCH /api/tree`** no longer changes anything. A body containing any of `xp, leaves, streakDays, lastActiveDate, health, stage, lastCalculatedAt, awardedTaskIds` is refused with `400 { code: 'TREE_FIELD_NOT_WRITABLE', fields }`; a non-object body keeps its 400; `{}` is a no-op returning the server tree. `GET /api/tree` keeps its response shape and returns the normalised tree.

**Client behaviour.** `initTreeStorage()` adopts the server tree (the stored IndexedDB copy is used only if the server is unreachable, and is never pushed). `applyServerGrowth(growth)` adopts the tree from a task response and ignores a response with lower XP than the cache (bulk requests can finish out of order). Online completions show the server's `growth`; offline completions show a +10 **preview in React state only** (never stored or sent), which the server's answer replaces after the queued request is replayed (`processSyncQueue({ onGrowth })`). Local `local-...` ids are never awarded locally, so they cannot double-count. `treeService` has no write method. `growth/treeLogic.ts` is now display/preview logic; its constants are pinned against the server copy by `growth/treeRules.parity.test.ts`.

**Known limitations.** There is no daily reward cap and no rate limit on task routes: a client may legitimately create many tasks and complete them, each new task id earns +10 (a product decision, not an integrity hole; the 20,000-id ledger bounds one account). A completion of an orphaned task (created offline, completed and deleted before it ever synced) reaches the server only as a standalone `POST /api/completion-events`, which records history but never awards Growth Tree progression, so it earns no XP. An offline preview is not persisted: reloading while offline shows the last server-confirmed tree until the queue syncs. `GET /api/tree` still returns the whole ledger (up to roughly 0.5 MB at the cap). Streak/health reset rules are defined in "Growth Tree reset and recovery rules (Issue #16)" below.

### Growth Tree reset and recovery rules (Issue #16)

**One authority.** `halotasks-server/src/utils/treeRules.ts` (`deriveTreeStatus`, `nextStreak`, `replayAwardDays`, `effectiveFold`, `needsReconcile`, `presentTreeState`) defines every rule below. The client keeps a non-authoritative copy in `growth/treeLogic.ts` only to label the cached tree and preview an offline completion; `halotasks-server/tests/treeRules.test.ts` and `halotasks-client/src/growth/treeRules.parity.test.ts` hold the same case table (`STATUS_CASES`, kept byte-identical) so the copies cannot drift silently.

**Day rule.** The calendar day is the UTC date (`YYYY-MM-DD`). `gap` = whole UTC days from `lastActiveDate` (the last day an award was recorded) to today. Statuses are exclusive and evaluated in the order of the table: the missed-day thresholds (`dead`, `wilting`) come before the legacy zero-streak check, so a zero-streak record that is 2 or 3+ days old is `wilting` / `dead` like any other idle tree.

| status | condition | effective streak | health |
| --- | --- | --- | --- |
| `unstarted` | no last-active date and xp = 0 | 0 | dead |
| `unrecorded` | no last-active date but xp > 0 | 0 | dead |
| `dead` | gap >= 3 (two or more missed days) | 0 | dead |
| `wilting` | gap = 2 (one missed day) | 0 | wilting |
| `unrecorded` | gap <= 1 but a stored streak of 0 (legacy data that looks current but has no streak) | 0 | dead |
| `at_risk` | gap = 1 (completed yesterday, today still open) | stored streak | healthy |
| `active` | gap <= 0 (completed today; a future date from clock skew counts too) | stored streak | healthy |

**Recovery.** One award on any day sets the last-active date to that day, so the very next derivation is `active` / healthy. The award continues the stored streak only when gap = 1 and otherwise restarts it at 1 (`nextStreak`, unchanged). **XP, leaves, stage and the ledger never decrease**; idleness only changes the streak and health. Un-completing a task changes none of this.

**API.** `GET /api/tree` (and `PATCH /api/tree` with `{}`, and every award/`growth` response) returns the EFFECTIVE `streakDays` and `health` for the request's UTC day, plus additive `status` and `daysSinceActive` (null before the first completion). Reads never write: the stored copy (`streakDays`, `lastActiveDate`) keeps its value until the next award or retry. The effective state is folded from the retained history in memory (`effectiveFold`), so a completion whose derived write failed is shown as a restored tree by the award fallback response and by GET, while storage keeps the stale copy until a retry or the next award repairs it. A legacy tree that has not adopted yet is shown from its stored fold plus any marker day. A recorded award for today is never dropped when the stored last-active date lies in the future (clock skew): `nextStreak` moves that date back to the award day, and the read shows exactly that.

**Recalculation (Issue #16 AC8: "Recalculating state produces the same result from the same completion history.") — RESOLVED: retained-history reconstruction.** Decision: `activeDays` is the canonical source for activity-derived Growth Tree state. The stored derived fields are materialised projections that may be validated and repaired. Reads remain write-free. XP and task-award de-duplication retain their separate authority (the atomic award and the ledger). Historical activity before reliable day-history capture is not guaranteed to be reconstructable.

What this means in practice: (1) the streak and last-active date are a pure function of the retained history, `replayAwardDays(0, null, activeDays)`, and the same set of days gives the same result whatever order, repetition, retry or concurrency produced them (property-tested against day-by-day `nextStreak`, and against random mixes of days, failed derived writes, retries and concurrent awards); (2) after any failure the copy can be recomputed from the history, and a wrong copy (even one with too HIGH a streak) is corrected, not trusted; (3) a read never writes; (4) the history is bounded and never truncated: when it is full a new day is refused (`history_full`). What it does NOT mean: no backfill of days before this change (a legacy tree adopts only the days its stored streak implies), no reconstruction from task data (tasks carry no award days, and deleting a task never removes XP), and no change to XP, the ledger or the +10 rule.

**UI copy** (`TREE_STATUS_COPY`; never implies XP or stage is lost): unstarted "Complete your first task to plant a seed."; active "You grew your tree today. Come back tomorrow to keep the streak going."; at_risk "Complete a task today to keep your streak going."; wilting "You missed a day, so the streak reset and the tree is wilting. Your XP and stage are safe. Complete a task to restore it."; dead "It has been a few days, so the streak reset. Your XP, leaves and stage are safe. Complete a task to bring your tree back."; unrecorded "Complete a task to start a new streak. Your XP and stage are safe."

**Known limitation: UTC days.** Days are UTC, not the user's local day. For a user in IST (UTC+05:30) the UTC day changes at 05:30 local, so completions at 00:30 and 06:00 IST on the same local date fall on two different UTC days, and a late-night completion can count toward the previous or next local day. Moving to local days would need a stored timezone and is out of scope here.

## Offline Architecture

The app is built to tolerate network interruption.

Core offline pieces:
- `offline/cache.ts` - cached auth/task data helpers
- `offline/db.ts` - IndexedDB wrapper
- `offline/network.ts` - network helpers
- `offline/syncQueue.ts` - queued write actions, one queue per account (`sync_queue:<userId>`)
- `offline/queueProcessor.ts` - replay and retry logic

Important offline behavior:
- Tasks can be cached and replayed later
- Write actions are queued when offline, in the signed-in account's own queue; a queue is only ever processed while its owner is the signed-in account
- The queue is processed when connectivity returns
- Deletions were hardened so the UI is only mutated after queueing succeeds
- Permanent queue failures should not be retried forever

## Auth Architecture

Auth is handled with:
- `store/authStore.ts`
- `services/api.ts`
- `utils/authSession.ts`

Important auth behaviors:
- Token key is shared through `TOKEN_KEY`
- Tokens are validated on startup
- Expired tokens are cleared early
- API requests use a timeout
- A global 401 response interceptor clears auth and redirects to login, but only when the failed request was issued by the session that is still in place (Issue #34): each request is stamped with the auth store's in-memory `sessionGeneration` (bumped by every login and logout, never persisted) and must also still carry the credential in use, so a late 401 for a previous session, even one that re-logged in with an identical token, is ignored
- A 401 is not a reason to discard queued offline work: `offline/queueProcessor.ts` stops at the first 401 and keeps that entry and every entry after it, in the owning account's own queue (see "Session Invalidation"); other permanent 4xx still discard the one entry
- `ProtectedRoute` is the main guard for authenticated views

### Returning after sign-in

- **What returns.** When `ProtectedRoute` sends a visitor to `/login` it saves the page's path, query and fragment in router state (`{ from }`). After sign-in they go back there. `AuthEntryRoute` has to honour this itself: once the session is stored, its redirect wins over the sign-in page's own `navigate`. Before this fix every sign-in ended at `/dashboard`.
- **Allow-list.** `launch/returnPath.ts` treats the saved value as untrusted. It must start with `/`, resolve to the app's own origin, and have a pathname (after URL normalisation, trailing slashes ignored, case-sensitive) of `/dashboard`, `/dashboard/insights`, `/dashboard/reminders`, `/dashboard/settings` or `/onboarding`. The result is rebuilt from the parsed parts; anything else becomes `/dashboard`. A query or fragment on an allowed page is kept as it is. **A new protected page that should be returned to must be added to this list.**
- **Not after a session ends on an open page.** When a session ends while a protected page is open (sign out, a rejected token, token expiry, which leaves the token in the store, or sign out from the waiting room), `ProtectedRoute` saves nothing, so the next account to sign in is not sent to the previous account's page. A rejected request also reloads the page (`services/api.ts`), which drops router state. Someone who arrives with an already unusable token and has seen nothing protected keeps their destination.
- **Deferred on purpose.** Registration ignores the saved destination (it goes to onboarding, or the dashboard if onboarding is done), and the sign-in page's "Create one free" and "Forgot password?" links do not carry it. Tests pin both; how a destination survives account creation is decided with invitations (P4b).
- **Not covered.** The saved destination is not tied to an account, and the rule above only covers what the open guard has seen. So the next account to sign in can still be sent to a page the previous one used, in three cases, each of which looks like a new signed-out visit: (1) the browser's Back button after a sign-out; (2) reloading a tab after the stored session was removed, for example by signing out in another tab; (3) opening or restoring a tab after its stored token has expired (startup removes it). Only the allow-listed address (with its query and fragment) carries over; the page shows the signed-in account's own data. Closing this would mean remembering which account left and dropping the destination for a different one; that is not done. Revisit it before an address on the list can carry anything private.

Auth store data:
- `token`
- `user` (`id`, `name`, `email`, and `timeZone` when the account has a saved time zone; see "Time Zone Preference")
- `setAuth()`
- `clearAuth()`
- `setUserTimeZone()` (records a server-confirmed zone in the store, localStorage and the offline cache; it is not a new session, so `sessionGeneration` does not change)

## Task and Growth Data

Task-related modules:
- `types/task.ts`
- `services/taskService.ts`
- `hooks/useDashboardTasks.ts`
- `hooks/useTaskFilters.ts`
- `hooks/useTaskSorting.ts`
- `hooks/useTaskSelection.ts`
- `hooks/useTagSuggestions.ts`
- `hooks/useDashboardSync.ts`

Growth-related modules:
- `growth/treeLogic.ts`
- `growth/treeStorage.ts`
- `growth/treeTypes.ts`
- `hooks/useDashboardGrowth.ts`

Reminder-related modules:
- `reminders/deadlineLogic.ts`
- `reminders/notification.ts`
- `reminders/permissions.ts`
- `reminders/scheduler.ts`
- `reminders/settings.ts`

## Task API Contract (Backend)

`GET /api/tasks` is paginated (added when task-controller input validation was
hardened):
- Query params: `page` (1-indexed, default `1`) and `limit` (default `200`,
  hard-capped at `200` regardless of what's requested — this is the bounded
  maximum, not just a suggestion).
- Response adds `page`, `limit`, `total`, `hasMore` alongside the existing
  `tasks` array — additive, so a client that only reads `{ tasks }` still
  works. The frontend's `taskService.getTasks()` (in
  `halotasks-client/src/services/taskService.ts`) transparently loops pages
  until `hasMore` is false and combines the results, so no caller anywhere
  in the app needs to know pagination exists, and a user with more than 200
  tasks is never silently truncated.
- `page`/`limit` values that aren't positive integers are rejected with 400
  rather than silently defaulted.

`PUT /api/tasks/:id` and `DELETE /api/tasks/:id` validate `:id` as a Mongo
ObjectId before querying — a malformed id now returns 400, not a 500 from an
unhandled Mongoose CastError.

Task body validation (`title`, `description`, `tags`, `priority`,
`dueDate`, `estimatedMinutes`) is centralized in
`halotasks-server/src/utils/taskValidators.ts` and applied identically on
create and update, so an empty/whitespace title (or an invalid due date, or
an out-of-range value) is rejected the same way regardless of which
endpoint is called. See `docs/logs.md` for the full list of limits (title,
description, tag length/count, estimated-minutes range).

## Subtasks (Issue #15, phase 1: server contract)

A task can carry a small checklist. Phase 1 is the server contract only: nothing in the client reads or sends `subtasks` yet (that is phases 2 and 3), and an existing client is unaffected because the change is additive.

- **Shape:** `subtasks: [{ id, title, completed }]` stored on the task document, default `[]`. Items have no `_id` of their own; the client-made `id` is the identity. A task stored before the field existed has no `subtasks` key and reads as `[]` (schema default); it is not rewritten until someone sends a checklist.
- **Validation (`parseSubtasks` in `utils/taskValidators.ts`, used by create and update):** at most 20 entries (`MAX_SUBTASKS`); each entry an object with `id` matching `^[A-Za-z0-9_-]{1,64}$`, `title` a string of 1-200 characters after trimming, and `completed` a boolean; ids unique within the task, checked on the ids exactly as stored (case-sensitive). It is strict: malformed input is a `400 { message }` that names the entry (for example `subtasks[2].id is already used by another subtask`), never repaired. The server never invents an id, so a client's ids stay stable across edits, syncs and the offline local-id remapping. The only changes made to valid input are trimming a title and dropping keys that are not part of a subtask. `null` clears; `''` and every other non-array is rejected.
- **Semantics:** the list is REPLACED whole by a single `$set`, like `tags`. `subtasks: []` or `null` stores `[]` (never an `$unset`). A request that does not send the key leaves the stored list alone, so an older client can never clear subtasks by accident (route tests cover title, completion, tags, due-date and empty-body updates, and the stored document is checked, not a mock). A rejected request writes nothing, including when a valid title is sent next to an invalid checklist.
- **Parent and subtasks are independent.** Completing every subtask does not complete the parent, and completing the parent does not change any subtask. Growth XP is awarded only by the parent's own incomplete-to-complete transition in the task controller; no subtask edit reaches the award (route tests count the award writes: zero for subtask-only updates, and exactly the normal amount for completing the parent once, with no repeat on re-complete or uncomplete).
- **Model second line:** `Task.model.ts` has a subdocument schema (`_id: false`, same id pattern and title limits) and an array validator for the cap of 20, so a direct Mongoose write that skips the API is refused too (also with `runValidators`, before anything is sent to MongoDB).
- **Known limitation: last writer wins, online as well as offline.** The whole list is replaced, so a client holding an older copy of a task can overwrite a newer checklist even while online (exactly as it can for `tags`, the title and every other field). The single `$set` makes the replacement atomic (a reader never sees a half-written list, and two racing writers leave exactly one of the two lists), but it does NOT prevent a lost update. Stable ids keep a later per-item merge possible without a data migration. No version check or merge was added.
- **Verified / not verified:** validator unit tests, route tests against the real app and controller with an in-memory double, and model tests with a stubbed driver all run and pass. `tests/taskSubtasks.realmongo.test.ts` (raw stored shape, a legacy document, whole-list replacement under concurrent writers, untouched documents after refused writes) was written but NOT executed in the sandbox, because MongoDB cannot be downloaded there; run it locally.

## Subtasks (Issue #15, phase 2: client data layer)

Phase 2 teaches the client's data layer about the server's checklist. There is still no UI: nothing renders, edits or creates subtasks yet (phase 3), so no user-visible behavior changes.

- **Types and helpers.** `Subtask` and an optional `subtasks` on `Task` and `TaskCreatePayload` (so also on updates) in `types/task.ts`. `utils/subtasks.ts` is the one place that knows how to read and change a checklist: `getSubtasks` (a missing or non-array value, such as a task cached before the field existed, is `[]`), `subtaskProgress` (done and total, derived, never stored), `normalizeSubtasks` + `validateSubtasks` for the future save path (trim, drop blank or malformed entries, keep ids exactly, never generate or repair an id, then refuse more than 20, duplicate ids or titles over 200 characters), `withSubtaskCompleted`, `newSubtaskId` (same source as the sync queue's ids) and `subtaskCopyLines`.
- **`toggleSubtask(taskId, subtaskId)`** (in `useDashboardTasks`). One local-first commit (see "Local-First Task Mutations (Issue #57)"): inside the transaction it reads the STORED task, flips that one subtask and queues the WHOLE next list as `{ subtasks }` only: it never sends `completed`, so it cannot complete the parent or award XP. An unknown task or subtask id does nothing (nothing is queued). Two taps in the same tick both apply, the second built on the stored result of the first. There is no hand-built rollback any more: a failed commit stores nothing and shows nothing. A server answer that is out of date by the time it arrives is not adopted (the processor's stale check, below).
- **Search and copy.** The existing search predicate also matches subtask TITLES (never ids or completion state). Copy-selected adds the trimmed description and one `  [x] title` / `  [ ] title` line per subtask; a task with neither copies exactly as before.
- **Offline layer unchanged and tested.** The queue's shallow per-task merge already replaces an array whole (like `tags`); tests pin that: a later list replaces an earlier one, other-field updates keep it, an update that omits the key never adds it, edits made while the task is still a queued create merge into that create, and ids survive the local-id remap and the cache round trip.
- **Still true:** whole-list last-writer-wins, online as well as offline (see phase 1). Creating, renaming and removing subtasks, the description fields, the card UI and accessibility are phase 3.
- **Verified / not verified:** helper, search, hook and offline-layer tests run with the HTTP service, IndexedDB and queue storage replaced by doubles; mutation checks were run three times, and each survivor led to a fix and a test. Not verified: a real browser, a real IndexedDB, real network ordering.

## Subtasks (Issue #15, phase 3: UI)

The checklist and the description are now visible and editable. No server change, and the offline queue is unchanged.

- **Forms.** The shared create/edit form (`TaskFormFields`) gains an optional **Description** textarea (2000 characters, the server's limit) and the **`SubtaskEditor`**. Both appear only when their handlers are passed, so a form without them renders exactly as before. The editor adds, renames and removes rows (at most 20: Add disables), gives a NEW row its id once with `newSubtaskId`, and never touches an existing row's id or completion state (completion is changed only by the card's checkbox). Enter inside a row never submits the surrounding form: it moves to the next row, or adds one after the last non-blank row.
- **What a save sends.** `prepareSubtasks` (`utils/subtasks.ts`) is the save gate and it REFUSES rather than repairs: an entry that is not a valid `{ id, title, completed }`, a duplicate id (checked on blank rows too), more than 20 entries or an over-long title is refused with a message. The only thing dropped is a well-formed row whose title is blank. On **create**, `description` and `subtasks` are sent only when filled in. On **edit**, they are sent ONLY when changed: the hook keeps a private deep copy of the description and checklist as the sheet opened, the form's list is compared with it by id, title, completion and order (after blank rows are dropped, so adding a blank row, or changing and restoring a list, is "no change"), and an unchanged list is omitted entirely. That is what stops an unrelated edit from overwriting a checkbox toggled elsewhere while the sheet was open. When the list IS changed, completion is taken from the latest task state, not from the stale form copy. If the user changed the list while someone else changed it too, the usual whole-list last-writer-wins applies (see phase 1).
- **A refused save has no side effects.** No request, no queue write, no optimistic change; the message shows in the form (an alert next to the editor), and everything the user typed stays.
- **Card.** The row is unchanged. A task with subtasks shows a `done/total` chip and a thin bar (`role="progressbar"` with now/min/max and a text value). A task with a description or subtasks gets a real `<button>` disclosure ("Show/Hide subtasks and description for "<title>"", `aria-expanded`, `aria-controls`), collapsed by default, with the expanded state kept only in the component (not persisted, not part of the task). The expanded `role="region"` is labelled by the task title and shows the description (line breaks kept) and one native checkbox with a visible label per subtask. A subtask click or key stops at its row, so it never toggles, selects or edits the parent. The main checkbox now also accepts Space (and prevents the page scroll), exactly once per press.
- **Mobile.** 44px touch targets for the disclosure and each subtask row, `min-width: 0` and `overflow-wrap: anywhere` on titles and descriptions.
- **Verified:** jsdom tests for the editor, forms, card, hook payloads and the lost-update cases, plus twelve mutation checks (all caught). A scripted real-Chromium pass against the Vite dev app with the API stubbed: real Enter and Space on the disclosure, a subtask checkbox and the main checkbox; the request bodies for subtask toggle, unrelated edit and changed list; creating from the mobile sheet; and screenshots at 360px and 1280px.
- **Not verified:** screen-reader output, a real phone, cross-tab behaviour, and anything against a real backend or MongoDB. The 360px sideways scroll found during this pass was a layout bug that existed before this phase; it is fixed separately (see "Dashboard grid columns" below).

## Dashboard grid columns (layout fix)

A grid column written as `1fr` is really `minmax(auto, 1fr)`: it cannot shrink below the minimum width of its widest content. Three places relied on it and let content push a column wider than its track:

- **Desktop sidebar.** The Task Panel is a 300px column, but the create form inside it (an implicit auto column, plus two-column rows of date, time and select inputs with their own minimum widths) grew to about 380px, so the panel spilled over the 16px gap and under the main column and the date inputs looked cut off. The sidebar, the create and edit form columns and the two-column field rows now use `minmax(0, 1fr)`, and inputs in those rows get `min-width: 0`. Measured in Chromium at 1615, 1280, 1024 and 800px: the panel stays exactly 300px wide and the gap to the main column stays 16px (`--space-4`).
- **Mobile page.** `.dashboard-page` and `.main-column` used a plain `1fr`, so the toolbar panel made the whole page about 16px wider than a 360px screen. Both now use `minmax(0, 1fr)`; there is no sideways scroll at 360px.

If more space is wanted between the columns, change the grid `gap` on `.dashboard-page` (one token, `--space-4`).

## Task grid, title reveal and one-line smart cards

- **Task grid.** `TaskList` renders `ul.task-list.task-grid`: `repeat(auto-fill, minmax(min(100%, 320px), 1fr))`, so every card in the list has the same width and the number of columns follows the available width (320px minimum per card, one column when narrower). Cards in a row are stretched to the same height. The inner `TaskCard` div no longer carries the `task-item` class, so the card is drawn once by the `li` instead of twice.
- **Long titles.** The title is cut with an ellipsis (`white-space: nowrap`, `text-overflow: ellipsis`, `min-width: 0` down the flex chain). Clicking the title, or a blank part of the card, shows the whole title (wrapped, `overflow-wrap: anywhere`) and clicking again cuts it. The title is a real `<button aria-expanded>`, so the keyboard (Enter, Space) and screen readers get the same behaviour. A click that starts on a button, input, link, label, checkbox or the details region does not toggle it. The details region is still labelled by the title element.
- **Smart sections.** Each card is one row (icon chip, label that ellipsizes, number on the right) with `min-height: 44px`, about 46px measured, instead of three stacked lines. The columns come from a container query on `.smart-sections-wrap` (1 column below 340px, 2 from 340px, 3 from 560px) so they follow the space the panel actually has, not the screen. The rules are scoped to `.smart-sections`, so the Insights page cards are unchanged. Markup change: a wrapper div around the section.
- **Summary moved (follow-up).** The smart sections no longer sit above the tasks. They render inside the search panel (`DashboardToolbar` `summary` slot, under the status row) and are collapsed by default: a `▼ Summary` button next to `▼ Filters` (`aria-expanded`, `aria-controls="summary-panel"`) mounts and unmounts them. The open/closed state is plain page state (`summaryExpanded`), not remembered across reloads. `DashboardContent` now only renders the task list.
- **Search panel at 320px.** The search box and the `+ New task` button stuck out of the panel because the panel grids used a plain `1fr` (see the layout-fix section). `.toolbar-panel`, `.toolbar-filters` and `.filters-block` now use `minmax(0, 1fr)`, the segment row and its action buttons wrap, and the collapsed filter row no longer leaves a blank strip at the bottom of the panel.
- **Not verified:** other browsers, widths below 320px, screen-reader output.

## Task card hierarchy (actions, selection, priority marker, floating buttons)

- **Icon actions.** Edit and Delete are 32px icon buttons (pencil, trash; inline SVG, `stroke: currentColor`) in a single row, neutral tertiary text colour at rest, theme primary (edit) or danger (delete) on hover. They keep their `aria-label`s ("Edit task: ...", "Delete task: ...") and get a `title` tooltip. A delete in flight shows "…" with `aria-busy`.
- **Expanded card.** While a card's details are open (`hasDetails && expanded`) the card content wraps: the actions leave the top-right column and become a full-width row along the bottom (right-aligned, with a thin divider above), so the description and subtasks use the whole card width. Collapsing restores the top-right layout. Measured in Chromium: the details column went from 279px to 371px at 1280 and from 134px to 226px at 360.
- **Selecting without a competing checkbox.** The select checkbox is hidden until something is selected. Right-click on a card selects it (the browser menu is suppressed on the card, but not on inputs or links); on touch a 500ms long-press does the same (cancelled by movement over 10px, the click that ends the press is swallowed; Android's own contextmenu after a long press is de-duplicated within 800ms). Once any task is selected every card shows its checkbox (`selectionMode`); deselecting the last one hides them again. The hidden checkbox stays in the DOM and tab order and reveals itself when it takes keyboard focus, so selection is possible without a mouse or touch. A selected card gets a primary-tinted border and background (`li.selected`). The title tap/click behaviour is unchanged.
- **Priority marker.** A short tab hanging from the card's top edge, inset from the corner (not a left border): colour from the priority tokens and length by priority (low 16px, medium 28px, high 44px) so it does not rely on colour alone. `TaskList` adds `priority-<level>` to each `li`; the marker is `.task-grid > .task-item::before`, so it only appears on the dashboard grid. The title is 18px (`--text-lg`) and bold. The earlier `--text-base` change never took effect: the global `.task-item strong` rule (14px) outranked the card's single-class rule, so the card now uses `.card .title` and `.card .titleOpen` (two classes) to win. Verified by computed style in Chromium (18px / 700).
- **Floating buttons.** The add (+) button and the growth orb sit at 50% opacity at rest and go fully opaque on hover, keyboard focus, press, and (orb) while its tooltip is open. On the Tasks page at 768px and wider the add button is hidden, because the Task Panel is already on screen; other pages keep it, and below 768px it is unchanged apart from the fade.
- **Not verified:** other browsers, real phones (touch was emulated with Chromium's touch events), screen readers, widths below 320px.

## App width and search-panel spacing

- **Width.** `--desktop-max-width` (tokens.css) is now 1920px (was 1280px). The shell, the bottom nav, and the add button and growth orb positions all derive from this one token, so the app fills the screen up to 1920px and is centred beyond it. Nothing else is hard-coded: the sidebar stays 300px, the main column takes the rest, and the task grid adds columns (2 at 1280px, 3 at 1615px, 4 at 1920px, 439 / 400 / 374px cards). Measured in Chromium at 1280, 1615, 1920, 2560 and 360px: equal card widths, no sideways scroll, and the floating buttons stay inside the shell edges.
- **Blank strip under the filter row.** Collapsed rows (advanced filters, the sync row) have no height but a grid `gap` still added space for them, and an empty status container added another. The search panel and filters block now space their children with `margin-top` (zeroed for the collapsed rows) and `.toolbar-status:empty` is hidden, so the panel is 17px under the filter row when collapsed (it was 53px). Negative margins do not work for this: they move the item, not the track.

## Subtasks (Issue #15, phase 4): offline verification and a sync-queue fix

- **Bug found and fixed: an edit queued while a sync was running was lost.** `processSyncQueue` read the queue, waited on the network entry by entry, then overwrote the queue with "what is left". Anything queued in that window (a new entry, or an edit merged into an entry already in flight, for example a checklist tick after the connection dropped mid-sync) was silently discarded. The processor now records what it did per entry and calls `settleSyncQueue` (syncQueue.ts), which re-reads the queue under the same lock as `enqueueSyncAction` and writes: untouched entries as they are now; a finished entry dropped, unless something was merged into it after it was read, in which case only that change stays, as an update to the task it landed on (a merge into an in-flight create becomes an update to the new server id); a permanently refused entry dropped as before; and, when a create was sent but removed from the queue meanwhile (the user deleted the task while it was being created), a delete for the new server task. This is a pre-existing sync bug, not specific to subtasks, found by the new ordering tests; checklist ticks were the most exposed case.
- **Old clients.** An update that never mentions `subtasks` leaves the stored checklist alone: proven by tests/taskSubtasks.test.ts and the real-MongoDB suite on the server, and by queueOrdering.test.ts on the client (the merged payload has no `subtasks` key and goes out without one). A title-only offline edit was also observed leaving the browser without a subtasks key.
- **Ordering.** One queue entry per task (later edits merge: last value of every field wins, subtasks replaced whole); different tasks go out in the order each was first queued; creates keep their order; an edit to a task whose create is still queued rides that create; a failed or unreached entry stays, in order. Covered by src/offline/queueOrdering.test.ts (17 tests, real queue and processor, IndexedDB replaced by a Map, HTTP service mocked).
- **Real browser IndexedDB (Chromium, scripted, API stubbed).** Offline create with subtasks, a subtask tick, a title-only edit and a tick on the unsynced task: the real `halotasks-offline` database held exactly the 3 expected entries, survived a reload with the server unreachable, and after "Retry Sync" the server received the create (both subtasks, tick merged), the rename without a subtasks key, and the checklist update; the queue ended empty and nothing was created twice. A real offline-to-online transition syncs by itself. The connection-drop scenario (edit made while a sync is running and the browser goes offline) fails on the original code (the edit never reaches the server) and passes with the fix.
- **Seen while testing, and what became of it (review follow-up).** (1) While online a subtask tick is sent straight to the API, not through the queue, so the lost-edit race needs the connection to drop or the direct request to fail; unchanged. (2) Two sync runs could start at once (React StrictMode runs the load effect twice in development, and a second tab or a retry can overlap too) and send the same create twice: a reload with a queued create produced two tasks on the server in Chromium. Fixed: `processSyncQueue` now serializes runs per account (a second caller waits, then runs against the settled queue) and, where the browser has Web Locks, also across tabs through a lock named `halotasks-sync:<userId>`. The Web Locks path is only checked against a stand-in lock manager, not a real second tab. A run is bounded by the API client's 60s request timeout, so a hung request cannot hold the lock forever. (3) The sync status row and Retry Sync sat inside the collapsed Filters panel. Fixed: `PendingSyncNotice` (always visible in the toolbar's status area) says how many changes are waiting and offers "Sync now" when online; the detailed row stays in Filters. (4) `aria-controls` on the details disclosure pointed at an element that is not rendered while collapsed. Fixed: it is set only while the region exists.
- **Reviewed and not changed: the 20-subtask cap and blank rows.** `prepareSubtasks` drops blank rows before enforcing the cap, as design decision D8 says ("blank titles are dropped only in the client form/save path; after normalization the client re-checks uniqueness and the 20 cap"). The editor disables Add at 20 rows, so a form can never hold more than 20 rows, blank or not, and the server (authoritative) refuses more than 20 stored subtasks.
- **Not verified:** other browsers, a real phone, a real server end to end with the offline client, the real-MongoDB suite (run by the owner).

## Task Start Time and Due Time (Issues #9, #10)

Both fields are optional and independent of the legacy `dueDate`.

| Field | Format | Meaning |
| --- | --- | --- |
| `dueDate` | `YYYY-MM-DD` (unchanged) | Stored as UTC midnight; the UTC date part is the calendar day the user picked. |
| `dueTime` | `"HH:mm"` (24h) | Wall-clock time on `dueDate`. Needs a `dueDate`. The deadline instant is derived in the user's effective time zone (Issue #41, see below) and never persisted. |
| `startTime` | ISO 8601 with `Z` or `±hh:mm` | An absolute instant. It has no date anchor, so a start time alone is valid. |

- Parsing is strict: Feb 30, `24:00`, zone-less datetimes and non-strings are 400.
- A `dueTime` with no `dueDate` (on create, or on update with no stored date) is 400.
- Update: `null` or `''` clears a field. Clearing `dueDate` also clears `dueTime`. Clearing the date while setting a time is 400.
- Setting `dueTime` alone relies on the stored date; if it is removed concurrently the update returns 409.
- A date-only task has no deadline instant (Issue #42): it is not read as UTC midnight and not turned into a local-midnight or end-of-day instant. Its reminders follow the calendar-day policy in "Date-only reminders (Issue #42)" below.
- Client logic lives in `halotasks-client/src/utils/deadline.ts` (sorting, overdue/today/upcoming, display). Reminders reuse the existing scheduler; the explicit-start window ends at the exact deadline, otherwise start + buffer.
- No migration: old documents simply lack the fields.
- Model invariant (Issues #10, #44): a task never persists a `dueTime` without a usable `dueDate` (a valid Date, or a string/number that parses to one), and clearing a due date clears the time. It is enforced in `Task.model.ts`, so every Mongoose write path goes through it, not only the controller, and it does not depend on Mongoose validation being switched on: documents (`create`/`save`/`insertOne`/`insertMany`/`Model.bulkSave`) are checked by a validate hook and a save hook (a loaded task whose date is cleared loses its time; any other time without a date is rejected, also with `validateModifiedOnly` and `validateBeforeSave: false`); raw inserts are checked on the document itself (`bulkWrite` `insertOne` and `replaceOne` including `{ skipValidation: true }`, `insertMany` including `{ lean: true }`); `findOneAndUpdate`/`updateOne`/`updateMany` and `bulkWrite` update ops go through `guardDeadlineUpdate`, which makes a lone `dueTime` conditional on the stored date (`dueDate: { $exists: true, $ne: null }` added to the filter, so the write matches nothing without a date and a concurrent removal cannot slip in), adds `$unset: { dueTime }` to any update that removes or nulls the date, and refuses a contradictory update, an upsert of a lone time, a pipeline update and `$setOnInsert`/`$rename`/`$min`/… on either field; `replaceOne`/`findOneAndReplace` are checked on the replacement. `save()` of a loaded task that is given a time while its date is untouched gets the same condition through `$where`, because `save()` otherwise writes `$set` filtered by `_id` only and checks the date in memory: if another writer removed the date after the load, the save matches nothing and rejects (`DocumentNotFoundError`, or `VersionError` when that save also bumps the version) and stores nothing. The task controller is the only production writer and keeps its own checks and its 409 (`TASK_DUE_DATE_REMOVED`, Issue #43). Deliberately NOT protected: any call that turns Mongoose middleware off (`{ middleware: false }` on `save`, `insertMany`, `bulkWrite` or a query, verified to skip every hook in Mongoose 9.4.1), the native driver (`Task.collection.*`, `Task.db`), shell/script writes, and data stored before the model existed; only a MongoDB collection validator (an ops migration, not done) could guard those. The format of `dueTime` itself is validated by the schema and the controller, so a write that disables validation is checked for the date/time pairing only.
- Offline 409 (Issue #43): when an update sets `dueTime` against the stored date and the date was removed first, the server answers `409 { message, code: "TASK_DUE_DATE_REMOVED" }`, in the same `{ message, code }` shape other endpoints use. The code is specific to that conflict: a task deleted in between, or a date that is back by the time the conflict is re-read, gets the plain `409 { message }`. The queue recovers only from a 409 whose body is an object with `code` strictly equal to that string and an edit that carries a `dueTime`; message text and payload shape are never used to decide. Recovery sends the edit once more with `dueTime: null`, adopts the server task and tells the user the due time was not kept: one extra request per run, never a loop; if that request fails transiently the original entry is kept. Every other 409 (no body, wrong or malformed code, create/delete) takes the normal path and is discarded as a permanent 4xx.
- Reminder identity: a task created offline keeps a client-only `clientKey` (its first `local-…` id) after sync, and the scheduler key and notification tag use `clientKey ?? _id`. This keeps an already-fired reminder from re-arming when the id changes. It holds within the persisted cache and the browser session; it does not cover another device, a cleared cache or a new session.
- "Start now" names a clock time only for a task with a `dueTime`; date-only tasks get the generic message.
- Known limits: browser reminders are client-side; email reminders are a separate server channel (see "Email Delivery (Issue #29)").

## Time Zone Preference (Issue #41)

A user can save an IANA time zone. It decides how a task's wall-clock time becomes an instant, and which calendar day "today" is for deadlines. The server only stores it; every interpretation happens on the client in one place (`utils/timeZone.ts`, used by `utils/deadline.ts`).

**Storage and API (server)**
- `User.timeZone`: optional string, no default, no migration. Absent means "no saved choice". The model validates it, so a direct Mongoose write cannot store a bad value either. It is not in the JWT (a claim would go stale on the first change; the token carries only `userId`, `email`, `name`, `tv`).
- `GET /api/user/preferences` -> `200 { timeZone: string | null }`; `PUT /api/user/preferences` with `{ timeZone: string | null }` -> `200 { timeZone }` as stored. Authenticated (`requireAuth`); the account is the one in the verified token, never a body or query field. No existing route fit (the auth routes are credential flows and there was no profile route), so this is the only new route. `PUT` is a single `$set` (or `$unset` for `null`) of `timeZone`, so no other field of the request or the account is written; the only other change is the `updatedAt` that the schema's `timestamps` bumps on every User update.
- Validation (`utils/timeZone.ts`): a string of at most 64 characters that looks like an IANA identifier (starts with a letter, so `+05:30`, `-08:00` and `UTC+05:30` never match) and that the runtime's `Intl` accepts. Intl alone is not enough: Node accepts fixed offsets. Anything else, including a missing field, `""`, a non-string, an unknown zone or an offset, is `400 { message }`. The field is required in a `PUT` so a request cannot silently do nothing.
- Login and register return `user.timeZone` (the saved value or `null`). An older server's response without the field is read as "no choice".

**Effective zone and fallback (client)**
- effective zone = the saved preference, else the device's zone (`Intl.DateTimeFormat().resolvedOptions().timeZone`), else `UTC`.
- The device zone is a fallback only. It is never sent to the server, never written to the store or `localStorage`, and never overwrites a saved value: sign-in, refresh and a new device all take the server's value (or "none"). A stored value the runtime does not recognise is treated as "none" rather than trusted.
- Hydration order: the auth store restores the stored user at startup and mirrors its `timeZone` into `utils/timeZone.ts` before the first render, so the first paint already uses the saved zone. Signing out or in as another account resets it; one account's zone never carries over to the next.

**Time model: what a zone change does**

| Value | What it is | When the zone changes |
| --- | --- | --- |
| `startTime` | An absolute instant (ISO with an explicit zone). | The instant never changes. Only its display and the `datetime-local` form value change: the same moment is shown as a different clock reading, possibly on a different date. |
| `dueDate` | A calendar day: the UTC date part of the stored value. | Never rewritten and never re-read through a zone. The same day in every zone. |
| `dueTime` | A wall-clock `HH:mm` on `dueDate`. | The text is unchanged. The zone turns the pair into an instant, so the deadline instant moves with the zone: 17:30 on 2026-10-20 is 12:00Z in `Asia/Kolkata` and 00:30Z on the 21st in `America/Los_Angeles`. A task that was due in an hour may be overdue, or days away, after the change. This is the chosen meaning ("my 17:30 is my 17:30 wherever I say I live"); changing the zone is not a travel-time conversion. |
| date-only (no `dueTime`) | A due day with no clock. | Not an exact deadline in any zone and never turned into a midnight instant. It is judged by day: overdue once the effective zone's today is after the due day, "today" on it. |

- "Today", "tomorrow", overdue and the Due Today / Overdue / Upcoming sections compare against the current calendar day in the effective zone (`getDueState`, `isPastDeadline`, `formatDueLabel`), not the device's. A timed task is overdue from its exact instant.
- Create and edit forms: the start-time input is read and written in the effective zone (`startInputToIso`, `isoToStartInput`), and the default due date for a new task is today in that zone. An untouched start time round-trips unchanged through an edit.
- Reminders use the same functions (`getExactDeadline`), so "due soon", "overdue", the smart-start window and the "start now" text agree with the card. The "start now" clock time is formatted in the effective zone. The reminder schedule identity (scheduler key and notification tag) of a task with a `dueTime` now includes the zone, so changing it re-arms that task's reminder; start-only and date-only tasks carry no zone in that identity and are not re-armed (a date-only task is re-evaluated by calendar day instead, see Issue #42 below).
- Sorting is by due day then clock reading and does not depend on the zone.
- Display text for a due day (`Due Oct 20`, copy-to-clipboard) is formatted from the stored day, so it can no longer show the previous day west of UTC.

**Daylight saving policy (deterministic, never the machine's)**
- A wall-clock time that does not exist (the hour skipped when clocks spring forward) resolves to the instant it has under the offset in force just before the change, i.e. one hour later, on the same date: 02:30 on 2026-03-08 in `America/Los_Angeles` is 03:30 PDT (10:30Z). It is never rejected and never moved to another day. The same rule applies to half-hour shifts (`Australia/Lord_Howe`).
- A wall-clock time that occurs twice (the hour repeated when clocks fall back) resolves to its first occurrence: 01:30 on 2026-11-01 in `America/Los_Angeles` is 01:30 PDT (08:30Z), not 01:30 PST. The stored clock text is not changed in either case; a start time that fell in the gap is stored as the resolved instant and reads back as the later clock time.
- Impossible dates and times (month 13, February 30, `24:00`) are refused, never rolled over.
- Implementation: only `Intl` (the runtime's time zone data); no fixed offsets, no zone table of our own, no new dependency.

## Date-only reminders (Issue #42)

A date-only task (a `dueDate` with no valid `dueTime`) is a calendar day, not an instant. Reminders now agree with the card (`getDueState`): the same day, in the same zone. `reminders/deadlineLogic.ts` (`getDateOnlyReminderPhase`) decides; `reminders/scheduler.ts` delivers. No new scheduler, setting or dependency, and nothing is written to the task.

| Question | Policy |
| --- | --- |
| Which zone decides the day? | The effective zone (saved preference, else the device's, else UTC), compared with the due day through `dateKeyInZone`. The due day is the UTC date part of `dueDate`, as before. |
| When is a reminder eligible? | **due-today** while today (in that zone) is the due day; **overdue** while today is the day after it. Never before the due day, never later than the day after. |
| At what time of day? | No time is invented. It goes out on the first scheduler poll inside its day that is not in quiet hours (on app open, or when quiet hours end; 07:00 by default). It reuses the existing toggles (`dueSoonEnabled` gates due-today, `overdueEnabled` gates overdue) and the existing `due-soon` / `overdue` types. Wording: "<title> is due today." and the unchanged "<title> is now overdue.". |
| Overdue? | From the start of the day after the due day in the effective zone, exactly as the card shows. The card stays overdue indefinitely; the notification is sent for that first day only. |
| The zone changes while pending? | The phase is re-read from the new zone at once (the reminders hook re-runs the scheduler on a zone change) and on every poll. `dueDate` is never rewritten. A zone change can never produce BOTH reminders for one due day: receipts do not include the zone; once "overdue" has been sent, "due today" is not sent afterwards; and "overdue" is not sent when the due-today reminder went out at an instant the current zone already reads as after the due day (the zone moved forward and the day "ended" at once; the user was just told). When the day simply passes, "due today" then "overdue" the next day is the normal sequence and both are sent, including after a zone change that did not make the day end early. |
| Polling, restarts, day boundaries? | A reminder is keyed `day:<type>:<task identity>:<due day>` and remembered in `localStorage` (`halotask_day_reminders`: the due day and the instant it was sent; pruned after 3 days), so repeated polls, an edit, a start time, a sync, the offline-to-server id change (`clientKey`) and an app restart cannot repeat it. |
| Offline, closed, or notifications blocked? | A reminder whose day window has passed is skipped, never replayed: a task that was due while the app was closed gets nothing two days later, and a task reconnecting on the day after gets one "overdue", not also "due today". |
| Delivery fails? | The receipt is written before delivery, so a reminder is never sent twice; if delivery then throws (some mobile browsers reject `new Notification`) or reports `false` (`sendReminderNotification`: permission not granted, no Notification API), the failure is counted and the receipt is withdrawn, so the next poll retries. There are at most 3 attempts per reminder, then it is dropped for that day with its receipt kept. **The count is persistent**: it lives in `localStorage` (`halotask_day_reminder_attempts`, entries keyed like the receipts, `day:<type>:<identity>:<due day>` → `{ day, n }`), so the limit holds across page reloads, a recreated scheduler and every tab, and due-today and overdue have separate budgets. It is written inside the same critical section as the receipt decision (under the Web Lock when available), and a failure is counted *before* its receipt is withdrawn, so an interruption between the two writes can only leave the reminder suppressed, never retried beyond its budget. A spent budget also blocks the reminder if its receipt has gone missing. Success retires the count; entries are pruned with the receipts' 3-day retention; a malformed record reads as "no failures yet". **A failed read is not an empty record**: only a record that is absent, corrupt or not an attempts object counts as "no failures yet". If `localStorage` *throws* when the attempts record is read, the stored count is unknown: counting from zero could overwrite a higher stored count (a stored 2 becoming 1 would allow more than 3 attempts), and the in-memory fallback below only knows this page's own attempts, so it cannot stand in for it. **An unreadable attempts record therefore suppresses the reminder until it can be read again, whether or not storage accepts writes** (including when reads and writes both fail): nothing is claimed, delivered or written for it, other reminders are held the same way while the record is unreadable but no stored count or receipt is changed, and the next poll decides again, so once the record is readable the stored count applies and no more than the remaining attempts are made. Suppressing is chosen over granting unverified retries; the cost is that a record that stays unreadable holds the reminder (due-today or overdue) for as long as that lasts, and it is dropped with its day. The counter is a separate key so `halotask_day_reminders` keeps exactly its earlier format (a build that predates the counter ignores the key; it keeps its own in-memory count, so during a mixed-version window that build's tabs are not bound by the shared budget). A retry can only happen inside the reminder's own day (due-today on the due day, overdue on the day after), so a reminder that never got through is never replayed later, and a persistent failure neither loops every minute nor re-relays to the server more than 3 times (the hook relays on every attempt). If `localStorage` refuses writes (disabled, full, a restricted browsing mode), receipts and attempt counts are kept in memory for the page's JavaScript context instead. That fallback is module-scoped, so every scheduler created in the page shares it: recreating a scheduler without a reload neither re-sends a delivered reminder nor resets the attempt budget. It is used only while writes fail and is emptied by the next write that succeeds, so with working storage it is always empty and storage alone is the truth; when stored and in-memory attempt counts differ, the higher one wins, so a stale stored count can never raise the cap. A receipt withdrawal (a failed delivery) that storage refuses is remembered explicitly, taken from the receipt the scheduler itself just removed (never rediscovered by reading storage, so a read outage cannot erase it) and kept for every withdrawal until a write succeeds, so the stale stored copies cannot veto the retries that are left; a newer receipt for the same reminder (another tab delivered it) is a different copy and still de-duplicates. The record is dropped by the next successful receipt write. It does not survive a page reload and is not shared with other tabs (nothing can be, without storage). One task's failure does not stop the other reminders of that poll. Exact-time reminders keep their existing at-most-once-per-session behaviour and are unbudgeted and unchanged. |
| Several tabs? | The receipt check, the write, the delivery and any withdrawal run as one synchronous section under a Web Lock (`navigator.locks`, name `halotask-day-reminders`), so two tabs of one browser cannot interleave them and exactly one sends. Where the browser has no Web Locks (or a lock request fails) the same steps run directly: cross-tab de-duplication is then **best-effort**, because `localStorage` offers no atomic read-modify-write and two tabs polling in the same instant could both send. The notification `tag` still makes the browser show one notification for such a pair. Another browser or device is not coordinated at all (receipts are per browser). |

- Exact-time tasks are untouched: the same deadline instant, "due soon" in the last hour, "overdue" from the instant (and re-sent per session as before), the same wording and tags.
- **Behaviour change:** a date-only task with an estimate and no start time no longer gets a computed "work session soon" / "start now" reminder. That window was counted back from UTC midnight; with no deadline instant there is nothing sound to count back from, and inventing one would make it an exact deadline. An explicit start time still works for a date-only task.
- Quiet hours still read the device clock, so with a preferred zone different from the device's, the hours in which a day reminder is held are the device's.

**Remaining limits**
- Not moved to the preferred zone, still the device's: the History and Growth Tree calendar days (the client declares the device's `utcOffsetMinutes` on every History request, per the History contract, and the Tree uses UTC days), "completed today" in `utils/taskInsights.ts`, and reminder quiet hours (`reminders/settings.ts`). A user whose preference differs from their device can therefore see a deadline day and a History day that differ.
- The server never interprets a zone: it stores `startTime` as an instant and `dueDate`/`dueTime` as sent, and has no deadline logic. There is no server-side overdue calculation to keep in step.
- Validation accepts anything the runtime's ICU knows, including legacy aliases (`Asia/Calcutta` and `Asia/Kolkata` are both fine; some runtimes list only one) and, because ICU matches case-insensitively, case variants such as `asia/kolkata`. The Settings control only sends names from its own list. A server with newer zone data than a client's browser can store a zone that browser does not know; that client then treats it as "no choice" and uses the device zone.
- The saved preference needs a connection to change; it is not part of the offline queue.

## History: Source of Truth, Calendar Days, and API (Issue #31)

**Model.** The history of one calendar day is the **set of tasks completed that day, keyed by
task id**. `completedCount` and `workDoneMinutes` are always recomputed from that set, never
stored independently or added across sources, so reconciling the same data any number of times
cannot double-count and two devices' sets combine by **union** without losing either side's tasks.
The **server** (`DayHistory`, one row per user per day) is the durable cross-device source of truth.
**Local IndexedDB** (`offline/history.ts`) is the offline-first cache and the outbox
(`pendingSync`), scoped per user (`task_history:<userId>`).

**Reconciliation** (`offline/history.ts`, the only code path that talks to the server). Every local
change and the first history read of a session run **pull → merge → push**; per date in the 7-day
window:
1. Local entry `pendingSync` (unacknowledged work): `merged = (server tasks − tasks THIS device
   un-completed) ∪ local tasks`, by task id. It is pushed only if it differs from the server row.
   A pending snapshot **never replaces the server row wholesale**, so a device that was offline
   cannot erase tasks another device completed (e.g. server `A,B,C` + pending local `A,B` stays
   `A,B,C` and nothing is sent).
2. Otherwise, if the server has a record, the server wins (recovers a cleared or new device and picks
   up other devices' changes).
3. Otherwise, if the device recorded work the server lacks, it is pushed (heals a server that missed it).

`pendingSync` clears only when the server acknowledges the exact revision pushed, so an edit made
during a push stays pending. Transient failures stay pending and are retried (throttled to one attempt
per 15s); a 400 is treated as permanent for that payload. Bursts of edits coalesce into a follow-up
sync, and local snapshots are applied in the order they were requested. Removals: a task leaves
history only when this device itself saw it stop being completed (`removedTaskIds`, cleared on
acknowledgement); a task this device never knew about is never treated as removed. No timestamps are
compared, so device clock skew cannot reorder snapshots. Another device's changes arrive on the next
load, not live.

**Calendar days — one convention.** A history date is the user's **local** calendar day (`YYYY-MM-DD`),
defined as *the calendar date of an instant shifted by the user's UTC offset*. The server cannot know a
user's timezone, so the client declares it on **every** history request as `utcOffsetMinutes` (minutes
east of UTC at that moment: India +330, Los Angeles −420 summer / −480 winter, UTC+14 → 840, UTC−12 →
−720; integer, −720…840). The server evaluates "today" from its own clock plus that offset — never in
UTC or its own timezone — and accepts a date only if it is **exactly** that one today — no clock-skew
tolerance, so yesterday and tomorrow are always rejected (400 with code `DATE_NOT_TODAY`; backfill
outside its window gets `DATE_OUT_OF_RANGE`). Because the device clock and server clock can differ by
a few seconds, a push near local midnight can be rejected; the client treats `DATE_*` 400s as
retryable (the snapshot stays pending and is re-sent with a fresh date decision), while any other 400
is permanent for that payload. A date rejection never wipes local history. There is
**no default offset and no UTC fallback**: a request without a valid offset is rejected. DST needs no
special handling because the offset is a per-request fact. A wrong declared offset can only misplace the
caller's own entries. Implementation: `halotasks-server/src/utils/calendarDate.ts` and the client's
`utils/localDate.ts`. (The Growth Tree's own streak date, `growth/treeLogic.getTodayDate`, is still UTC;
it is a separate feature and was deliberately left unchanged.)

**API** (validators: `halotasks-server/src/utils/historyValidators.ts`; bad input → 400, nothing
written, never coerced to zero):
- `GET /api/history?days=N&endDate=YYYY-MM-DD&utcOffsetMinutes=M` — `endDate` and `utcOffsetMinutes`
  are **required**; `endDate` must be today at that offset. `days` is one integer 1–90 (default 7;
  out of range rejected, not clamped); repeated or structured params are rejected. Days without a
  record return zeros with `updatedAt: null`, so "no record" differs from a genuinely empty day.
- `PUT /api/history/today` — strictly today at the declared offset; historical and future dates are
  rejected.
- `PUT /api/history/:date` — bounded backfill: the last 7 days, never future; a body `date` must match
  the path. **It is required by the sync contract, not extra surface:** snapshots are queued locally and
  pushed later, so a snapshot recorded offline before midnight is delivered after its own day has ended,
  when `PUT /today` (correctly) refuses it. Exact call path: `updateTodaySnapshot()` / `getWeekHistory()`
  → `reconcile()` → `pushEntry()` → `date === today ? historyService.upsertToday (PUT /today) :
  historyService.upsertForDate (PUT /:date)`.
- Body `{ date, utcOffsetMinutes, completedCount, workDoneMinutes, completedTasks }`: `completedTasks` ≤ 500,
  unique `taskId`s (1–64 chars of letters/digits/`-`/`_`), non-empty `title` ≤ 200, `estimatedMinutes`
  finite 0–100000; `completedCount` must equal the array length and `workDoneMinutes` the sum of
  `estimatedMinutes`. Unknown fields are dropped; the offset is validated, not stored.

**Legacy unscoped history.** Before user scoping, history was stored under one global IndexedDB key
(`task_history`) with no owner. **Ownership cannot be established, so that record is discarded, not
migrated:** it is never read, never merged and never pushed, and it is deleted on first use, so it can
never be assigned to whichever user logs in next. History that had reached the server is recoverable
from there. Only history that existed solely in that global key (never successfully synchronized) is lost.
Covered by regression tests in `offline/history.test.ts`.

**Known limitation.** The merge happens on the client before a push, and the server applies a push as a
replace. If two devices both pull and then push within the same short GET→PUT gap, the later push can
overwrite a task the other just added. Closing that window needs an atomic server-side merge, which was
not built here because it cannot be tested without MongoDB in this environment.

## Completion Records: the Authoritative Completion History (Issue #47, Phase 1 + 1B: server contract)

**Scope of this phase.** The server contract only. No client, queue, Insights or dashboard change: today's History
(`DayHistory`, Issue #31) and every current consumer behave exactly as before. Later phases move the client onto it.

**Source of truth.** `CompletionRecord` answers "which completion transitions happened?". A `Task` document answers
"is this task complete right now?". `DayHistory` is legacy compatibility data. A record is created **only from a validated
completion transition**, never from a task snapshot (that would rebuild `DayHistory` under a new name).

**Model** (`models/CompletionRecord.model.ts`): one document per false-to-true transition.

| Field | Meaning |
|---|---|
| `completionId` | Generated by the client when the user acts, online or offline; survives every retry. The server mints one only for legacy clients (`srv-<ObjectId>`). The task holds the one it currently owns in `Task.completionId`. |
| `taskId` | Stored exactly as received. A `local-*` id is **not** a server task reference: nothing resolves it against `Task`. |
| `titleSnapshot`, `estimatedMinutesSnapshot` | As at completion; never updated, so a rename or edit cannot change history. |
| `completedAt`, `utcOffsetMinutes`, `localDate` | Client-observed instant, its offset, and the calendar day **derived** from them (`calendarDate.localDateAt`). A client-sent `localDate` is only checked, never trusted. |
| `receivedAt` | Server clock when written. Never client-supplied and never a substitute for `completedAt`. |
| `status` | `active` or `revoked`. `revokedAt` (client time, may be null), `revokeReceivedAt`, `revokedReason` (`uncompleted` or `superseded`). |
| `source`, `completedAtSource` | `live` / `migrated`, and `client` / `server` / `migrated`: the fidelity of the time (below). |

`completedAtSource`: `client` = the instant the user acted, authoritative; `server` = a legacy client sent no event data, so
`completedAt` is the receipt time and the local day is unknown (`utcOffsetMinutes` and `localDate` are null), a
**lower-fidelity** record analytics may exclude or qualify; `migrated` = written by the DayHistory migration (Phase 2B)
(completion instant unknown, `completedAt` null). A `pre('validate')` hook enforces these combinations so no write path can store
a self-contradicting record.

**Indexes.** `unique(userId, completionId)` is the idempotency key. `unique(userId, taskId)` **partial on
`status: 'active', source: 'live'`** is the single active slot per task; the database, not a read-then-write, decides the winner
of a race. `(userId, localDate, status)` and `(userId, taskId, completedAt)` serve day/month/year queries and task history.

**Time window.** `MAX_EVENT_AGE` = 90 days back, `MAX_FUTURE_SKEW` = 5 minutes ahead (`utils/completionValidators.ts`).
A delayed offline completion inside the window keeps its **original** instant and local day; `receivedAt` shows the delay.
Outside it the event is **refused, never re-dated to now**, and there is no quarantine state. An event that is already stored is answered
before the window is checked, so a late retry of something recorded still gets `duplicate`.

**Two ways to deliver an event, one service.** Both call `utils/completionRecords.ts`, so one `completionId` is one record
whichever path it arrives on.
- `completionEvent` on `PUT /api/tasks/:id` or `POST /api/tasks`. Its kind follows `completed`: `true` carries
  `{ completionId, completedAt, utcOffsetMinutes, localDate? }`; `false` carries `{ completionId?, revokedAt }`. A revocation on a
  create is a 400. A refused event (see the invariant) is a 400 `{ message, code }` and changes nothing. Otherwise the response gains
  `completion: { outcome, completionId?, status? }` (`recorded`, `duplicate`, `superseded`, `revoked`, `already_revoked`, `not_found`) **only when the request carried an event**.
- `POST /api/completion-events`, for an event whose task cannot be written (deleted or never synced). Self-contained:
  `{ type:'complete', completionId, taskId, title, estimatedMinutes, completedAt, utcOffsetMinutes, localDate? }` or
  `{ type:'revoke', completionId, taskId?, revokedAt }`. 201 recorded/superseded, 200 duplicate/revoked/already_revoked,
  400 invalid (permanent) or refused with a `code` (`COMPLETION_TIME_OUT_OF_WINDOW`, `COMPLETION_ID_REUSED`,
  `COMPLETION_TASK_MISMATCH`), 404 `COMPLETION_NOT_FOUND` for a revoke of an id this account never recorded, and
  **409 `COMPLETION_TASK_EXISTS`** when the task still exists for the account: a new `complete`, or a `revoke` of the completion a
  completed task currently holds, belongs on the task write, where it is arbitrated (an already-stored event is still answered
  idempotently). This endpoint is records-only, so an orphan task keeps the slot-based "superseded" rule.

**Semantics.** Revoking sets `status: 'revoked'`; the record stays. Re-completing creates a new record (complete, uncomplete,
complete = two records, one active). A second device completing an already-completed task is stored `revoked/superseded`, kept for audit and never
counted. The same `completionId` for a *different* event (other task, time or offset) is refused (`COMPLETION_ID_REUSED`), never merged.
Deleting or renaming a task does not touch its records.

**Legacy clients (no event).** `completed: true` on a real transition commits a server-minted completion id on the task and records a
server-observed completion (`completedAtSource: 'server'`). A legacy `completed: false` is **best effort**: it uncompletes whatever the
task holds when the request arrives and revokes exactly that completion; unlike a client that names the completion (a retried "uncomplete
C1"), it cannot tell a stale request from a current one. A client that sends no event keeps today's response shape.

**Two different kinds of consistency (do not conflate them).**

1. *Failure / retry consistency*: one request dies half-way. A task write, a record write and the Growth Tree award are separate
   writes; transactions need a replica set, which neither development nor the test setup has. So the boundary is an **order plus
   idempotence**: complete = **task arbitration (one conditional write) -> completion record -> convergence check -> award**; uncomplete =
   the conditional task write, then the revoke. A failure fails the request (5xx) and the client retries the same request: the retry
   finds the task already holding the same `completionId` and only finishes what is missing (the record, then the award), every
   earlier step being a no-op. The window is "task says complete, record or reward not written yet", never the reverse. A task created
   already completed whose record or award fails is removed again **together with the record this request inserted**.
2. *Concurrent-transition consistency*: two requests act on one task at once (complete vs uncomplete, two devices). A retry cannot fix this,
   because the requests differ. **The task write is the arbiter** (`utils/taskCompletion.ts`): a transition is ONE conditional write of
   `completed` + `Task.completionId` (complete needs `completed:false` and the pointer it read; uncomplete needs `completed:true` and the pointer it read).
   MongoDB serialises writes to one document, so exactly one of two opposing transitions commits; the loser reloads and decides again
   (a lost completion is stored `revoked/superseded` and never counts; a stale "uncomplete C1" does not undo a newer C2). The records follow the committed task.
3. *Growth reward consistency* is a separate guarantee from 1 and 2. The ledger (`awardedTaskIds`, Issue #24) is keyed by task id and
   **permanent**: it is never reversed. So the award must not run for a request that can still lose, and it runs **last**: only after this
   request's conditional write committed (or the request is the retry of one that did), after its record is settled and the convergence check has run, and
   **only if the task still holds that completion**. A completion that loses the arbitration, is superseded, is refused or is taken back never awards.
   A completion that committed but was uncompleted before its request reached the award step is not rewarded either; re-completing it earns the reward
   (a PUT that fails after the commit is retried, and the retry awards). A benign duplicate of an award already made neither calls the award nor adds a
   `growth` block; a retry that still has something to do (task not in the ledger, or its derived copy stale) does, and reports it. This **reverses the
   Issue #24 order** ("award before the task write"), whose reasoning only held while nothing could make the task write lose.

**The invariant** (once the requests have settled): a completed task (one completed through this contract) has exactly one active live record whose id is
`Task.completionId`; an incomplete task has none. **There is no exception for refused events**: a request that carries a completion event the server
refuses (the id belongs to another event, the time is outside the window, a revoke names another task's completion) is refused as a whole, HTTP 400 with a
`code`, and changes **nothing**: no task write (not even other fields of the same request), no record, no reward. A request without an event (a legacy client) is never
refused. Tasks completed before this feature have no pointer and no record; they are outside the invariant. The DayHistory migration (Phase 2B) does NOT change this: it creates history records only, never a pointer, and never reconstructs a record from a Task document.
Supporting rules: a request revokes only the **exact id** its own commit ended (there is no "revoke whatever is active"); a record only moves
forward (absent, active, revoked) and is never re-activated, so a duplicate or late retry of an event already decided cannot complete the task again; a record inserted
after the task moved on is revoked by its own request (ownership re-check); and every request ends with a convergence check for the ids it touched
(task holds C but C is revoked or belongs to another task: the commit is taken back; task does not hold C but C is active: revoke it), repeated until no disagreement remains.

**Known limitations (not hidden).**
- Between a task write and its record write (or between two requests) the two can briefly disagree; they converge as above. The convergence is
  eventual, not transactional: a reader in that moment can see the task without its record.
- A revoke's own time (`revokedAt`) can be lost: if the next completer revokes the previous record first, it stores `null` (the receipt time is kept).
- Events of ONE device delivered out of order (a "complete C" arriving after its own "uncomplete C", having never reached the server before) are not
  guarded: that needs the queue to deliver per-task events in order, which the client phase must keep.
- A legacy `{completed:false}` is best effort (above).
- `Task.completedAt` is still stamped with the server's clock on the transition. The record carries the true event time; consumers
  that still read `Task.completedAt` (today's History snapshot, `getCompletedToday`) are unchanged and keep the delayed-offline day problem until they read records.
- `GET /api/history` and `DayHistory` are unchanged. Reading records, the canonical-first fallback to `DayHistory`, the client
  version signal, the migration and the summary endpoints are later phases.
- Verified here with strict in-memory doubles (every write atomic, both unique indexes enforced, duplicate-key errors shaped like the driver's)
  seeded random interleavings (`tests/completionTransitions.race.test.ts`, 1500 seeds clean, including the reward state) and mutation checks (removing the
  conditional guards, the convergence check, the refusal, or moving the award before the task write makes them fail). `tests/completionRecord.realmongo.test.ts` proves the indexes, real concurrency, opposing
  transitions over HTTP and fault injection, but needs a MongoDB binary: it has been typechecked, **not run** in the environment that produced it.

### Historical Completion Reads: the Transitional Read Contract (Issue #47, Phase 2A)

`GET /api/history?days=N&endDate&utcOffsetMinutes` (the only server read of completion history) now derives its days from `CompletionRecord`
(`utils/completionHistory.ts`) and falls back to the legacy `DayHistory` snapshot. Request, response shape, validation and error codes are
**unchanged**; the writes (`PUT /api/history/today`, `PUT /api/history/:date`) are unchanged and still go to `DayHistory`. Nothing is migrated,
the completion transition model is untouched, and the client is untouched.

**The rule: one source per DAY, canonical first.**
1. *Canonical*: a day is canonical when **any** `CompletionRecord` of the account has that `localDate` (any status, any source). Its entry is
   derived from the records: only `active` records are listed and counted (`completedCount` = how many, `workDoneMinutes` = sum of
   `estimatedMinutesSnapshot`), each as `{ taskId, title: titleSnapshot, estimatedMinutes }`, oldest `completedAt` first (a `migrated` record,
   which has no instant, after the dated ones; `completionId` breaks ties), `updatedAt` = the latest `receivedAt`/`revokeReceivedAt` of the
   day's records (so "a record that exists" is never `null`). A deleted task stays (the record holds its own title and estimate); a later
   rename or edit does not change it; the day is the record's `localDate` (the user's day at completion, never re-derived from the request
   offset or the receipt time). A day whose records are **all revoked** is canonical and reads as zero: the authoritative answer is "nothing
   stands", and a stale legacy snapshot must not bring the completion back.
2. *Legacy*: no record has that local day: the day's `DayHistory` snapshot is served exactly as stored.
3. *None*: neither: zeros and `updatedAt: null` ("no record", as before).

**Never merged.** The two sources are not added, merged or deduplicated by task/date (decision O5): a day is wholly one or the other, so nothing is
counted twice and a canonical day never absorbs its legacy snapshot. The choice is per day and not per request, so a few new records cannot
hide the rest of a week that only legacy snapshots know about; and an empty canonical history (no records, only another account's or
out-of-window records, or records with no local day) leaves every legacy day exactly as before. Complete -> uncomplete -> complete is two
records (one revoked, one active): history lists the completion that stands, once.

**Records with no `localDate`** (the server-observed record written for a legacy client that sends no event: its day is unknown) belong to no day,
so a legacy client's days keep being answered by the `DayHistory` snapshot it writes. Consequence while legacy writes exist: a legacy
client's deleted-task completions are only as durable as its snapshot, as before.

**Read-only and cheap.** The history read writes nothing, and reads `DayHistory` only for the days the canonical source does not know (none
at all when every requested day is canonical). It uses the `(userId, localDate, status)` index.

**Consumer audit** (everything that reads completion history; the client is unchanged in this phase):

| Consumer | How it reads | Effect of 2A |
|---|---|---|
| `GET /api/history` (server) | the only server read endpoint | switched to canonical-first, same shape |
| `historyService.getHistory` -> `parseServerEntry` (client) | requires `date`, counts, `completedTasks[{taskId,title,estimatedMinutes}]`; `exists` = `updatedAt` is a non-empty string | unchanged: canonical days always carry an `updatedAt`, empty days still `null` |
| client `reconcile()` (`offline/history.ts`) | an acknowledged local copy yields to the server row; a day with unsent local changes is merged by task id with the server row and pushed to `PUT /api/history/*` | canonical rows now win in the first case. In the second, the merged result is pushed to `DayHistory` (legacy), which the server ignores for a canonical day: the push cannot change what the server reads, the next acknowledged reconcile shows the canonical row |
| `getWeekHistory()` (client) | 7 entries from the local mirror, reconciled with the server on first read | gets canonical data through the reconcile above; offline it still answers from the local mirror |
| Insights `WeeklySummary`, `PatternInsight`, `WeekHistoryChart` | read `completedCount`, `workDoneMinutes`, `completedTasks`, `date` of `getWeekHistory()` | same fields, same meaning |
| Dashboard `SmartSections` (`todayHistory`) | the last `getWeekHistory()` entry: `completedCount`, `workDoneMinutes` | same fields, same meaning |
| `updateTodaySnapshot` / `PUT /api/history/*` | legacy writes | unchanged; still the fallback source until the migration and client phases |

**Known limits (documented, not hidden).** Until the legacy writes are retired, a day can be canonical for tasks completed by an event-sending client and
legacy-only for the tasks a legacy client completed the same day; the canonical day then shows only the canonical ones (O5: no dedupe) until the Phase 2F migration repair imports the legacy-only tasks. Only the
last 7 local days are mirrored by the client, and the server read accepts up to 90 days: older days are canonical-only or legacy-only by the same rule.

### Migrating Legacy DayHistory into CompletionRecord (Issue #47, Phase 2B)

`utils/completionMigration.ts` (`migrateDayHistory`) and the CLI `src/scripts/migrateDayHistory.ts` (`npm run build && npm run migrate:history`,
**dry run by default**; `-- --apply` writes; `--user=<id>`; `--include-writable-days`). It only adds `migrated` records
(`recordMigratedDay` in `utils/completionRecords.ts`); it never modifies `DayHistory`, never deletes or rewrites a record, and does not touch
the transition model, the history read code or the client.

**What a migrated record says.** One per snapshot entry: `taskId`, `titleSnapshot`, `estimatedMinutesSnapshot` from the row, `localDate` = the row's
date, `status: active`, `source: migrated`, `completedAtSource: migrated`, `completedAt: null`, `utcOffsetMinutes: null`, `receivedAt` = the run's
clock. It does **not** know the time of day, how many transitions happened, or whether the task was completed twice that day, and nothing is
reconstructed from `Task.completedAt` or the Growth ledger (decision O8). The `completionId` is deterministic: `mig-` + the first 48 hex characters of
`sha256(userId \n date \n taskId)`: the same entry always gets the same id; the same task on another date, or another user, gets another. The same
task on two legacy days is two records. Migrated records are outside the single-active-live index, so they never block (and are never blocked by) a
live completion of the same task.

**The invariant.** Under the Phase 2A read rule a day with *any* record is read from records only, so writing records for a day changes what that day
reads, and a day must go from **legacy-only to fully canonical, never to partially canonical**:

```
BEFORE  records of the day = 0, DayHistory authoritative
AFTER   records of the day = N (N = valid tasks of the snapshot), all deterministic and complete, DayHistory unchanged, records authoritative
NEVER   0 < records of the day < N
```

Rules that keep it:
1. **Atomic per day.** All records of a day are written in **one MongoDB transaction** (`recordMigratedDay`), or none. Inside the transaction the day is
   re-checked. A failure at any insert, or at commit, rolls the day back; the day keeps reading from `DayHistory` and the next run migrates it whole.
   Transactions need a **replica set or mongos** (Atlas is one; a local standalone `mongod` is not). On a standalone server the CLI **refuses to
   `--apply`** (`supportsTransactions(hello)`), and the writer itself would write nothing. A sequence of independent inserts is deliberately not used:
   with rule 3 a half-written day would be permanent.
2. **All or nothing at validation.** If any task of a row cannot be represented exactly (the legacy write validator's rules: id, title, minutes; a
   duplicate task id; a malformed list) the whole day is skipped, reported, and keeps reading from `DayHistory`.
3. **A day that has records is repaired PER TASK (Phase 2F; before 2F it was skipped wholesale)**: see "Mixed-day repair" below. A day whose records are
   ALL migrated keeps the 2B rule (complete: nothing; some of this snapshot's: `partial-migrated-day`; unrelated migrated records: left alone).
   A record with no `localDate` (server-observed, legacy client) is not a record "of the day" and covers nothing.
4. **Frozen days only.** Legacy clients can still `PUT /api/history/*` for today and the previous 6 local days, and a write to an already-canonical day
   is ignored. A date is migrated by default only when **no client at any UTC offset** can still write it: strictly before `firstWritableDate(now)`
   = today at UTC-12 minus 6 days, derived from the same constants as the write validator (a test pins the two together). Recent days stay legacy and
   are picked up by a later run. `--include-writable-days` lifts this, prints a banner on stderr, and is only safe after legacy history writes are
   retired (Phase 2C).
5. **Idempotent.** Ids are deterministic and rule 3 sees a migrated day, so a rerun creates nothing (`rowsAlreadyMigrated`); two runs at once write a
   day once (the loser's transaction aborts on the unique id or a write conflict, and its retry finds the day). A day found with only *some* of its
   migrated records cannot be produced by this code; if one exists it is **reported** (`partial-migrated-day`, counted in `rowsFailed`, exit code 1)
   and left exactly as found, never silently completed or skipped.
6. **Empty rows create nothing**; the legacy zero row keeps answering. Rows whose stored count/minutes disagree with their list are migrated from the
   list and reported (`count-mismatch`); the write validator already makes such rows impossible for new data.

**Read equivalence.** After a migration a migrated day reads the same task identities, titles, estimates, `completedCount`, `workDoneMinutes`, day and
"a record exists" (`updatedAt` non-null) as its snapshot did (tested through `GET /api/history`, in memory and against a real MongoDB; a migration that
fails halfway changes no day's read). Intentional differences: `updatedAt` is now the migration's `receivedAt`, not the snapshot's time; and the task
**order** is the read contract's (migrated records after dated ones, `completionId` tiebreak: deterministic but not the snapshot's order). Order is
**not contractual**: the only consumer is `InsightsPage` listing `entry.completedTasks`, and the client reads and mirrors only the last 7 local days
(`MAX_DAYS`), which a default migration never touches (frozen days are older). A later view that shows older days in order needs an explicit order field.

**Report** (JSON on stdout; exit code 1 if any row failed): `mode`, `includeWritableDays`, `firstWritableDate`, `rowsRead`, `rowsSkippedWritable`,
`rowsSkippedInvalid`, `rowsSkippedExistingRecords`, `rowsMixedToRepair`, `rowsMixedAlreadyCovered`, `recordsCoveredByCanonical`, `rowsEmpty`, `rowsAlreadyMigrated`, `rowsToMigrate`, `recordsPlanned`, `recordsCreated`,
`recordsAlreadyPresent`, `rowsWithCountMismatch`, `rowsFailed`, and the first 100 `issues` (`{userId, date, kind, detail}`; error details are name/code
only, never message text or values). A dry run counts exactly what an apply would create (including skipping revoked-only days).

**Operational notes / known limits.** (a) Run the dry run first, read the `issues`, then `--apply` against a replica set; rerun after the 7-day window
has passed to pick up the days that were still writable. (b) Run it before event-sending clients ship (Phase 3): a live record on a not-yet-migrated day
makes that day canonical and its snapshot ignored (the 2A limit; rule 3 then keeps it). A live record that lands in the instant between the in-transaction
check and the commit (a late offline completion for an old day, written outside the transaction) would sit beside the migrated ones: a narrow window, not
closable without changing the live write path. (c) Task documents completed before Issue #47 are not backfilled; they stay outside the Task/record
invariant. (d) Evidence: `tests/completionMigration.test.ts` (41, Mongo-free, transactions modelled by a strict double; 12 mutation checks, all caught),
`tests/migrateDayHistory.cli.test.ts`, `tests/completionMigration.realmongo.test.ts` (real indexes and a real one-node replica set: real transaction,
rollback of a mid-day failure, concurrent runs; typechecked, **not run** where it was written: needs a MongoDB binary). Nothing has been run against
production-shaped data.

### Client History Data Layer: Canonical Days (Issue #47, Phase 2C)

Phase 2C teaches the client's history layer (`offline/history.ts`, `services/historyService.ts`) about days the server answers from
`CompletionRecord`s. It is **not** the read switch and **not** the retirement of legacy writes: the client still derives its snapshot from its
task list, still mirrors 7 days, and still pushes legacy snapshots for every day that is not canonical. Insights, the Dashboard and
SmartSections still get exactly the old `WeekHistory` shape (`HistoryEntry`: `date`, `completedCount`, `workDoneMinutes`,
`completedTasks[{id,title,estimatedMinutes}]`); internal fields never reach them (a test pins the keys, also while completions are waiting).

**Server contract (additive).** Each `GET /api/history` entry carries one new key, `source`: `canonical` (answered from records, even when every
completion was revoked and the day reads zero), `legacy` (a `DayHistory` snapshot answered, even a stored zero row) or `none` (zeros). Old clients ignore
it. Without it a client cannot tell a canonical day (a legacy `PUT` for it is acknowledged with 200 and never read) from a legacy day, which is exactly
how unsent work used to vanish silently. The client treats a missing or unknown `source` as "not said" and behaves exactly as before.

**Reconciliation rule for `source: 'canonical'`** (runs before every other branch, whether the local copy is acknowledged or pending):
1. The canonical day **wins**: the stored entry becomes the server's, `pendingSync: false`. Nothing from the local copy is merged back, so a stale
   legacy mirror (another device's legacy-only tasks, or an all-revoked day's old tasks) is **not resurrected**.
2. **Nothing is pushed** for the day (the server would acknowledge and ignore it).
3. This device's own removals are **not applied**: deleting or un-completing a task locally does not erase a canonical record (a completion that
   happened stays history; the real un-complete reaches the server through the task write, which revokes the record).
4. What THIS device recorded and **the canonical day has never acknowledged** is **kept aside, not dropped**: `StoredHistoryEntry.unreconciled`.
   It is not shown and not pushed; it is observable through `getUnreconciledCompletions()`; it survives local edits and later reconciles; it leaves the
   list when the canonical day starts listing the task, or the device un-completes/deletes it. Tasks that only a *mirror* held (other devices' legacy data)
   are never put there.
   **Acknowledgement lifecycle (the invariant).** A completion that the canonical day has listed while it stayed continuously completed on this device is
   *acknowledged* (`canonicalAckIds`). If its record is later revoked (another device un-completed the task, or the server revoked it), the canonical day
   losing it is the server's decision, **not** an unsent completion: an acknowledged completion can never become `unreconciled` because its record
   disappeared. The acknowledgement belongs to one continuous completion: it ends as soon as this device stops completing the task (`applyDerivedSnapshot`),
   so completing the task again is a new transition and is waiting like any other unsent completion. `ownTaskIds` alone ("completed in this device's task
   list right now", rewritten on every local snapshot) cannot make this distinction, which is why the acknowledgement is tracked separately; `ownTaskIds`
   and the legacy removal tracking are unchanged.
5. **Idempotent**: reconciling again, in any number of sessions, rewrites the same stored state byte for byte and issues no push; a canonical day is
   resolved (not left pending), so it is not retried on every read.

Not changed: days with `source` `legacy`/`none` or absent (merge by task id, push, heal), the 7-day window, the removal tracking, the queue.

**Why `unreconciled` is only kept, not delivered.** There is nothing the client can deliver for it yet: a completion event needs `completedAt` and a
`completionId` captured at the transition (design section 5.1), which is the later client event-generation work. Until then these are completions the
task write recorded server-side as server-observed records (no local day, so they belong to no canonical day), and history for that day cannot show
them. This is the transitional gap of Phase 2A, now visible instead of silent. Only an event-sending client, or a decision in the read switch, can close it.

**What "waiting" can and cannot mean.** The client only knows what canonical answers told it, so `unreconciled` is "recorded on this device and never
listed by the canonical day since it was completed", not proof that it was never sent. Two cases are indistinguishable from an unsent completion and are
reported as such: a completion that was only acknowledged by the *legacy* snapshot (a legacy-day push) and was never listed canonically, and a completion that
another device revoked before this device ever saw it canonical. Both are harmless (nothing is shown or pushed because of them; the list is local and only
observable), and telling them apart needs the server to expose revoked ids, which is not part of this phase.

**Known limits.** (a) Canonical days appear in the client's 7-day window only once a client sends completion events (or the migration is run with
`--include-writable-days`); a default migration only touches days older than the window, which the client never reads. So this layer is exercised
by tests and server fakes, not by production traffic yet. (b) The `unreconciled` list is per device and local; it is not synced. (c) The check that
drops removed ids inside the reconcile branch is defence in depth: `applyDerivedSnapshot` already drops them first (a mutation there is equivalent).
(d) Evidence: `src/offline/history.test.ts` (canonical data layer: 17 tests incl. the acknowledged-then-revoked regression set, plus the unchanged legacy suite), `src/services/historyService.test.ts`, server
`tests/historyCanonical.routes.test.ts` (`source` values), 18 client mutation checks (all killed except equivalent mutants: the removal check inside the canonical reconcile branch, which `applyDerivedSnapshot` makes redundant; and, for the
acknowledgement set, keeping an id after the task left `ownTaskIds` and recording non-own canonical ids, both cleared by the continuity check at the next derivation).

### Legacy Write Boundary and Device Recovery (Issue #47, Phase 2D)

Scope: stop the client from writing legacy `DayHistory` for days the server owns canonically, and prove recovery without task documents. It adds no
completion-event sending (no event pipeline, queue or task-write change), no read-path switch, no server change, and does not remove any legacy write path.

**Audit (client).** The only legacy write path is `pushEntry` in `offline/history.ts` (`historyService.upsertToday` / `upsertForDate`). It is reached only
from `reconcile`: branch 1 (unacknowledged local copy merged with a non-canonical server row) and branch 3 (heal: the server has nothing for a day this device
recorded). `historyService` has no other caller; `getWeekHistory()` is read by DashboardPage and InsightsPage only. Verdict: **keep** both branches for days
that are not canonical (compatibility with legacy-only history and older servers); **stop** them for canonical days; **remove** nothing yet.

**Rules.**
1. The canonical branch (Phase 2C) already pushed nothing. A day is now remembered as canonical (`StoredHistoryEntry.canonicalSeen`, internal): records are
   revoked, never deleted, so a day with CompletionRecords stays canonical.
2. A non-canonical answer (an older server, a stripped or missing `source`) for a day already seen canonical is not authoritative: the client keeps its view,
   pushes nothing and clears `pendingSync` (no retry loop). When the canonical answer returns it wins again and nothing was lost (`unreconciled` unchanged).
3. `pushEntry` re-reads the stored day immediately before sending and drops the push when the day was resolved canonically meanwhile (another tab shares the
   same IndexedDB).
4. Days that were never canonical behave exactly as before, including offline completion -> reconnect -> legacy push; `canonicalSeen` is validated on read
   (only `true` counts) and survives local edits.

**Device recovery.** A new session with empty IndexedDB rebuilds a canonical day from `GET /api/history` alone, with no task lookup and no write; a deleted
task stays because its record carries its own title and estimate. Server tests delete the task, read from a fresh token and compare bodies; unrelated
accounts see nothing.

**Known limits.** (a) Until an event-sending client exists, production days are still legacy, so the suppression is dormant there. (b) A canonical day that
a device never fetched while canonical cannot be suppressed by the client (the server still ignores the PUT, as in 2A). (c) The legacy write path itself stays
until a later, separately requested phase. Evidence: `src/offline/history.test.ts` (7 new tests, 88 in the file), `tests/historyCanonical.routes.test.ts` (2 new,
25 in the file); 6 client mutation checks, all killed (the pre-send re-check by a test that simulates another tab).

### Client Completion Event Pipeline (Issue #47, Phase 2E)

Scope: the smallest client path that sends completion events to the server API that already exists. No server change, no second queue, no Growth change, no
Insights or History UI change, and no legacy write path removed. Before this phase no production client created a `CompletionRecord`, so the 2C/2D client rules
(`source`, `unreconciled`, `canonicalAckIds`, `canonicalSeen`) were dormant in production; this phase is what wakes them.

**Audit (before any change).**
1. *Client transition:* `handleToggleTask` (dashboard checkbox), `handleMarkSelectedComplete` (bulk) and `InsightsPage.handleToggleTask` (online-only) all flipped
   `completed` as a plain field value. A fourth path is implicit: an offline create followed by a completion merged `completed: true` into the pending create.
2. *Server contract (already complete):* `PUT /api/tasks/:id` and `POST /api/tasks` accept `completionEvent` (`{completionId, completedAt, utcOffsetMinutes}`
   with `completed: true`, `{completionId?, revokedAt}` with `completed: false`); `POST /api/completion-events` takes orphaned events only
   (`{type:'complete'|'revoke', completionId, taskId, ...}`) and answers 409 `COMPLETION_TASK_EXISTS` while the task still exists.
3. *Idempotency:* the key is `(userId, completionId)`. A repeat of the same event is a `duplicate` no-op; a reused id for a different event, an event more than 90
   days old or more than 5 minutes ahead is a whole-request 400. One task holds one active completion (the loser is stored superseded).
4. *Queue:* `sync_queue:<userId>`, entries `create | update | delete`. A plain update merges into any earlier update of the same task, so complete -> un-complete
   -> complete collapsed to one write; a delete dropped queued updates (and create+delete dropped the create), so a real completion was lost with its task.
5. *Growth:* only the task write awards (idempotent by task id, after arbitration). Online `applyServerGrowth`, offline `previewGrowthForCompletion` then `onGrowth`
   on replay. The standalone endpoint never awards. Unchanged by this phase.
6. *Identifier:* none existed on the client (`completionId` appeared nowhere in `halotasks-client/src`). Introduced here.
7. *Write paths:* the three writers above, the create+complete merge, and the queue replay. Not writers: the edit form, AI creation, subtask toggles, "clear
   completed" (it deletes; history must survive that).

**Event lifecycle.** One event is created at the moment of the transition (`makeCompletionTransition`, `offline/completionEvents.ts`) from the LATEST state of the
task, never a stale render object: `completionId` (UUID, fixed from then on), `completedAt = now`, `utcOffsetMinutes` = the device offset AT that instant
(DST-correct), plus a title and estimate snapshot so a task deleted before delivery still leaves its completion in history. The same event rides the task write
online, or is stored as a queue entry offline. It is never rebuilt on retry, reload, replay or local-id remap.

**Transport (no second protocol).**
- *Online:* the existing `PUT /api/tasks/:id` carries `completionEvent`. A `local-*` task is queued even while online (the server has never seen it).
- *Offline:* a new queue entry type `completion` (`{kind:'complete'|'revoke', completionId?, completedAt?, utcOffsetMinutes?, revokedAt?, title, estimatedMinutes}`).
  It never merges into another entry and nothing merges into it; a delete of the task drops plain updates but never a completion entry; the same event
  (kind + completionId) is stored once. Plain updates keep merging with each other exactly as before.
- *Online failure (review fix; superseded by Issue #57, see "Local-First Task Mutations"):* since #57 the event is committed to the queue FIRST on every path, so the reasoning below is now the general rule rather than a failure branch. Original note: the event is created BEFORE the request and the request may have reached the server with only the answer lost, so a failed
  online write must not drop it (a manual retry would mint a NEW id and the server could hold two completions for one action). On a retryable failure (no
  answer, 5xx, 408, 429, 401: the queue's own rule, shared in `offline/deliveryErrors.ts`) the dashboard checkbox and bulk complete queue the SAME
  `transition.entry` that was sent and show the task completed and pending; the retry replays that id, so one action stays one record. A permanent 4xx is not
  queued (it would only be refused again) and is reported as before. Offline behaviour and queue semantics are unchanged.
- *Replay:* a `completion` entry goes out as `PUT {completed, completionEvent}` to the resolved server id. On a 404 (task gone) or when the task was created and
  deleted offline, it goes to `POST /api/completion-events`. A 409 `COMPLETION_TASK_EXISTS` keeps it queued. Any other 4xx refusal (bad window, invalid event)
  discards only that entry; network and 5xx keep the existing retry behaviour. A malformed stored entry is discarded unsent. An entry waiting behind its own
  create is re-pointed at the server id when a run stops early (`settleSyncQueue`), and while completion entries wait behind an answer, the UI is shown the
  server task with those pending completions laid over it, so nothing the user did flashes back as undone.

**Completion vs revocation.** Un-completing is a `revoke` event naming the completion the task holds (`Task.completionId`, now on the client type, set locally at
completion and adopted from the server's answer). A task completed before records existed holds none: its revoke names nothing and the server revokes whatever
it holds (best effort, as for any legacy client). Complete -> un-complete -> complete is three entries and three server transitions with three ids.

**Acknowledgement (the rule that matters).** Removing a queue entry means *delivered*, nothing more. It never touches `unreconciled`, `canonicalAckIds` or
`canonicalSeen`. After a run that delivered completions the dashboard only *asks* for a history reconcile (`requestHistoryReconcile`); a completion becomes
acknowledged only when a canonical history answer lists the task (2C), exactly as before. So: queued or sent but not listed stays `unreconciled`; once listed it
is acknowledged and the local copy yields to the server; `canonicalSeen` makes the day canonical for the legacy-write boundary (2D), so no legacy PUT follows.

**Writers.** One function (`makeCompletionTransition`) now decides every transition for the dashboard checkbox, bulk "mark complete" (one distinct event per
task, built from each task's latest state) and the Insights toggle, so the rule exists once. If a completion cannot be queued (storage failure) the task is left
as it was: an optimistic flip with no event behind it would be a lie.

**Known limitations.**
(a) `Task.completedAt` on a task write is still the server's receipt time (unchanged); the local day of an offline completion comes from the event.
(b) Completions made before this phase have no record until the 2F migration cleanup; legacy-only days keep the legacy path.
(c) An offline completion older than 90 days, or from a device clock more than 5 minutes ahead, is refused by the approved server window (whole-request 400): the
entry is discarded, the server state wins on the next refresh, and online the toggle shows the server's error. No fallback to sync time (an approved 1B decision).
(d) The Insights toggle stays online-only (unchanged); it now carries the event.
(e) A completion acknowledged only by the legacy snapshot is still reported as unreconciled (2C limit, unchanged).
(f) A revoke that names no completion for a task that is gone cannot be delivered and is discarded.
(h) *Metadata snapshot asymmetry (verified against the server).* When the task still exists, the event rides the task write and the server snapshots the title and
estimate at ACCEPTANCE time (`payload.title ?? currentTask.title`, `payload.estimatedMinutes ?? currentTask.estimatedMinutes`). Only an orphaned event (task gone)
uses the client's snapshot taken at COMPLETION time. The two differ only if the task was edited between the tap and delivery; the record always shows a title
the task really had. Not changed here (the server contract is approved); the client snapshot exists for the orphan case.
(i) The Insights toggle is online-only and is not covered by the online-failure queueing: it reverts on failure, so a lost answer there is not retried with the
same id. Scope was the dashboard checkbox and bulk complete.
(g) A queue entry written by a pre-2E client (`update` with `completed`) still replays as a legacy write: a server-observed record of lower fidelity.
Evidence: `src/offline/completionPipeline.test.ts` (37 tests, a fake server behind the real API client, queue, processor, history and the real dashboard hook, including
a response-lost case where the server stored the event and the client saw a network error), `src/hooks/useDashboardTasks.completion.test.ts` (8); client suite 60
files / 1243 tests; server suite unchanged (49 files / 2263 tests without the MongoDB suites); 20 mutation checks, all killed.

### Mixed-Day Legacy Completion Repair (Issue #47, Phase 2F)

**The gap.** A day is canonical as soon as ANY record has its `localDate` (Phase 2A). When a 2E client completed task A on a day whose legacy snapshot also
held B, the day turned canonical, the snapshot stopped being read, and the 2B migration (which skipped any day with a record) never imported B: B vanished
from history. 2F closes that gap in the migration only.

**Rule (per task, migration only).** For each legacy task of a frozen day that already has records from a live or server-dated source: a task is *covered*
when a record of the same `taskId` holds that `localDate`, in ANY status (active, revoked, superseded) and from ANY source. Covered tasks are left alone
(canonical wins; nothing is rewritten; a revoked completion is not resurrected). Uncovered tasks are imported as `migrated` records with the same
deterministic id as a pure migration (`mig-` + sha256(userId, date, taskId)), `completedAt: null`, the snapshot's title and estimate, and are written
in ONE transaction that re-reads the day first (`recordMissingMigratedCompletions`): all or none, so a rerun, a concurrent run or a failure cannot leave a
partial repair. A rerun finds the imports covered and writes nothing. Only the frozen-day rule, the account and the day bound the repair.

**Unchanged.** Reads: a canonical day is still never merged with its snapshot (O5) and an all-revoked day still reads zero; the repair only adds records.
No legacy row is modified or deleted; legacy endpoints, `DayHistory`, the client legacy-write path and the completion-event protocol are untouched.

**Visible effect.** After the repair a mixed day reads A (canonical, unchanged) and B (migrated). A day whose legacy task was revoked canonically still
reads without it. The report adds `rowsMixedToRepair`, `rowsMixedAlreadyCovered` and `recordsCoveredByCanonical` (`rowsSkippedExistingRecords` now counts only
all-migrated days that are not this snapshot's); a dry run reports exactly what an apply would import.

**Known limits.** (a) A legacy task whose completion was re-done canonically under a DIFFERENT task id is not recognised as the same completion. (b) A task
completed canonically and legacy-completed on the same day by a client that never sent the event is covered by the canonical record: that is the intended
"canonical wins". (c) A live record that lands between the in-transaction check and the commit is the same narrow 2B window. (d) A day that is still writable is
skipped until it freezes; run the migration after the 7-day window. (e) A pure day that turns mixed during a run is left alone by that run and repaired by the next.
Evidence: `tests/completionMigration.test.ts` (60 tests) and the real-MongoDB suite (typechecked here, run in CI); 23 mutation checks, all killed.

### Show/hide controls (Issue #11)

Filters, Summary, Completed and a task card's Details share one control, `components/shared/DisclosureToggle.tsx` (variants `toolbar`, `row`, `inline`), styled by `.disclosure-*` in `styles/app.css`. It changes how the control looks and is announced, not what it does: each caller still owns its open state and its region.

- **Look.** The chevron is drawn in CSS: right when collapsed, down when expanded. Expanded uses primary-colour emphasis that suits the variant (toolbar: filled and outlined; row: outlined; inline: text colour); the chevron turn and `aria-expanded` are the cues that do not depend on colour. Toolbar controls are bordered (36 px on a fine pointer, 44 px on touch); Details stays quiet inside a card.
- **Accessibility.** The visible text names the thing and never changes with state (a task card's is "Details", named `Details for "<title>"`); the state is announced once, through `aria-expanded`. The chevron is `aria-hidden`. `aria-controls` is set only while the region is in the DOM (Summary, Completed, Details). An active filter shows a dot and the text "Filters are active" for screen readers (it is shown while expanded too).
- **Keyboard fix.** The collapsed filter panel and sync row are clipped, not removed; they are now `inert` while collapsed, which keeps their controls out of the tab order and the accessibility tree.
- **Unchanged.** Filter semantics and selections (the selects stay mounted), the available filters, the layout and the open/closed state owned by the dashboard.
- **Evidence.** `components/shared/DisclosureToggle.test.tsx` (9 tests); rendered at 320 px and 900 px with no horizontal overflow.

### Server-Unavailable Launch Decision (Issue #49, phase 49A)

**Status.** Phase 49A only: pure logic and its tests (`src/launch/launchState.ts`, `src/launch/probeBackoff.ts`, and a stricter `isSessionTokenValid` plus `getTokenUserId` in `utils/authSession.ts`). Nothing in this phase is wired in; 49B (next section) supplies the inputs, 49C wires routes, status line and waiting room, 49D covers copy and accessibility.

**Security boundary.** `trusted` is deliberately weaker than server authentication. It does not bypass server authorization: protected server operations still require the server to validate the session (signature, revocation, token version), and a 401 ends the session. Offline, the client intentionally permits access to locally cached data for a locally trusted session, because that data already exists on the device. The client cannot verify a JWT signature or a server-side revocation offline, so a session revoked elsewhere stays usable on this device until its next authenticated request returns 401, bounded by the 7-day token expiry. Nothing in the decision reaches `normal-online` without the server's own answer.

**"Previously authenticated" (the trust rule).** Locally trusted means ALL of: a token that decodes, whose `exp` is a finite number in the future (a string, array or other coerced `exp` is not accepted; this tightened the existing check, which compared `exp > now` without a type check), AND a stored account whose `id` equals the token's string `userId`. Credentials that fail a check are `unverified` with a reason (`expired-or-malformed`, `no-stored-user`, `identity-mismatch`); no token is `none`. At startup the auth store already drops an expired or malformed token, so a cold start with one reads as `none` (the known-user path leads to `/login`, which carries the #12 warm-up); `unverified` is what a session looks like when it expires, loses its account record or mismatches while the app is open.

**The decision** (`deriveLaunchState({ session, server, verdict })`, pure, deterministic):

| session \ server | checking | ready | unavailable |
|---|---|---|---|
| trusted | `checking-server`, app | `revalidating` (verdict unknown) or `normal-online` (verdict valid), app | `offline-capable`, app |
| unverified | `checking-server`, hold | `auth-flow`, login | `waiting-room` |
| none | `auth-flow`, login | `auth-flow`, login | `auth-flow`, login |

A server-confirmed `invalid` verdict is `auth-flow` in every case. `access: 'app'` only ever goes to a locally trusted session the server has not rejected. The unavailable cause (`browser-offline`, `waking`, `timeout`, `unhealthy`) is kept, and every `BackendFailureReason` is mapped explicitly (a new reason fails to compile instead of being reported as a timeout), so the UI never mixes "no network" with "server down".

**`checking-server` has two meanings.** A trusted session keeps the app mounted (`access: 'app'`, at most a quiet readiness indication); an untrusted session holds (`access: 'hold'`, nothing protected, nothing alarming). Callers must branch on `access`, never on `state === 'checking-server'` alone.

**The verdict is session-scoped.** It is set only from a real authenticated answer (a success, or a 401 for the current session), never from a health probe, and it belongs to one session: stored as a `ScopedVerdict` keyed by the token, read with `verdictFor(scoped, currentKey)` and written with `recordVerdict(current, response, currentKey)`. So user B never inherits user A's rejection, nothing survives sign-out, a late answer for A cannot change B, and a rejection is final for its session. 49B must store the verdict this way and test it through the real provider.

**Probe pacing** (`probeDelayMs`): 2 s growing 1.6x per unanswered probe to a 15 s cap, +-20% jitter, 1 s floor (unreachable with the current constants, kept as a guard; a broken random source cannot produce NaN). Pacing only; readiness is still decided by a real `ok` probe (`useBackendReadiness`, `probeBackendHealth`), and probes stay sequential.

**Evidence.** `launch/launchState.test.ts` (an exhaustive check over all 90 input combinations, pathological-token cases, scoped-verdict cases) and `launch/probeBackoff.test.ts`: 76 tests; 27 mutation checks, all killed except equivalents (the unreachable 1 s floor; the null-key guards in `verdictFor`/`recordVerdict`, which a string-vs-null comparison already covers). Real findings fixed: a NaN random source made the delay NaN, and `isSessionTokenValid` coerced a string or array `exp`.

### Launch Provider (Issue #49, phase 49B)

**Status.** Phase 49B: the React lifecycle that feeds `deriveLaunchState`. No visible UI change (nothing consumes the decision yet; 49C does), so a signed-in user, a signed-out user and the sign-in pages behave as before.

- **`LaunchProvider`** (`src/launch/LaunchProvider.tsx`, mounted in `App.tsx` above the routes) owns three things and renders nothing: ONE readiness probe, the session-scoped verdict, and the decision. `useLaunch()` (`launchContext.ts`) returns `{ decision, readiness }`. Render by `decision.access`, never by `decision.state` alone.
- **One probe.** The existing `useBackendReadiness` is the probe; there is no new health service. `BackendWarmup` shows the provider's answer when a provider exists (no second probe on `/login` and `/register`) and keeps its own probe, exactly as in #12, when rendered alone.
- **Pacing.** The hook takes an optional `ReadinessPacing`; the default (`FIXED_PACING`) is the #12 behaviour, unchanged. The provider passes `probeDelayMs` for the gaps and a slow background re-check (`backgroundProbeDelayMs`, about 30 s with +-20% jitter) after the wait ends in `error`, so a server that comes back is noticed without a click. In the background the phase stays `error` (never back to `waking`) and its cause stays current. Probes are sequential. Ten minutes of a dead server is about 20 requests (tested as fewer than 40, more than 10).
- **Verdict lifecycle.** The API client reports what the server said (`launch/sessionAnswers.ts`): a success for a request that carried a bearer token is `valid`, a 401 is `invalid`; sign-in, registration and password reset (`/api/auth/*`) and requests with no token never report. Every other API route is behind `requireAuth`, so a success is a real authentication. The provider stores the answer only through `recordVerdict` and reads it only through `verdictFor`, in memory, and drops it whenever the store's `sessionGeneration` moves, so even signing in again with the very same token starts at `unknown`. "Current" is read from the store when the answer arrives. An answer for any other session is ignored, and a rejection is final for its session.
- **Expiry.** A trusted session stops being trusted when its token expires even if nothing else changes: the provider re-classifies at the token's own `exp` (re-armed in steps; setTimeout caps at about 24 days). Server ready then means sign in; server down means the waiting room.
- **Known limits (49C).** After the server reported ready the provider does not notice it going down later (nothing feeds request failures into it yet), and it probes once per page load on every route including `/home`. 401 handling is unchanged (clear and redirect).
- **Evidence.** `LaunchProvider.test.tsx` (23 tests, real provider, hook, auth store and API client interceptors; only the health probe, IndexedDB and the redirect seam are replaced), plus hook pacing tests, background-delay tests and `sessionAnswers.test.ts`: 31 new tests. 14 mutation checks: 13 killed, 1 equivalent (answers for another session are also rejected at read time, a deliberate double guard). Client suite 65 files / 1360 tests; typecheck clean.

### Launch routing, waiting room and recovery (Issue #49, phase 49C)

**Status.** Phase 49C: the screens and the runtime recovery that consume the launch decision. The decision and its inputs are 49A and 49B, unchanged.

- **Routing obeys `decision.access`, in one place.** `ProtectedRoute` renders the page (`app`), `LaunchHoldPage` (`hold`: a quiet "checking" screen, nothing protected), `WaitingRoomPage` (`waiting-room`) or sends to `/login` (`login`); it has a compile-time exhaustive switch and no policy of its own. The four public sign-in routes (login, register, forgot, reset) are wrapped in `AuthEntryRoute`, which applies the SAME contract (`app` goes to the app (except on registration, to the allowed return path; see "Returning after sign-in"), `hold` the hold screen, `waiting-room` the waiting room, `login` the page), so an unverified session cannot use a sign-in route to step around the waiting room, and the pages themselves hold no launch policy and no redirect effect. `SmartEntryGate` uses the decision too. A session the launch does not trust can no longer bounce between a guard and a sign-in page. A trusted session opens the app from the first render even with the server down; "/" with an untrusted session reaches the same waiting room as "/dashboard".
- **Waiting room** is the only place an unverified session may go while the server is unavailable. It says why in plain words per cause (offline, waking, no answer, unhealthy), checks again automatically (the shared probe's pacing), has "Check now" (the same probe), "Play while you wait" (the existing data-free Task Tapper) and "Sign out" (clears the local session). When the server answers, the decision moves on by itself (an unconfirmed session goes to sign-in; the app is never opened for it) and the page unmounts: no reload.
- **Status line** (`LaunchStatusLine`, in `AppLayout`): one slim line for `offline-capable` only, saying the app keeps working, changes are saved on this device and will sync; "Check now" except when the browser itself is offline. "Play while you wait" opens the game on request (see "The cold-start game opens only on request"). It disappears by itself when the server is back. It never mentions sign-in.
- **Recovery without a click.** The provider counts `serverRecoveries`: the server coming back after being unavailable (including via "Check now"); a re-check that finds it healthy never counts. `useDashboardSync` re-runs its existing load (queue first, then a fresh read) when the count moves, with the count at mount as the baseline, so opening the dashboard never loads twice. No second queue or sync path.
- **Mid-session server loss** (`launch/serverTrouble.ts`): the API client reports an authenticated request that failed like an unreachable server (no response, or 502/503/504; not 400/401/403/404/409/500, not a cancelled request, not while the browser is offline, never a public `/api/auth/*` call). That only ASKS for one fresh probe, and only while the probe says ready, at most once per 30 s however many requests fail. The probe decides: healthy changes nothing the user can see; failing runs the normal wake-up and then the slow background re-check.
- **Route-aware probing.** The provider now sits inside `BrowserRouter`. The probe runs only where something uses the answer: any page once there is a session, and `/login`, `/register`, `/forgot-password`, `/reset-password` (each now shows the #12 warm-up; forgot/reset gained `BackendWarmup`). An anonymous visitor on `/home` or `/` asks the server nothing. The hook's new `dormant` phase (opt-in `enabled`, default unchanged) is mapped to "checking" in `serverStatusFrom`.
- **Decisions.** D5: no new state for empty local data (`trusted + unavailable` is `offline-capable`). D6: one waiting-room rule via `access`, applied by `ProtectedRoute` and `AuthEntryRoute`; an anonymous or rejected visitor of a sign-in route sees the page with its warm-up.
- **Known limits.** "Forgot password" still shows its neutral "code sent" message when the server cannot be reached (an existing enumeration guard). A quick re-check for a flaky request can briefly show the status line when the probe is slower than 1.5 s. (The dashboard "Unable to load tasks" box and the unused `useRedirectIfAuthenticated` hook were handled in 49D.)
- **Evidence.** 72 new tests: route-level through the real provider, guards, gate, all four sign-in routes, waiting room and status line (including every sign-in route for unverified + unavailable, unverified + checking, trusted, anonymous, recovery); provider lifecycle (failure policy, API-client reporting, recoveries); dashboard recovery; pure rules (`serverTrouble`, `probeRoutes`); hook `enabled`. 24 mutation checks: 23 killed, 1 equivalent (the status line's own state check is redundant with `unavailable` inside the layout). Checked rendered in a browser with the API blocked (desktop and mobile). Client suite 68 files / 1432 tests; typecheck clean.

### Calm copy and accessibility pass (Issue #49, phase 49D)

**Status.** Phase 49D: wording and accessibility on top of 49A-49C. No launch, auth or routing policy changed.

- **Dashboard.** When `useDashboardSync` fails with something that `looksLikeServerTrouble` (no response, timeout, 502/503/504) it sets a neutral info note instead of the red error: "Showing what's saved on this device..." with cached tasks, "Nothing is saved on this device yet..." without. The check uses the browser's CURRENT online state (`isOnlineRef`), so a request that fails because the browser went offline mid-flight is not reported as a server problem; while offline no request is made at all. A later successful load clears exactly that note (`unreachableNoticeRef`). A server that answers with a real error (for example 500) keeps the old error message.
- **Status line.** `LaunchStatusLine` is a permanent `role="status"` polite region; its text and "Check now" appear inside it only in `offline-capable`, so the change is announced. On phones the button is 44 px tall.
- **Waiting room.** The heading takes focus on arrival (existing); closing "Play while you wait" (button or Escape) returns focus to that button.
- **Removed.** `hooks/useRedirectIfAuthenticated.ts` (a search found no importers; routing uses `AuthEntryRoute`).
- **Evidence.** 13 new tests (dashboard notes, live region, focus return, offline invariant), 10 mutation checks (all killed), browser pass at 1280 and 320 px with the API blocked (no horizontal scroll, Tab order, Escape). Client suite 69 files / 1445 tests.

### The cold-start game opens only on request (Issue #49 follow-up)

**Invariant.** Entering the waiting or cold-start state never by itself makes the Task Tapper visible. Opening it is always a person's action: "Play while you wait". It holds everywhere the game exists: the dashboard status line, the waiting room, and the sign-in pages (below). Audit and root cause: project doc `audit-cold-start-game.md`.

- **What was wrong.** The dashboard (a trusted session, the working app) had its own trigger from Issue #13: `useDashboardSync.loadTasks` started a 3 s timer before the queue drain and the task fetch, set `coldStartPhase = 'waking'`, and `DashboardPage` opened the overlay from it. It knew nothing of the launch decision, so the status line ("you can keep working") and a modal game appeared together; it also fired for a slow queue on a healthy server, and reopened after the person closed it when a recovery reload restarted the timer.
- **Removed.** `showColdStart`, its effect and the overlay from `DashboardPage`; `ColdStartPhase`, `coldStartPhase`, the timer and the cycle ids from `useDashboardSync`. The load, the queue, the 49C recovery reload and the calm "unreachable" note are unchanged.
- **Explicit entry.** `LaunchStatusLine` has a "Play while you wait" button (every cause, including browser-offline; the game is data-free). The shared rule is `hooks/usePlayWhileYouWait.ts`: only a click opens it; closing it (Escape or the close button) returns focus to the button; nothing else can call `play`. `WaitingRoomPage` uses the same hook, its behaviour unchanged. The overlay is a sibling of the status line's live region, not inside it.
- **Recovery.** If the server comes back while the game is open, it closes with the overlay's own "Server is ready!" beat. "Came back" means the provider's `serverRecoveries` moved after the click (the baseline is taken at the click); a flicker of the status line (for example while "Check now" runs) neither closes it nor claims ready. A game the person closed never reopens.
- **The sign-in pages follow the same rule (second patch).** An anonymous visitor (a fresh or incognito browser: session `none`) is the sign-in flow in every server state, by the launch design: there is nothing to protect and nothing to sign out of, so the waiting room is not for them and the form always stays usable. Before this change `BackendWarmup` opened the game by itself at the first failed probe, and it was the ONLY thing on the page that said the server was waking (a visitor who never asked for a game saw it, and the message with it). Now `BackendWarmup` shows a calm notice while the server is waking ("The server is waking up, which can take a minute. Signing in will work as soon as it is ready.") in an always-mounted polite live region, with "Play while you wait" (the same `usePlayWhileYouWait`). Healthy servers show nothing. If the server answers while the game is open it closes with the "ready" beat; a failure closes it quietly and the existing `role="alert"` notice takes over; a re-check under way leaves it open; a closed game never reopens. The notice's style is `.warmup-notice` in `styles/app.css`.
- **Guard.** `test/gameOpensOnlyOnRequest.test.ts` keeps the ownership from drifting: only the waiting room, the status line and `BackendWarmup` may mention the overlay (the scan looks for the component's name, so either quote style, `import()`/`lazy()`, `require` and a re-export all count, and the overlay folder may not grow a barrel), and `DashboardPage` and `useDashboardSync` may not mention a cold-start phase. Every owner must render the overlay only as `playing && <ColdStartOverlay`, use `usePlayWhileYouWait`, wire `play` to a click, and keep no state of its own for the overlay; the hook turns the game on in exactly one place.
- **Evidence.** 21 net new tests: the real `DashboardPage` inside the real provider and layout (no dialog with the server down at 3 s, 10 s and a minute; none after a recovery with a slow reload; none for a slow queue on a healthy server; explicit open, Escape and focus; no reopen; the "ready" close), the status line, the waiting room (no dialog on entry, as the cause changes or on "Check now"), the source guard. The first three page tests fail on the previous code at the dialog assertion. 12 mutation checks, all killed. Checked in a browser (server never answering, then recovering). The review fixes added 4 tests (the flicker and recovery-count cases, a guard that pins the import forms it catches, and the no-barrel check) and 2 more mutation checks. Client suite 77 files / 1658 tests; typecheck clean.

### Insights trend model (Issue #48, phase 48A)

**Status.** Phase 48A only: `src/insights/trend.ts`, a pure model with no UI, no fetch, no storage and no new endpoint. Nothing consumes it yet; 48B (history reader), 48C (page) and 48D (polish) follow, each on request. Design and decisions D1-D5: project doc `design-issue-48.md`.

- **Boundary.** `GET /api/history` -> history reader (48B: source, local date, coverage) -> `DayPoint[]` -> this module -> Insights UI. The reader owns timezone and day-boundary interpretation; this module never decides what "today" is (the last point is today) and uses `Date.UTC` calendar arithmetic only.
- **`known`.** `true`: inside recorded history, a day with no completions is a real zero. `false`: nothing recorded; left out of totals, active days, averages and comparisons (numbers attached to it are ignored).
- **Outputs (`buildTrend(points, 7 | 30 | 90)`).** Window = last N days, previous = the N before (rolling, D2). Summary (completed, minutes, active days, best day; the most recent on a tie), comparison (deltas and a percentage, `null` when the previous period had none), weekly buckets aligned to the end of the window, weekday averages only with at least 4 known days of every weekday (leaders must average at least 1).
- **Status.** `no-history`, `no-activity`, `partial` (history begins inside the window, or the series is shorter than the range: `truncated`), `complete`; a broken series (gap, duplicate, out of order, bad date, negative or fractional counts) is `invalid`, never charted.
- **Comparison unavailable** (with a reason) unless both windows are complete and fully known: `previous-missing`, `no-previous-history`, `previous-incomplete`, `current-incomplete`.
- **Not here by design.** Streak (stays with the Growth Tree, D3), offline behaviour (48B, D4), the count/list disclosure (48C, D5).
- **Evidence.** 71 tests (calendar edges, validation, every status and comparison reason, 7/30/90, purity and a source guard), 23 mutation checks (22 killed, 1 equivalent: the day-of-month check in date validation is implied by the month check). Client suite 70 files / 1516 tests.

### Insights history reader (Issue #48, phase 48B)

**Status.** Phase 48B only: `src/insights/dayPoints.ts` (pure) and `src/insights/trendHistory.ts` (I/O). Nothing renders them yet; 48C (page) and 48D (polish) follow, each on request.

- **One request.** `historyService.getHistory(90, today)` on the existing `GET /api/history`. The server requires `endDate` to be the client's today and answers at most 90 days, so one request serves every range: 7 and 30 days (each with the equal window before it) and 90 days. A 90-day range has no earlier window to compare with; the trend model reports `previous-missing`. Changing that needs a server change (#47-F4), not done.
- **Read-only.** No PUT, no snapshot update, no reconcile, no queue, no change to `offline/history.ts`; the only state is a 60 s in-memory cache of the last server answer (keyed by account and local day, one shared request for concurrent callers, dropped when the account changes mid-request, never filled by a fallback). `invalidateTrendHistory()` is for the page to call after it changes completions.
- **Today.** The reader owns it: the device's local calendar day (`toLocalDateKey`), the same basis as every history request.
- **Known span.** A day is `known` from the first day with evidence of history onward (server `source` canonical or legacy, or an existing row from an older server; locally, a completion). Earlier days are unknown, not zero. Limit: only the fetched window is visible, so an account active long before the window and idle for the stretch before its first recent activity looks new, and those leading days are reported unknown. This fails toward "comparison unavailable", never toward a made-up number; fixing it needs the account start date from the server.
- **No catch in the reader, by contract.** `historyService.getHistory` never rejects: every transport or parsing failure is `null` (14 tests in `historyService.test.ts` prove it, including a thrown non-Error and a synchronous throw). The reader therefore has no try/catch, so a rejection would be a programming error that surfaces. The account check is account-scoped, not session-scoped: signing out and back in as the same user while a request is pending is not detected (no cross-account leak).
- **Fallback (D4).** Offline, or a server answer that is missing, of the wrong length, dates or order: the 7 days from `getWeekHistory` (including changes not yet synced), `coverage: 'device-only'` with a reason (`browser-offline` | `unavailable`). The page must say older history needs a connection.
- **Payload (measured on synthetic data of the real response shape).** 90 days raw JSON: 12 KiB empty, 29.5 KiB at 2 completions a day, 53 KiB at 5, 175 KiB at 20, 828 KiB at 100, 4.0 MiB at the server cap of 500. The server has no compression middleware (gzip would be 7.5 KiB at 5 a day, if the host compresses). Normal use is tens of KiB, so no counts-only endpoint is justified now.
- **Open for 48C.** Insights has two sources for "today" (this series and the 7-day store that feeds the cards); the page should read one.
- **Evidence.** 53 new tests (known span, broken answers, day boundary at 23:30 and 00:30, cache and TTL, single flight, account switching, offline and failure fallback, a strict-double guard that nothing is written, and 14 proving that historyService.getHistory never rejects), 25 mutation checks (all killed; one equivalent mutant was removed as dead code). Client suite 72 files / 1569 tests.

### Insights page (Issue #48, phase 48C)

**Status.** Phase 48C (approved): the Insights page now reads the trend model (48A) through the history reader (48B). 48D (polish) follows on request. Decisions D1-D5 and the design: project docs `design-issue-48.md`, `design-issue-48b.md`, `design-issue-48c.md`.

- **Order.** Activity (trend), Today at a glance, Open tasks (priority and tags), Growth tree (one heading, rendered by `GrowthTree`; the section is only labelled). `components/insights/TrendSection.tsx` and `BacklogBreakdown.tsx` were split out of `InsightsPage.tsx`; words are pure functions in `insights/copy.ts`.
- **Trend section.** Range 7 / 30 / 90 days (default 30, `aria-pressed`), a headline sentence, the comparison text, chips (completed, active days of known days, work done, best day), bars per day (7, 30) or per week (90), unknown days as dashed slots (never zeros), a "View as table" route with every number, and the weekday pattern only when it is clear (rules in the 48D section). The 7-day view keeps the day buttons and the selected day's task names (from the same rows as its count). The 90-day range has no comparison (no earlier window from the history endpoint).
- **States.** Loading skeleton (`aria-busy`); no history ("Nothing recorded yet..."); no activity; partial ("since your history began on ..."); offline or unreachable (the 7 days saved on the device, a plain note, 30 and 90 disabled); an unexpected reader failure or a series the model refuses: a calm "Try again".
- **One source for today (D5).** The last point of the series feeds Completed today and Work done today (the live task list only until the series loads). The Completed today list stays the live tasks and adds "N completed tasks are no longer in your list" when the count is higher. Insights no longer calls `getWeekHistory` itself (the reader does, only as the offline fallback). A successful toggle from a list invalidates the cache and reloads the series; a failed one touches nothing.
- **Removed or moved.** The streak chip (the streak stays with the Growth Tree, D3), the all-time completion rate (a snapshot of whatever tasks still exist; replaced by completed-in-range), the 7-sample weekday pattern, the "This week" label (the range is now explicit).
- **Not changed.** Today-at-a-glance cards and modals, the completion write path, `offline/history.ts`, the server.
- **Evidence.** 53 new tests (copy, section states, page integration including no `getWeekHistory` call, today from the series, the modal footnote and reload after a toggle), 20 mutation checks (all killed), browser pass at 1280 and 320 px (no horizontal scroll, 44 px range buttons on phones, chips two per row). Client suite 75 files / 1623 tests.

### Insights polish (Issue #48, phase 48D)

**Status.** Phase 48D (last phase of #48): rules, accessibility and layout. No data, API or server change.

- **Weekday pattern (`weekdayAverages`).** A best weekday is claimed only when it is clear: every weekday has at least `MIN_SAMPLES_PER_WEEKDAY` (4) known days, the best average is at least `MIN_BEST_WEEKDAY_AVERAGE` (1), at most `MAX_LEADING_WEEKDAYS` (3) weekdays tie, and the leaders average at least `MIN_LEADER_RATIO` (1.5) times the average of the OTHER weekdays. Otherwise `leaders` is empty and nothing is shown (a steady week has no best day). The sentence (`patternNote`) says "Based on N known days of history" (a count of known days, not a calendar span); the pattern reads the whole history, not the chosen range.
- **Accessibility (axe-core in a real browser, four themes, 1280 and 320 px, every state).** The 7-day view is a real list (`ul > li > button`; the button has no role, `aria-pressed` only); the headline is `aria-live="polite"`; colours use theme tokens (active range button `--color-primary-dark`, card labels and task durations `--color-text-secondary`, today's day label `--color-primary-dark`, the work-done card no longer fades); day buttons share the app focus ring. Known, outside Insights: the app header (brand and nav on the primary colour) and the floating XP orb fail contrast on every page.
- **Layout.** `.insights-page` is one column of at most `--insights-max-width` (440 px, centred). The Today cards are two columns and every card is left-aligned and top-aligned (the clickable ones are buttons, which centre their grid track unless told otherwise).
- **Evidence.** 10 new tests, 11 mutation checks (all killed), keyboard walk-through (range buttons, the seven days, cards, the table). Client suite 75 files / 1633 tests.

## AI Task Creation (Issue #22)

The browser no longer talks to the AI provider. `useAiTaskCreation` calls the backend through
`services/aiService.ts` (the shared `apiClient`, so it carries the normal Bearer token), and the
backend owns the Groq key.

- **Endpoint:** `POST /api/ai/parse-tasks` (`routes/ai.routes.ts` → `controllers/ai.controller.ts`),
  behind the existing `requireAuth` middleware — no second auth mechanism.
- **Request:** `{ prompt: string }`, non-empty after trimming, at most 2000 characters
  (`AI_PROMPT_MAX_LENGTH`, mirrored by the textarea's `maxLength`). Other fields are ignored; the provider,
  model, endpoint, temperature, `max_completion_tokens` and the reasoning settings are server constants
  (`utils/groqClient.ts`) and cannot be chosen by a caller. Validation runs **before** the provider is contacted.
- **Provider request (Issue #32):** model `openai/gpt-oss-120b` (Groq retired `llama-3.3-70b-versatile`
  on 2026-08-16). Body: `temperature: 0.2`, `max_completion_tokens: 2048` (the application-level output budget;
  `max_tokens` is deprecated and no longer sent; Groq's docs do not spell out how reasoning tokens count
  against it, so live validation should confirm 2048 is sufficient with reasoning enabled), `reasoning_effort: "low"` (the
  model default is `medium`; extraction is simple and low keeps latency and token use down) and
  `include_reasoning: false` (only `message.content` is read, so reasoning text is not requested).
  `reasoning_format` is never sent (unsupported on gpt-oss and mutually exclusive with `include_reasoning`),
  and there is no `response_format`, `stream` or `tools`: the prompt and the top-level JSON-array contract
  are unchanged, and `parseModelOutput` still rejects anything that is not an array (truncated or empty
  output becomes a safe 502).
- **Response:** `200 { tasks: [{ title, priority, dueDate?, estimatedMinutes?, tags, description }] }`
  (possibly empty). The server parses and sanitises the model output (`utils/aiTaskParser.ts`: at most 20
  tasks, bounded title/description/tags, real `YYYY-MM-DD` dates, valid minutes, priority defaults to
  `medium`); the client keeps its own defensive mapping to preview drafts, so the UX is unchanged.
- **Errors (all generic messages):** `400` invalid request; `429` provider rate-limited; `502` provider
  unavailable/auth failure/unexpected output; `504` provider timeout (20s); `503` `GROQ_API_KEY` not
  configured. A provider 401/403 is deliberately mapped to 502, never forwarded as 401 — the client's
  interceptor would otherwise log the user out. Provider error text is never returned or logged; logs hold
  only a failure category and upstream status, never the key, the prompt or generated content.
- **Config:** `GROQ_API_KEY` is read only on the server (`config/env.ts#getGroqApiKey`); it is documented in
  `halotasks-server/.env.example`, `.env.production` and the README. `server.ts` warns (does not refuse to
  start) when it is unset. `VITE_GROQ_API_KEY` was removed from the client env files and code; the client
  build needs no provider secret, and `src/test/noClientSecrets.test.ts` fails if a provider reference or
  key variable reappears in client source.
- **Rate limiting:** no reusable limiter exists in the repo. Per the issue, none was built here; the endpoint
  is bounded by authentication, the prompt cap, `max_completion_tokens` and the timeout. Per-user/IP limiting is the
  dependency on **Issue #23**.
- Prompt "today" is the server's UTC date (the browser previously used the UTC date too).

## Rate Limiting (Issue #23)

**Deployment assumption.** The backend runs as one long-lived Node process per deployment: Render is the
primary and Railway the backup (README), the client is on Vercel. The repo has no cluster/pm2/replica/Docker
configuration and nothing that runs two instances side by side. A process-local limiter is therefore
sufficient *for this topology*; it is **not** globally authoritative and must be revisited if the API is ever
scaled to several instances (see Known limitations). `docs/DEPLOYMENT.md` is referenced by the README but
does not exist, so this is inferred from the repo, not from a deployment document.

**Mechanism.** `middleware/rateLimit.ts` is a small fixed-window limiter; `config/rateLimits.ts` holds every
number; `middleware/rateLimiters.ts` assembles the limiters applied in the routers. No dependency was added
and no shared store (Redis or Mongo) is used. A limiter is a list of rules, each with its own counters; a
request is refused (429) if *any* rule is exhausted, the check happens before anything is consumed (a refused
request never uses up another rule's budget), and rules whose key cannot be derived (e.g. no e-mail in the
body) are skipped. Rules marked *refund on success* count the attempt up front, so parallel requests cannot
all slip under the limit, then give it back if the response is 2xx/3xx — only failed attempts keep their
slot. Memory is bounded: see *Capacity* below.

**Capacity (what happens when the store is full).** Each rule holds at most 20,000 distinct keys
(`RATE_LIMIT_MAX_KEYS`). Expired buckets are reclaimed lazily (once per window normally, at most once per
second while the store is full). A **live bucket is never evicted to make room**: evicting one would let
anyone who can mint many unique keys (random e-mail addresses, say) reset another client's active limit.
When a store is full of live buckets, a request whose key has *no* bucket is refused with the normal 429
(`Retry-After` = time until the earliest live bucket expires), and nothing else is charged for that refused
request. Requests for keys that already have a bucket are unaffected and keep accumulating and enforcing
their limits; an expired-but-unswept bucket is reused in place, so it needs no extra capacity. The trade-off
is deliberate: flooding a store is a denial of service against *new* keys for at most one window, not a
bypass of existing limits. Failing open for new keys was rejected because an attacker could fill the store
and then guess against a victim whose bucket does not yet exist. Filling a store costs an attacker many
distinct sources: one IP can only create as many buckets per window as the IP rule allows (30 login, 5
forgot-password, ...), so reaching 20,000 live account buckets needs on the order of hundreds to thousands of
IPs. Because freed capacity is noticed by a throttled sweep, it can be seen up to one second late.

**Limits** (fixed window; the (max+1)th request in a window gets 429):

| Endpoint | Rule | Key | Max / window |
|---|---|---|---|
| `POST /api/auth/login` | IP | client IP | 30 / 15 min |
| | account + IP (refund on success) | hashed e-mail + IP | 5 / 15 min |
| | account, any IP (refund on success) | hashed e-mail | 30 / 60 min |
| `POST /api/auth/register` | IP | client IP | 10 / 60 min |
| `POST /api/auth/forgot-password` | IP | client IP | 5 / 15 min |
| | account | hashed e-mail | 3 / 60 min |
| `POST /api/auth/reset-password` | IP | client IP | 10 / 15 min |
| | account (refund on success) | hashed e-mail | 5 / 15 min |
| `POST /api/ai/parse-tasks` | user (after auth) | user id | 20 / 10 min |
| | IP | client IP | 60 / 10 min |
| `POST /api/push/relay` | user (after auth) | user id | 60 / 5 min |
| `PUT /api/user/password` | user (after auth, refund on success) | user id | 5 / 15 min |
| | IP | client IP | 30 / 15 min |

Why these dimensions: IP-only limits are bypassed by spreading requests over IPs; account-only limits let an
attacker lock a victim out. Login therefore combines a per-IP limit (credential spraying), a per-(account, IP)
limit (one source hammering one account, without locking the real owner out from another IP) and a high
account-wide ceiling for distributed guessing — that last one *can* lock the owner out while an attack is
running, which is the accepted cost. Register has no secret to guess (and e-mail existence is already visible
through the existing 409), so it is IP-only. Reset-password guesses a 6-digit code valid ~20 minutes, hence the
strict per-account bucket (at most ~10 guesses per code lifetime). Relay fans one call out to every device a
user registered; the client calls it once per due reminder, so 60 per 5 minutes leaves room for bursts and
multi-device users, and a refused relay degrades silently (the local notification has already fired).
The #22 protections (prompt cap, `max_completion_tokens`, 20 s timeout) are unchanged and not duplicated.

**Not limited, deliberately:** task CRUD, tree, history and push subscribe/unsubscribe (authenticated, cheap,
bounded by body size and per-route validation). Unauthenticated floods against other routes are out of scope.

**Keys and privacy.** E-mail keys are the normalised address passed through a per-process random-salt HMAC;
counters never hold an address, password, reset code, token or prompt, and nothing request-derived is logged.
IP keys go through `normalizeIp` (Node's own `net` parsers, no dependency): every spelling of an IPv4-mapped IPv6
address collapses to the IPv4 address; IPv6 is bucketed by /64 (compressed, uncompressed, leading-zero and
mixed-case forms agree, and a zone id such as `%eth0` is ignored), so one machine cannot mint unlimited buckets
from its address block; anything that is not a valid IP (missing, malformed, `host:port`, `[::1]`) goes to one
shared `unknown` bucket rather than minting its own.

**Client IP / proxies.** `app.set('trust proxy', TRUST_PROXY_HOPS)` (default **0**: `X-Forwarded-For` and
every other forwarding header is ignored and the socket address is used). With N hops the N nearest
addresses are trusted and the client is the entry just beyond them, so anything a caller prepends to
`X-Forwarded-For` is never believed; `X-Real-IP`, `Forwarded`, `True-Client-IP` and `CF-Connecting-IP` are
never read. A malformed value fails fast at startup. Configure it per environment:

- **Local development: `TRUST_PROXY_HOPS=0`** (no proxy; also the default).
- **Render: `TRUST_PROXY_HOPS=1`.** Render's proxy appends the real peer address and, per a Render community
  thread (not official documentation), does not strip a caller-supplied `X-Forwarded-For`; that is why "trust
  everything" (`true`) would be spoofable and an exact hop count is used.
- **Railway: unverified — no value is claimed.** Railway staff state that its edge strips client-supplied
  `X-Forwarded-For` and that "you may see another hop", but the number of hops was not confirmed here. Verify
  on a Railway deployment before relying on IP limits there. Until then keep the value no higher than you can
  prove: too low merges clients into a shared bucket (fail-closed), too high lets callers choose their own.

Before this change `trust proxy` was unset, so
behind a platform proxy `req.ip` was the proxy's address and the old forgot-password limiter was effectively
one global bucket for all users. Production logs a warning when the value is 0.

**429 contract.** `429 { "message": "Too many requests. Please try again later." }` plus `Retry-After: <whole
seconds, >= 1>` (the longest remaining wait among exhausted rules). The same body is used by every limiter and
names no rule, key or count; no `RateLimit-*` headers are sent. The client already shows the server `message`
(login, forgot-password pages) and does not treat 429 as a logout (only 401 does).

**Account enumeration.** Forgot-password still answers the neutral 200 for known and unknown addresses. Its
address bucket counts the *submitted* address whether or not an account exists, so the point at which 429
starts and the body are identical either way (covered by tests that run known and unknown addresses through
the whole limit and compare). Login and reset-password buckets likewise count attempts for unknown accounts
exactly like known ones. The rate limit never changes which of the existing messages is returned below the limit.

**Replaced:** the in-controller `forgotAttempts` Map (5 / 15 min keyed on `req.ip`) was removed; the new
forgot-password IP rule keeps the same numbers.

**Known limitations.** State is per process and resets on restart (Render free tier spin-down included); with
several instances each would allow its own full budget. Fixed windows allow up to 2× the limit across a
window boundary. The account-wide login cap can be used to deny a specific owner for up to an hour. A shared
store is the follow-up if the topology changes (the existing MongoDB could back a TTL-indexed counter
collection; not built because it adds a database write to every login attempt and cannot be tested here
without MongoMemoryServer). The push endpoint-URL and unbounded-subscription concerns noticed during this work were addressed
in Issue #26 (see *Push Subscription and Relay Boundaries*).

## Push Subscription and Relay Boundaries (Issue #26)

All three push routes sit behind `requireAuth`; `relay` additionally keeps the Issue #23 per-user limiter
(unchanged, not duplicated). Input rules live in `utils/pushValidators.ts`; the endpoint is treated as
untrusted because the **server** later POSTs to it. Every failure is `400 { message }` and the message never
echoes a submitted value (endpoints are capability URLs).

**Subscribe** (`POST /api/push/subscribe`, body = `PushSubscription.toJSON()`):

| Field | Rule | Why |
|---|---|---|
| `endpoint` | string, ≤ 2048 chars, no whitespace/control chars, valid URL, **https**, no credentials, default port, host is a DNS name (no IP literal in any spelling — the URL parser normalises decimal/hex/octal IPv4 first — no `localhost`, no single-label or `.local/.internal/.localhost/...` names) | RFC 8030 requires https push services; real endpoints are 100–300 chars; blocks the obvious SSRF targets (loopback, private ranges, cloud metadata IP) |
| `keys.p256dh` | unpadded base64url, canonical, decodes to exactly **65** bytes | RFC 8291 uncompressed P-256 point; `web-push` enforces 65 too |
| `keys.auth` | unpadded base64url, canonical, decodes to exactly **16** bytes | RFC 8291 auth secret (`web-push` accepts ≥ 16; browsers send 16) |
| `expirationTime` | omitted / `null`, or an integer in `(now, 8.64e15]` ms | epoch-ms like a JS Date; an already-expired subscription is useless |

Only `endpoint`, `expirationTime` and `keys.{p256dh,auth}` are stored; anything else in the body is dropped.

**Dedup and the bound are atomic.** The controller never reads then writes, and never does a `$pull` followed
by a `$push` (the old code, which could leave duplicates under concurrent requests). It issues single-document
conditional updates, each atomic in MongoDB: (1) endpoint already stored → `$set` its element in place
(`pushSubscriptions.$`; position kept); (2) endpoint absent (`$ne` guard) → `$push` with `$each` + `$slice: -10`;
(3) step 2 matched nothing because a concurrent request stored the same endpoint first → refresh it.
Duplicates are therefore impossible, and `$slice` makes the array **never exceed 10** per user
(`PUSH_SUBSCRIPTIONS_MAX_PER_USER`): ten is generous for a personal task app and each entry costs one outbound
request per relay. At the limit the **oldest is dropped, the newest wins** (rather than rejecting), so a user
whose old endpoints went stale (reinstalled browser, cleared site data) can always register their current
device; an account already over the limit from before is trimmed to the newest 10 on its next new subscription.
A valid token for a deleted account gets 401 and nothing is stored.

**Unsubscribe** (`POST /api/push/unsubscribe`, `{ endpoint }`): the endpoint must be a non-empty string ≤ 2048
chars. URL shape is deliberately *not* required so a legacy entry can still be removed. Objects such as
`{ "$ne": "x" }` are rejected with 400 — previously they reached the `$pull` query and could delete every
subscription of the caller. Unknown endpoints remain a successful no-op (`200 { ok: true }`).

**Relay** (`POST /api/push/relay`, `{ title, body, tag? }`, validated before anything else):

| Field | Rule | Why |
|---|---|---|
| `title` | non-empty string, ≤ 100 | client titles are four fixed phrases (≤ 40) |
| `body` | non-empty string, ≤ 500 | a short template around a task title; task titles are capped at 200 (≤ ~270) |
| `tag` | optional (default `halotask-push`), string 1–200, no control chars | `halotask-<type>-<taskId>-<due date>` is ~100 |
| serialised payload | ≤ 3993 UTF-8 bytes | RFC 8291 plaintext limit; character limits alone don't guarantee it (multi-byte text, JSON escaping) |

Delivery: each subscription is attempted independently with `TTL: 3600` and a new **10 s per-delivery timeout**
so one slow or hostile endpoint cannot hold the request open. Response `200 { sent, failed, pruned }`
(`failed` is new and additive): `sent` = accepted by the push service; `pruned` = reported gone (**404/410**) and
removed in one `$pull`; `failed` = any other failure (429, 5xx, 401/403, 413, network error, unusable stored
keys) — those subscriptions are **kept** because they may recover. One failing endpoint never stops the rest,
and a failure while pruning is logged generically and reported as `pruned: 0` (the stale entries are retried on
the next relay) instead of turning a completed relay into a 500. Unchanged: `{ sent: 0 }` for no
subscriptions, `{ sent: 0, reason: 'vapid_not_configured' }` for a *valid* request when VAPID is unset (a
malformed request is now 400 in that case too).

**Logging.** Subscribe/unsubscribe log nothing. A failed delivery logs only the push service **host** and an
HTTP status (`[Push] Delivery failed (host fcm.googleapis.com, status 500)`); endpoints, p256dh/auth, payload
text and upstream error messages (which can echo them) are never logged.

### Push endpoint ownership (P8a)

An endpoint identifies a browser profile, not an account. After A signs out and B signs in on the same browser, both
arrays can hold the same endpoint, and nothing in `User.pushSubscriptions` says whose it is. The `PushEndpointOwner`
collection (`models/PushEndpointOwner.model.ts`, one document per endpoint, `{ endpointHash: sha-256 hex, userId,
updatedAt }`, UNIQUE index on `endpointHash`, no TTL) decides who may be sent a push at an endpoint. Every path goes
through `utils/pushOwnership.ts`:

- **Created in one place only: `subscribe`.** After storing the subscription on the caller, `takeOwnership` makes the caller
  the owner with one atomic upsert (last writer wins, exactly one record); a collision of two simultaneous first claims on the
  unique index is repeated once. The relay and any future delivery never create or claim a record. The copy another account
  may still hold in its own array is not edited (a `$pull` by one subscriber could delete the winner's entry in a simultaneous
  subscribe); it is inert because delivery requires the record.
- **Read by the relay.** `relay` sends only to stored subscriptions whose record names the caller. Unowned (legacy) and
  other-owned subscriptions are skipped; the response shapes are unchanged (`{ sent: 0 }` when nothing is owned). A failed
  ownership lookup is an error and nothing is sent (fail closed).
- **Released by the owner only.** `unsubscribe` and the 404/410 prune delete the record only where it names the caller. The
  prune releases ownership only after the subscription was really removed, so a failed prune is retried by the next relay.
- **Legacy subscriptions** (stored before P8a, no record) are unavailable until their browser calls `subscribe` again, which the
  dashboard does on its next visit with notification permission granted. Until then relayed reminders to that device stop;
  the device's own local notifications are unaffected. A password change empties the array, so records left behind are inert.
- **Client.** The ordinary sign-out releases this browser's endpoint on the SERVER, best effort (`releasePushOnSignOut`, bounded
  by 4 s, never awaited): a plain `axios` call carrying the token the person signed out with. **Cross-tab policy: sign-out never
  removes the browser-level subscription.** That subscription belongs to the whole browser profile and is shared by every tab,
  while the auth session, the generation counter and this module's state are per tab (no cross-tab auth sync), so a tab that
  signs A out could otherwise destroy the subscription a second tab, signed in as B, is using, and no per-tab check can
  prevent that. The server release is ownership-checked (`releaseIfOwner`), so it is safe when late, repeated, or after another
  account took the endpoint over (then a no-op). The bound stops the wait, not the work, so every step is guarded immediately
  before it: nothing runs once the bound has passed, while any session is active, or if ANY auth transition happened since
  sign-out (the release records `sessionGeneration` when it starts; `signOut` therefore ends the session first and starts the
  release after). The mirror image: `subscribePush` records the session generation and stops at every await boundary once it
  changed (it never sends a registration for a signed-out account). A subscribe request it had already SENT is NOT waited for
  any more: ordering is the server's job (next bullet), so the release goes out at once even when a subscribe request outlasts
  the bound. A session
  that ends by itself (expiry, rejected token) and "Use another account" on the invitation page do not release; the next
  account's `subscribe` takes the endpoint over.
- **Ordering by client sequence (P8a follow-up).** Every `subscribe` and `unsubscribe` the client sends carries `seq`: wall-clock
  milliseconds made strictly increasing per tab (`nextPushSequence`), so the order of CREATION decides, not the order of arrival
  (tabs of one profile share a clock; two tabs in the same millisecond can tie and the first to arrive wins). The sign-out release
  takes its `seq` when sign-out starts, before anything is awaited, so every subscribe of the ending session carries a lower one.
  Server side (`takeOwnershipOrdered`, `releaseOrdered`, `releasedAtOrAfter` in `utils/pushOwnership.ts`): the owner record keeps
  the `seq` of the request that set it and an owner write only matches a record that is older (or has no `seq`), otherwise the
  unique index rejects it and the request is `stale_owner`; and the release leaves a tombstone, `PushEndpointRelease`
  (`models/PushEndpointRelease.model.ts`, one document per endpoint hash and account, highest released `seq` via `$max`, UNIQUE,
  TTL 7 days), written BEFORE the owner delete, so a subscribe of that account with a `seq` not above it is ignored even when no
  owner record existed to delete. A subscribe re-reads the tombstone after its owner write and removes the record again if a
  release landed in between (and the stored copy), so every arrival order ends in the state the sequences dictate. A release
  deletes the owner record only if it names the caller AND was set by an older request. Each stored copy in
  `User.pushSubscriptions` also keeps the `seq` that stored it (`utils/pushStoredCopies.ts`): a sequenced store replaces a copy only
  if that is older, and a release removes a copy only through updates whose condition is part of the single update (`$pull` of
  `{ endpoint, seq: { $lt } }` and of `{ endpoint, seq: { $exists: false } }`), so there is no "check, then remove" window in which
  a newer subscribe could be undone. A stale request is answered `200 { ok: true, applied: false }`, never an error. `seq` is optional,
  but a request WITHOUT one (a tab still running a bundle that predates this) can never undo ordered state: a subscribe is ignored
  (`applied: false`) when the endpoint's owner record carries a sequence (whoever owns it) or this account has a release tombstone
  for it, and its owner write is itself guarded (`takeOwnership` only matches an unsequenced record, so a sequenced subscribe landing
  between its check and its write still wins); an unsubscribe deletes only an unsequenced owner record and removes only an
  unsequenced stored copy. The stored-copy writes of a sequence-less subscribe are conditional too (`storeForCaller` refreshes only a copy that has no `seq`, appends only an endpoint that is absent, and answers `applied: false`, not 401, when the endpoint already has a sequenced copy), so a sequenced copy can never be overwritten or stripped of its `seq`. Where nothing ordered exists it behaves exactly as before (arrival order, no tombstone, no `seq`). A
  sequenced value that is not a positive safe integer, or is more than a day ahead of the server clock, is a 400. Records written
  before this change have no `seq` and are replaced by any sequenced subscribe. Verified by in-memory doubles (every order of
  subscribe, release and another account's subscribe) and, CI-gated, by `tests/pushOrdering.realmongo.test.ts`.
- **Stated limits.** After an offline sign-out the old owner stays the owner of a LIVE endpoint until the next account subscribes
  from that browser (the browser subscription is no longer removed as a fallback). A release that never reaches the server (offline, tab killed) is still never recorded: ordering cannot order a request that was never sent. A tab left open on the old bundle cannot subscribe an endpoint this account released (until its tombstone expires, 7 days, or it reloads) and cannot unsubscribe state a sequenced client set; both are by design, the reload fixes them. A second tab of the SAME account loses
  its relay when the first tab signs out (the record is released) until that tab subscribes again (its next mount). A takeover
  and a relay in flight can cross within one request.

**SSRF boundary: where DNS names are checked (`utils/pushNetworkGuard.ts`).** Shape checks cannot see where a
DNS name points, so an attacker-owned name (or a rebinding one) resolving to `127.0.0.1`, `10.x`, or
`169.254.169.254` would otherwise get the server to POST inward. Delivery therefore passes `web-push` an
`https.Agent` whose `lookup` resolves the name and **refuses the connection if any returned address is not
public** (loopback, RFC1918, CGNAT, link-local/metadata, unspecified, multicast, reserved/documentation,
ULA/link-local/multicast IPv6, NAT64/6to4, and IPv4-mapped IPv6 of any of those). The address validated is the address the socket
connects to (no second resolution), which is what defeats DNS rebinding; TLS still verifies the certificate
against the original hostname, and `web-push` does not follow redirects. A mixed answer (public + private)
fails as a whole. The guard failure is an ordinary delivery failure: counted in `failed`, subscription kept,
log line is host-only.
- *What bounds time (precisely).* `web-push`'s `timeout: 10_000` is an **idle socket timeout**, not a total
  deadline. Node starts it when the socket object is created, which is *before* the DNS lookup finishes, so a
  delivery whose DNS never completes is still settled by it (`Socket timeout`; tested with the real `web-push`
  and a resolver that never settles). Two limits remain: it resets on any socket activity, so a slow-drip
  response can exceed 10 s in total; and it only abandons the request: `dns.lookup()`/getaddrinfo cannot be
  cancelled and would keep a libuv threadpool thread (shared with fs/crypto/bcrypt) busy. The guard therefore
  does not use `dns.lookup`: its default resolver is c-ares (`dns.Resolver`) with a per-attempt timeout
  (2 s x 2 tries) and a hard 5 s deadline after which `cancel()` aborts every outstanding query, so a stalled
  name leaves nothing running (tested against a silent UDP DNS server: it settles at the deadline and sends no
  further queries afterwards). A and AAAA are resolved once, in parallel, and only those validated addresses
  are handed to the socket. Trade-off: c-ares ignores `/etc/hosts` and nsswitch, so names that exist only
  there do not resolve; public push services are unaffected.
- *Why not an allowlist:* the hosts HaloTask meets are whatever the browser's `pushManager.subscribe` returns
  (the client sends no endpoint of its own): `fcm.googleapis.com` (Chrome/Edge/Brave/Opera),
  `updates.push.services.mozilla.com` (Firefox), `web.push.apple.com` (Safari), `*.notify.windows.com` (WNS).
  `web-push` itself only special-cases `fcm.googleapis.com`/`android.googleapis.com` and documents no host set.
  An exact list would break browsers/regions not on it (e.g. numbered WNS hosts, new providers), and a suffix
  list would be exactly the broad invented allowlist we avoid. The connect-time check needs no list and covers
  every provider.
- *What stays at subscribe time:* only shape checks (https, no credentials, default port, no IP literal in any
  spelling, no localhost/internal-style names). IP literals bypass DNS so they must stay rejected there; the agent
  guards names. The two layers are tested separately (`tests/pushNetworkGuard.test.ts`, `tests/pushRoutes.test.ts`).
- Not supported: `web-push`'s `proxy` option (it replaces the agent) and an `HTTPS_PROXY` in the delivery path;
  neither is used. Adding one would require re-establishing this guard at the proxy.

**Known limitations / follow-ups.**
- An attacker-controlled public hostname is still accepted at subscribe time and the relay will POST (a fixed,
  encrypted payload, blind) to whatever *public* server it names; only inward (private/internal) targets are
  blocked. Limiting delivery to known push services would need the allowlist this design deliberately avoids.
- Stored subscriptions are not re-shape-validated at relay time (the connect-time guard does apply to them); legacy entries over the new bound stay until the
  next new subscription trims them.
- Dedup is by exact endpoint string (hostname case variants of one endpoint are separate entries, bounded by
  the cap of 10).
- `subscribe`/`unsubscribe` have no rate limiter (Issue #23 left them out); they are now bounded by
  validation and the per-user cap.
- The concurrency and bound behaviour is tested against an in-memory model that emulates only the exact
  operations used and forces interleaving; MongoDB's own operator semantics (`$` positional update, `$ne` on
  an array path, `$push` + `$slice`) are not exercised until the Mongo-backed suite can run.

## Session Invalidation After Password Reset (Issue #27)

**Invariant.** After a successful password reset, every JWT issued before it is refused (`401`, the same body
as any other bad token). Only a token from a login *after* the reset works. No session is exempt: the reset is
unauthenticated (email + 6-digit code) and issues no token, so there is no session performing the reset to
preserve. The reset code is single-use even when two requests race with it.

**Model.** Still a stateless 7-day JWT sent as a Bearer header (no cookies, refresh tokens or session
collection). `User.tokenVersion` (integer, default 0) is the account's session generation; every token carries
the generation it was issued under as the `tv` claim.

| Moment | What happens |
|---|---|
| register / login | Token is signed with `tv = user.tokenVersion ?? 0`, taken from the **same read** that authenticated the caller |
| every protected request | `requireAuth` verifies the signature, then loads `tokenVersion` (`findById().select().lean()`) and accepts only if `(tv ?? 0) === (account.tokenVersion ?? 0)` |
| reset | One atomic `updateOne` filtered on `{email, resetPasswordTokenHash, resetPasswordExpiresAt > now}` that sets the new `passwordHash`, clears the code, **`$inc`s `tokenVersion`** and empties `pushSubscriptions`. `matchedCount !== 1` -> `400 Reset code is invalid or expired` |
| logout | Unchanged: client-side only (`clearAuth()`). There is no server logout; a token stays valid until the version changes or it expires |

**Rules that matter.**
- *The conditional update is the only authority.* The `exists()` read before it is a cost guard (skip bcrypt
  for an obviously wrong code) and decides nothing; code expiry, code consumption, the password change and the
  revocation succeed or fail together. Two simultaneous resets with one code: exactly one `200`, one `400`, one
  version bump.
- *Legacy compatibility, no migration.* A token with no `tv` and an account with no `tokenVersion` both read as
  `0`, so nothing signs anyone out on deploy. A legacy account's first reset takes it from absent to `1`
  (`$inc` creates the field), which kills its old tokens.
- *A login that straddles a reset fails closed.* It signs the version it read; if a reset committed in between,
  that token is already stale and the first request with it is a `401`. No locking around login.
- *One response for every rejection* (stale version, forged or expired token, malformed `tv`, deleted
  account): `401 { message: 'Invalid or expired token' }`. A missing header keeps its own `401 Authorization
  token is required`. A malformed `tv` (not a non-negative integer) is refused before any database read.
- *Fails closed.* If the lookup fails, the request is refused (`500 Internal server error`), never let
  through. An id that is not a valid ObjectId (`CastError`) is a bad token (`401`). A token for an account that no
  longer exists is a `401` (previously it passed).
- *Push subscriptions are part of the old session state.* A device registered under it would otherwise keep
  receiving the owner's reminders after the reset. Legitimate devices re-register by themselves: the dashboard
  calls `subscribePush()` on mount when notification permission is granted.

**Cost.** One indexed `_id` read with a one-field projection per authenticated request (previously none).
This is inherent to revoking stateless tokens; it is deliberately not cached, because a cache would reopen
the window the invariant closes.

**Client.** The existing 401 interceptor already clears auth and redirects to `/login`. The extra fix is in
`offline/queueProcessor.ts`: it used to treat every 4xx except 408/429 as permanent and discard the entry, so a
revoked token on reconnect wiped the whole offline queue (the interceptor clears the token on the first 401,
and every later entry then went out unauthenticated and was discarded too). Now a 401 stops the run and keeps
that entry and everything not yet attempted, in order; the queue syncs after the next login. History sync
already treated 401 as retryable.

**Keeping a queue means keeping it with its owner.** Requests carry whatever token is current, so a queue that
survives a forced sign-out must never be sent by the next account to sign in on that browser. The queue is
therefore stored per account under `sync_queue:<userId>` (the same convention as history, Issue #31): there is
no way to read or write a queue without naming whose it is, so isolation holds by construction rather than by a
filter that could be forgotten.
- `enqueueSyncAction` binds the owner when the action is *made*, not when the write eventually runs; with nobody
  signed in it rejects instead of queuing an unowned action.
- `processSyncQueue` binds the **session** — the owner *and* the token they are signed in with — at the start
  and uses the owner for every read and write, including the final write-back after a 401, when the interceptor
  has already signed everyone out.
- *The credential is bound to the request, not just checked beforehand.* A check such as "is the owner still
  signed in?" before calling the service is a time-of-check/time-of-use race: the service builds the request a
  moment later and (for ordinary callers) reads whichever token is current *then*, so an account switch landing
  in that gap would have sent A's queued mutation with B's token. Every queue request therefore carries
  `{ session }` (`taskService.create/update/deleteTask(…, { session })`), and the request interceptor in
  `services/api.ts` verifies the store against it and applies **the bound token** in one synchronous step — no
  `await` sits between "verified" and "header set". If the signed-in account or token is no longer the bound
  one it rejects with `SessionChangedError` and nothing is sent; the processor stops and keeps that entry and
  everything not yet attempted for the owner. Requests made without a session behave exactly as before. The
  per-iteration check in the processor is only an early exit; the interceptor is the guard.
- If the account changes while a request is in flight, that request has already left as the owner and is done;
  its result is not fed into the new account's screen or task cache (the `onTask…` callbacks are skipped), and
  no further entry is sent.
- Another account signing in processes only its own queue; the first account's entries wait for it.
- *Legacy:* the old single `sync_queue` key recorded no owner and cannot be attributed (a different account may
  have signed in since), so it is never read, sent or assigned to anyone. It is removed once, with a console
  warning that says how many actions were discarded. This is the same rule history used; a pending offline
  change made before this deploy is lost, which is the price of never guessing an owner.

**Known limits.**
- A request that already passed `requireAuth` when the reset committed runs to completion (bounded by that one
  request); the next request is refused.
- Password reset is the only revocation boundary. Anything that later changes the password (a
  change-password endpoint) must perform the same atomic `$inc`.
- The task cache (`offline/cache.ts`, key `tasks`) is still one global IndexedDB key, so until the next
  account's first fetch replaces it a browser can briefly show the previous account's cached tasks, including
  tasks created offline. Unchanged and out of scope; the queue no longer shares that problem.
- `enqueueSyncAction` needs `useAuthStore.user` (not just a token) to know whose queue to use, like history. If
  the stored user record were corrupt while the token is valid, creating a task offline fails loudly instead of
  being queued unowned.
- Express is 5.x (5.2.1), so a rejected promise from the async `requireAuth` is forwarded to the error handler
  (500) rather than hanging; `requireAuth` also handles its own lookup errors explicitly.
- Settings -> "Change password" used to send a signed-in user to `/forgot-password`, which redirects authenticated
  users to the dashboard (so the control did nothing useful). Replaced by the real flow in Issue #46 (section below).

**Tests.** `tests/sessionInvalidation.test.ts` (Mongo-independent, real app, in-memory `User` double with
snapshot reads, an atomic conditional `updateOne`, and gates for the double-reset and login-straddles-reset
interleavings); real-MongoDB round trip in `tests/api.routes.test.ts` (needs `mongodb-memory-server`'s
downloaded binary); client `offline/queueProcessor.test.ts` (401 handling and cross-account isolation
against the real per-account storage and auth store), `offline/queueProcessor.credentials.test.ts` (the real
task service and API client against a recording adapter: which token each queued create/update/delete actually
carries, and that a switch of account or token between the ownership check and the request, or while it is in
flight, sends nothing as the wrong account) and `offline/syncQueue.test.ts` (storage isolation, owner binding,
legacy purge). The history, AI, push and rate-limit route
suites mint legacy-shape tokens (no `tv`) and stub the version lookup at 0, which doubles as coverage that
legacy tokens keep working.

## Changing the Password While Signed In (Issue #46)

A signed-in user can change their own password. Before this the Settings button led to `/forgot-password`, which redirects authenticated users to the dashboard, so the only way was to sign out and use the email reset. The reset flow is unchanged. Decisions D1-D12 of `claude/audit-issue-46.md` (implemented with the recommended values; D5, D7 and D8 were open questions, see the record `claude/design-issue-46.md`).

**Server: `PUT /api/user/password`** (`controllers/user.controller.ts`, behind `requireAuth` + `changePasswordLimiter`). Body `{ currentPassword, newPassword }`, strings. The account is the authenticated one.

| Case | Answer |
|---|---|
| no / stale token | `401` (as everywhere) |
| body not an object, field missing, empty or not a string | `400` |
| new password shorter than `PASSWORD_MIN_LENGTH` | `400 PASSWORD_TOO_SHORT` |
| wrong current password | **`403 INVALID_CURRENT_PASSWORD`**, never 401: the client signs out on ANY 401 |
| new password equals the current one (`bcrypt.compare`, so passwords sharing bcrypt's first 72 bytes count as equal) | `400 PASSWORD_UNCHANGED` |
| a concurrent change or reset replaced the hash first | `409 PASSWORD_CHANGED_ELSEWHERE`, nothing written |
| too many failures | `429` |
| success | `200 { token, user, message }` |

**The write.** One `findOneAndUpdate` filtered on `{ _id, passwordHash: <the hash just verified>, tokenVersion: <the version read with it> }` (both pinned, locked D3; a legacy account whose `tokenVersion` is absent is matched with `$in: [0, null]`, because a plain `0` would not match a missing field). Every change and reset replaces the hash (fresh salt) today, so the hash alone would already serialise writers; the version is pinned as well so the session generation this endpoint moves is an explicit part of the guard and stays safe if a future operation bumps it without replacing the hash. A concurrent writer makes this write match nothing. The same update sets the new hash, `$inc`s `tokenVersion` (every other session, and this device's old token, are refused from now on), `$unset`s any outstanding reset code and empties `pushSubscriptions` (devices that were signed out must not keep receiving reminders; this one registers again). The returned token is signed with the `tokenVersion` of the document the write returned, never a second read, so this device stays signed in. bcrypt hashing happens before the write.

**Notice.** After the commit a "password changed" mail goes to the account's own address through the shared email service with the `definite-only` policy, best effort: failure never changes the answer, and neither passwords nor tokens are in it or in a log.

**Rate limit.** Per user 5 failures per 15 minutes (a success is refunded) plus 30 per IP per 15 minutes; process-local like every limiter. Login's own limits do not see these guesses, hence a separate limit. The limiter runs before the password is checked.

**Client** (`components/settings/ChangePasswordForm.tsx`, `services/api.ts`). Three fields (`PasswordInput`), validated locally (required, minimum length, different, matching) with the server as authority; online only: offline the button is disabled and nothing is queued, cached or retried; the fields live only in component state and are cleared after every attempt. On success the session is replaced (`setAuth` with the returned token and user, `sessionGeneration` +1) and, when notification permission is granted, `subscribePush()` registers the device again. `runSessionSwap` wraps the request and the swap: the server revokes the old token the moment it commits, the client only swaps when the answer arrives, so a stray request of the old session in between is answered 401; while a swap is in flight such a 401 neither signs out nor tells the launch provider the session is invalid (the change request itself, marked `sessionSwap`, keeps the normal rule, so a genuinely dead session still signs out). After the swap, old requests are stale by session generation. Queued offline work is bound to the old token and refused before sending (`SessionChangedError`, entries kept); the next drain uses the new token. If the answer never arrives the old token is dead anyway: the message says to sign in with the new password. A person who forgot the current password is told to sign out and use "Forgot password" (a link would bounce a signed-in user to the dashboard).

**Not changed (D11).** 2FA, a session list or "sign out other devices", account deletion, email change, strength meter, a password maximum (bcrypt's 72-byte truncation is pre-existing in register and reset too), a server logout, cross-tab token sync (other tabs of this browser sign out at their next request).

**Evidence.** Server `tests/changePassword.routes.test.ts` (30 tests, real app with an in-memory `User` double that throws on any unexpected operator, field or filter key); `tests/changePassword.realmongo.test.ts` (6 tests: the write against real MongoDB, a non-zero tokenVersion matched exactly, 8 simultaneous changes apply exactly once, reset vs change races): NOT run here (typechecked only), CI is the gate. Client `ChangePasswordForm.test.tsx` (26, incl. label association), `api.passwordChange.test.ts` (7). Mutation checks: twelve server and twelve client mutants, all caught (wrong password as 401, filter not pinned, tokenVersion dropped from the filter, no tokenVersion bump, token of the old generation, reset code or subscriptions kept, plaintext "unchanged" check, notice failure propagating or logging secrets, no refund, wrong email policy; logout, invalid report or sticky guard during a swap, the change's own 401 suppressed, no `setAuth`, fields kept, offline not blocked, unconditional push, form outside the swap, 403 mapped to "session ended", same-password check dropped, input id not forwarded so the labels point at nothing). NOT proven: real-browser behaviour of the token swap across tabs, real push re-registration, real SMTP/Brevo delivery of the notice.

## MCP Phase 1: Read-Only Model Context Protocol Endpoint (Issue #66)

`POST /mcp` (Streamable HTTP, stateless) lets an MCP client read the signed-in user's tasks. Full description, limits and the
open authentication decision: `halotasks-server/docs/mcp.md`. What matters for the rest of the code base:

- **Opt-in.** Mounted only when `MCP_ENABLED` is exactly `true` (`config/env.ts isMcpEnabled`); lazily `import()`ed from `app.ts`, so
  with the flag off the route module and the ESM-only SDK are never loaded (the CommonJS build loads the SDK with a native dynamic
  `import()`, so it needs only the SDK's own floor, Node >= 20; verified on 20.20.2 and 22.23.5, CI runs 22). A load failure is logged once and `/mcp` fails closed; the rest of the API is unaffected.
- **Order**: `requireAuth` (existing JWT + `tokenVersion`) -> `mcpLimiter` (per user 120/min, per IP 300/min, `mcpUser`/`mcpIp` in
  `config/rateLimits.ts`) -> handler. The authentication is the login JWT (interim, see the doc): a leaked token is the whole session.
- **Scope**: `mcp/scope.ts personalScope(userId)` is built from the authenticated identity; tool input can never name an owner. Tool handlers
  (`mcp/server.ts`, the route) import no model; `mcp/readService.ts` is the only database access, read-only, every query carrying the owner,
  with an allow-list `select` (never `userId`, `completionId`, `appliedMutations`, `clientKey`, `reminderSent`).
- **Summary dates** follow #41/#42: day in the account's zone (UTC if unset), timed tasks by exact deadline; never `dueDate < now` as instants.
- **Not built**: write tools, project scopes, per-client revocable credentials/OAuth, dependencies/comments (no such models).
- **Drift guard**: `taskValidationMessages.drift.test.ts` reads the server source (`projectTaskValidators.ts`, `requestBody.ts`, `services/projectTasks.ts`) as text and fails if a pinned validation message or the due-date-removed message no longer matches it. Not a contract; the real fix is to add the messages to the contract file.
- **Tests**: `tests/mcp.routes.test.ts` (33), `tests/mcp.flag.test.ts` (17; the opt-in, isolated per case) with 19 mutants caught and `tests/mcp.readService.realmongo.test.ts` (CI gate).

## API Security Headers (Issue #28)

The API sends a small, deliberate set of browser-hardening headers from `src/middleware/securityHeaders.ts`
(no Helmet, no new dependency; a generic Helmet config would have had most of its defaults switched off anyway).
Express/API only: the client is served by Vercel, and its security headers (`vercel.json`, a client CSP) are a
**separate concern** and a separate future issue.

| Header | Value | Sent |
|---|---|---|
| `X-Content-Type-Options` | `nosniff` | always |
| `Referrer-Policy` | `no-referrer` | always |
| `Content-Security-Policy` | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` | always |
| `X-Frame-Options` | `DENY` | always |
| `Strict-Transport-Security` | `max-age=15552000` | only when `NODE_ENV === 'production'` |

`app.disable('x-powered-by')` removes `X-Powered-By: Express`.

**Order matters.** `app.use(securityHeaders())` is the first middleware, before `cors()`. `cors()` answers a
preflight itself and never calls `next()`, so headers mounted after it would be missing from the preflight 204.
Placed first, every response carries them: normal, preflight, 401/400/404/413/429 and the 500 from the error handler.
The middleware touches no other header and never ends the request, so CORS, ETag/304 and bodies are unchanged.

**Why the choices.**
- *CSP is intentionally minimal and inert.* The API returns JSON, an empty 204 and one tiny `text/html` string
  (`GET /`). It renders and loads nothing, and CSP does not apply to `fetch` responses, so the policy only restricts
  that one HTML response ("nothing may load or embed this"). A script/style policy would protect nothing here: the
  pages that run script are served by the client's host, which this header cannot reach.
- *`X-Frame-Options` is a compatibility fallback* for browsers that ignore `frame-ancestors`.
- *HSTS is production-only* (local development is plain HTTP). It is not gated on `req.secure`, because TLS is
  terminated upstream (Render/Railway) and `req.secure` depends on `TRUST_PROXY_HOPS`, so it cannot be trusted to
  say "this is HTTPS". It is emitted unconditionally in production.
- *`includeSubDomains` and `preload` are omitted on purpose:* the API lives on a shared platform domain, where they
  are meaningless or risky, and both are hard to undo. 180 days is the chosen lifetime.
- *`Cache-Control` is not part of this issue.* It would change caching behaviour rather than harden headers; the
  existing ETag/304 behaviour is preserved (and tested).
- *Not added:* COOP/COEP/CORP, `X-XSS-Protection`, `Permissions-Policy`, `X-DNS-Prefetch-Control`,
  `X-Download-Options`, `Origin-Agent-Cluster` (irrelevant to a JSON API, deprecated, or a risk to legitimate
  cross-origin use that CORS already governs).
- CORS is unchanged, including the fail-closed production fallback and `credentials: true`.

**Tests.** `tests/securityHeaders.test.ts` covers exact values, nothing extra, and HSTS by `NODE_ENV`.
`tests/securityHeadersRoutes.test.ts` imports the real `src/app.ts` (only models and web-push mocked) and asserts the
headers on GET /, 404, the CORS preflight (the regression guard for the placement), 401, malformed-JSON 400,
413, 429 (with `Retry-After`), 500 and an authenticated 200, under production, development and unset `NODE_ENV`.
After a deploy, confirm with `curl -sI https://<api-host>/` (HSTS present, no `X-Powered-By`).

## MongoDB Connection and the DNS Fallback (Issue #20)

**Flow.** `server.ts` checks `JWT_SECRET`/`MONGO_URI` are present, validates every MongoDB setting with
`getMongoConfig()` (`config/env.ts`), registers the crash handlers, then awaits `connectDB()`
(`config/db.ts`) **before** `app.listen`. A failed connection exits non-zero via `exitWithFatalError`; there is
no retry loop (the platform restarts the process), and Mongoose buffering/reconnect settings are the defaults.

**Settings** (all validated before any DNS or network work; error messages never contain `MONGO_URI` or its credentials; the timeout and DNS-server errors do quote the offending value, which is a number or an IP-shaped string):

| Variable | Meaning |
|---|---|
| `MONGO_URI` | required; must start with `mongodb://` or `mongodb+srv://` |
| `MONGO_SERVER_SELECTION_TIMEOUT_MS` | optional; whole ms, 1000–120000, default **15000** (was the driver's implicit 30000 per attempt) |
| `MONGO_DNS_SERVERS` | optional; comma-separated literal IPs (`ip`, `ipv4:port`, `[ipv6]:port`) for the SRV fallback; unset, empty or whitespace-only → `8.8.8.8,1.1.1.1`; a separator with no entries (`,` or ` , `) is the explicit way to disable the fallback |

**Why the DNS fallback exists — do not remove it as "cleanup".** On some hosts the platform resolver refuses SRV
queries (`querySrv ECONNREFUSED`), so a `mongodb+srv://` Atlas URI cannot be resolved and the app cannot start,
although the same URI works through a public resolver. On exactly that error (SRV URI, `code ECONNREFUSED`,
`syscall querySrv`) `connectDB` retries **once** with the fallback resolvers. Other errors (ENOTFOUND, ETIMEOUT,
server selection, auth, direct URIs) are rethrown unchanged.

**`dns.setServers()` is process-wide.** It changes the resolver for every `dns.resolve*` caller in the Node
process, not for one connection. The code therefore fences it in:
- applied only for the single fallback attempt, with the original servers captured immediately before and restored
  in `finally` whether the attempt succeeds, fails or throws; a failed restore is logged as CRITICAL and never
  replaces the real error;
- never overlapped: concurrent `connectDB()` calls share one in-flight attempt. (Before, a second overlapping call
  would have captured the *fallback* servers as "the originals" and could have left them installed permanently.)
  An attempt that settles clears the slot, so a later call retries normally; an already-connected call is a no-op;
- confined to startup: `connectDB()` is awaited before `app.listen`, so no request handler runs during the window
  (at most one server-selection timeout). Keep it that way; do not call it from a request path.
Established connections use `getaddrinfo` (`dns.lookup`), which `setServers()` does not affect. Known limit: the
driver re-resolves SRV records only for sharded topologies (every 60 s); after the override is restored such a
re-resolution would use the platform resolver again. A private `dns.Resolver` (no global mutation) would remove the
process-wide side effect entirely but means resolving SRV/TXT ourselves and building the direct URI — a larger change,
deliberately not done here.

**Also in this change.** Success is confirmed from `mongoose.connection.readyState === 1` (a probe showed two
overlapping `mongoose.connect()` calls where one settled and logged "connected" at `readyState` 0). Logging names only
the path (SRV / direct / SRV via fallback DNS), the timeout and an error's name/code — never the URI, host, user or
password. The final fatal log (`exitWithFatalError`) still prints the driver error object as before; in the cases
probed it contains the SRV hostname but no credentials.

**Tests (no Atlas, DNS or network).** `tests/mongoConfig.test.ts` (validation) and `tests/mongoConnection.test.ts`
(`connectDB` with injected `connect`/`getDnsServers`/`setDnsServers`/logger: normal path and timeout option,
validation-before-network, fallback selection, DNS install/restore ordering on success, failure, a throwing install
and a throwing restore, 6 failing startups in a row, concurrent callers, the readyState check, secret-free logs, and
one test against the real `node:dns` state). Not covered because it needs real infrastructure: an actual Atlas
connection, a real refused-SRV resolver, and `server.ts` itself (it runs on import); `tests/api.routes.test.ts`
still needs MongoMemoryServer's binary.

## Request Boundaries and Auth Types (Issue #21)

**Principle.** A TypeScript cast is not a runtime check. Two places used to rely on one: the JWT payload
(`jwt.verify` result cast to a claims type) and `req.body` (destructured with `as`). Both are now checked at
runtime, with small functions rather than a validation framework.

**JWT payload** (`utils/authToken.ts`). `parseTokenPayload(decoded)` returns the claims or `null`: the payload
must be a plain object; `userId` a non-empty string; `email` and `name` strings; `tv` absent (counts as 0) or a
non-negative integer (`null`, strings, fractions and negatives are rejected). Extra claims are ignored.
`requireAuth` calls it right after `jwt.verify` and **before** the `tokenVersion` database read; a rejected
payload gets the same generic `401 Invalid or expired token` as any other bad token. `JWT_ALGORITHM` (`HS256`)
is used by both `jwt.sign` (auth controller) and `jwt.verify` (`algorithms: [JWT_ALGORITHM]`), so `alg: none` and
other algorithms are refused. The scheme match stays case-sensitive (`Bearer `); lowercase is a 401.

**`AuthenticatedRequest` and `authenticated()`** (`middleware/auth.middleware.ts`). Protected handlers declare
`req: AuthenticatedRequest` (`user: { id, email, name }`, non-optional) and are registered as
`router.get('/', authenticated(handler))`. Express's `RequestHandler` takes a plain `Request`, so the adapter does
the narrowing with a runtime check; if a protected route is ever wired without `requireAuth` it answers
`401 Authorization token is required` and the handler does not run. The global `req.user` stays optional because
public routes exist. The guard checks the whole `AuthenticatedUser` shape (non-empty string `id`, string `email`, string `name`).
Every protected handler, including the AI one (which does not read `user` yet), takes `AuthenticatedRequest`, so a
handler left unwrapped is a compile error.

**Request bodies** (`utils/requestBody.ts`). `isPlainObject`, `BODY_MUST_BE_OBJECT` and
`readRequiredStrings(body, keys, { required, notStrings })`. Express 5 leaves `req.body` undefined with no JSON
body (a destructuring cast then threw a 500). Register, login, forgot-password, reset-password, task create/update
and tree PATCH now answer `400 Request body must be a JSON object.` for a missing/array/primitive body, and the
four auth handlers answer `400 ... must be strings` for non-string fields. Existing "required" messages are
unchanged. The three validators that carried private `isPlainObject` copies import the shared one. This is the
whole abstraction: it has seven-plus real call sites, and no schema library was added.

**Test configuration.** `tests/testConfig.ts` exports `TEST_JWT_SECRET`, an unmistakably fake `TEST-ONLY` value
used by the suites that sign tokens. It is not a template for production: `.env.example` leaves `JWT_SECRET`
blank, and `tests/testConfig.test.ts` fails if anything under `src/` imports `tests/` or contains the secret.

**Tests.** Mongo-free suites: `authToken`, `requestBody`, `authBoundary`, `taskRoutes`, `bodyBoundaries`,
`authInput`, `testConfig`. `api.routes.test.ts` still uses `MongoMemoryServer` and needs the binary download.

**Intentionally unchanged.** Reset-code lifetime, hashing and storage; rate limits; task field validators;
pagination; demo-mode reset-code logging (it is not gated on `NODE_ENV`; noted, out of scope).

## Backend Readiness and the Pre-login Cold Start (Issue #12)

A sleeping host (Render's free tier) can be cold before anyone has a session, so the login and register pages get the Task Tapper cold-start experience too. It is driven by real readiness probes, needs no session, and loads no protected data.

- **Server:** `GET /api/health` (`routes/health.routes.ts`, mounted before every authenticated route in `app.ts`). `200 { status: 'ok' }` when `mongoose.connection.readyState` is connected; `503 { status: 'unavailable' }` when the process serves but the database is not connected. Public, `Cache-Control: no-store`, GET only, and the body is only `status`: no user, task, version, environment or error detail. It reads the live connection state on every request, not the state at startup. **Startup limit:** `server.ts` awaits `connectDB()` before `app.listen()`, and a failed boot connection exits the process, so the endpoint is not served at all while the database is still connecting at startup. A sleeping Render host therefore gives no usable response (or a gateway error) until the process is listening, which the client counts as `no-answer`. The `503` branch is for a process that is already serving whose connection later drops (Mongoose reconnecting); the endpoint cannot report startup progress.
- **Probe:** `services/healthService.ts` `probeBackendHealth(signal)` returns `'ok'` (200 + `status: 'ok'`), `'unhealthy'` (the backend's own `status: 'unavailable'`) or `'no-answer'` (no response, a timeout after 10 s, a gateway error page, any other body or status, including a 404 from a backend without the endpoint). Both outcomes are exact status AND body pairs (`200 { status: 'ok' }`, `503 { status: 'unavailable' }`); a pair that contradicts itself (`200 { status: 'unavailable' }`, `503 { status: 'ok' }`) is `no-answer`, so a misconfigured proxy's reply is never mistaken for the application's own health signal. It uses plain `axios` with the API's base URL, NOT `apiClient`: no Authorization header, no session binding, and a response can never sign anyone out.
- **Hook:** `hooks/useBackendReadiness.ts`, phases `idle | checking | waking | ready | error`. `ready` is reachable only through a probe that returned `ok`; no timer ever declares the backend ready. A probe loop runs on mount (so a refresh or a direct visit to `/login` or `/register` starts again from scratch). Probes run ONE AT A TIME: a second is never started while one is unanswered, with a 2 s pause after each probe settles. An unanswered probe is cut at 10 s, so while the host is not responding the effective spacing is up to about 12 s, not 2 s; it is only that fast when the backend answers quickly with a not-ok reply. The budget is checked when a probe settles, so a failed wait is reported at about 90 s, and at most roughly 102 s when probes hang. The warm-up appears when the first probe is slower than 1.5 s or any probe comes back not-ok, so a backend that answers at once shows nothing and the page behaves exactly as before. While the browser is offline it stays `idle` and probes when `online` fires. Unmounting aborts the in-flight probe and stops the loop.
- **Failure vs cold start:** nothing healthy within 90 s is `error` with reason `timeout` (down or unreachable, not just slow); 3 consecutive `unhealthy` answers (a no-answer in between resets the count) is `error` with reason `unhealthy` (the process is up but cannot reach its database). Fewer unhealthy answers, or a no-answer, count as still waking. The constants (`SLOW_PROBE_MS`, `RETRY_DELAY_MS`, `WAKE_BUDGET_MS`, `MAX_UNHEALTHY`) are exported next to the hook; they set polling cadence, when the UI appears and how long to wait, never readiness.
- **UI:** `components/BackendWarmup.tsx` is mounted in `LoginPage` and `RegisterPage`. It reuses `components/dashboard/ColdStartOverlay` unchanged (`waking` while probing, the "ready" beat on `ok`, a quiet close on `error`, and the existing early dismiss). Originally the overlay opened by itself when the backend was waking; it now opens only from a "Play while you wait" button in the waking notice (see "The cold-start game opens only on request"), and reads nothing from the auth store, the task store or any authenticated endpoint. "Proceeds automatically" means the overlay closes and the form is available; nothing is ever submitted for the user. Dismissing the overlay early does not suppress a later failure notice. On failure it shows a `role="alert"` notice with wording that differs by reason and a "Check again" button; the notice never disables the form. A failed login while the backend is healthy still shows the normal login error.
- **Not changed (then):** the dashboard kept its own trigger (a 3 s timer on its data request, in `useDashboardSync`). That trigger was removed in the cold-start game follow-up (see "The cold-start game opens only on request"); the sign-in pages here opened the overlay by themselves, by this issue's design; they too now open it only on request (second patch of that follow-up). `ColdStartOverlay` still lives under `components/dashboard/`. The forgot-password and reset-password pages were not wired in this issue; Issue #49 later wired them (they now show the same warm-up through `BackendWarmup`).
- **Deploy order:** ship the server first. A new client against a server without `/api/health` sees a 404, which is `no-answer`, so it would show the warm-up for up to 90 s and then the timeout notice (the form stays usable throughout).
- **Verified / not verified:** unit and component tests cover the probe classification, the hook's phases and failure reasons, the overlay and notice, and both pages (see `healthService.test.ts`, `useBackendReadiness.test.ts`, `BackendWarmup.test.tsx`, `AuthPages.coldStart.test.tsx`, and `tests/health.test.ts` on the server). Nothing was run against a real sleeping Render host or in a real browser.

## Server Lifecycle, CORS, and Request Limits (Backend)

The server's startup, shutdown, CORS, and request-body-size behavior is
deliberately explicit rather than left to Express/Node defaults:

- `src/server.ts` validates required env vars (`JWT_SECRET`, `MONGO_URI`),
  the MongoDB settings (see "MongoDB Connection and the DNS Fallback") and `RESET_TOKEN_TTL_MINUTES` before starting, and exits non-zero via
  `exitWithFatalError()` (in `src/utils/processLifecycle.ts`) on failure —
  including when `connectDB()` itself fails, via an explicit
  `startServer().catch(...)` rather than relying on the generic
  `uncaughtException`/`unhandledRejection` handlers to catch it.
- SIGTERM/SIGINT are handled by `createGracefulShutdown()` (same file):
  stop accepting new connections and let in-flight requests finish, then
  close the Mongoose connection, then exit 0. A 10s unref'd force-exit
  timer is a safety net if closing hangs; a second shutdown signal while
  one is already in progress is a no-op rather than double-running the
  sequence.
- CORS origin resolution lives in `src/config/cors.ts` (`resolveOrigin()`):
  `CLIENT_ORIGIN` set → used as-is. Unset in development → falls back to
  the fixed localhost dev ports. Unset in production → returns `false`
  (rejects all cross-origin requests) — missing config can never silently
  become permissive/wildcard.
- `express.json({ limit: '1mb' })` bounds request body size. The global
  error handler in `src/app.ts` checks `src/utils/httpErrors.ts`'s type
  guards first, so an oversized body returns 413 and malformed JSON
  returns 400 — both correctly, instead of falling through to a generic
  500 (body-parser already knows the right status; the handler just has
  to not discard it).
- Covered by `tests/processLifecycle.test.ts`, `tests/cors.test.ts`,
  `tests/httpErrors.test.ts` (pure unit tests, no DB) and
  `tests/httpBoundary.test.ts` (supertest against a minimal app built
  from the same middleware/resolver, avoiding the Mongoose
  model-registration issue that comes from re-importing `src/app.ts`
  under different env vars in the same test run).

## Consolidated Reminder Notifications (Issue #14)

Browser reminders for one task are announced once per poll, not once per reminder type. Nothing else about the reminder system changed: same 60 s scheduler, same relay, same settings, quiet hours and per-type toggles, and email reminders are untouched.

### Rule
- `runNow()` collects the timed reminders of one poll (`due-soon`, `overdue`, `work-session-soon`, `start-now`), then `reminders/grouping.ts` merges the events of the **same task** (same `reminderIdentity`) into one event. Different tasks are never merged. Groups follow the order their task first appears in the list.
- Lead type, fixed precedence: `start-now` > `due-soon` > `work-session-soon` > `overdue`. The lead supplies the title and the sentence a single reminder always had; every other merged type adds one fixed clause, in the same order (`getTimedReminderPayload` in `reminders/notification.ts`). Example: `Start Write report now to stay on track for 13:05. Due within the next hour.` The output depends only on the task, the lead and the set of types, never on iteration order.
- Only reminders not already fired join a group. Every reminder a notification stands for is marked fired in the existing per-session keys, so a merged heads-up never fires again on its own, and a later reminder (for example start-now after an earlier heads-up) is announced with only what is new.
- One browser notification and one relay request per event (`useDashboardReminders` builds the payload once for both). No server change: the payload stays well inside the relay limits (title 100, body 500, tag 200), tested with a 200-character title and every type merged.

### Tag
Timed reminders use `halotask-task-<reminderIdentity(task)>`: stable across title edits, schedule edits and the offline-id to server-id change, never the title. All of a task's timed notifications therefore share one tray entry, and a later one replaces the earlier one. `renotify: true` (local notification and the service worker's pushed copy) makes the replacement alert again. Date-only calendar-day reminders (Issue #42) are untouched: per-type tag, their own receipts, locks and retry budget, never merged.

### Overdue window
A timed task earns an "overdue" notification only up to and including 24 h after its deadline (`OVERDUE_NOTIFICATION_WINDOW_MS`, the same bound the email channel uses). Reopening the app no longer announces tasks that went overdue days ago. The task stays overdue on its card; only the alert is bounded.

### Not in this change
Cross-tab duplicate timed reminders: fixed by Issue #69 (section below); per-tab `sessionStorage` alone let two open tabs each send (and relay) the same reminder. Real browser and OS rendering, tray replacement and multi-device push need a real-device check.

## Timed Reminders Across Tabs (Issue #69)

Two tabs of one browser no longer both deliver the same timed reminder. Delivery (`onReminder`: the browser notification AND the server push relay) goes through a shared claim. Code: `reminders/scheduler.ts` (`deliverGroups`, `dispatchGrouped`, `readTimedClaims`/`writeTimedClaims`). Decisions D1-D9 of `claude/audit-issue-69.md`.

**Invariant.** For one timed reminder (`type:reminderIdentity:schedulePart`, the existing key) at most one tab of a browser delivers it within its eligibility window.

**How.** Inside one Web Lock (`halotask-timed-reminders`, separate from the day-reminder lock): read the claims from `localStorage` (`halotask_timed_claims`), drop the types of each group that are already claimed (or already sent by this tab), claim the rest and write the store, and only then call `onReminder` with one event that stands for exactly the unclaimed types (lead = first remaining type in the fixed precedence). The shared store is the authority at claim time; a scheduler's own fired set (read once at construction) only ever suppresses, never grants.

**Lifetime (D3).** A claim lasts for the reminder's own window and not longer: due-soon until the deadline, overdue until the deadline plus the 24 h bound, work-session-soon and start-now until the end of the start window. It is not once-ever: a rescheduled task has a new key and is a new reminder. Behaviour change, on purpose: a reload or a new tab inside the window no longer announces the reminder again (before, only a per-tab store existed, and `resetSession()` has no production caller).

**Failure (D5).** A delivery that throws or returns false keeps its claim: no retry by this tab, no takeover by another (delivery is two coupled effects; a takeover could send the push twice). One group's failure no longer stops the other groups of the poll (they are delivered in the same poll instead of being retried on the next).

**Storage (D9).** Each record is `{at, until}` and self-validating: missing, malformed, incoherent (`at` in the future, negative or after `until`), expired or implausible (`until` more than 48 h ahead) records count as not claimed and are dropped on the next write, so only live claims remain when the cap applies. The cap (500 live claims, newest kept) is a bounded-storage tradeoff and an explicit exception to the invariant: only with more than 500 simultaneously live timed reminders in one browser could the oldest be claimed again. Unreadable or throwing storage: the tab delivers from its own fired set, as before.

**Without Web Locks (D6).** The same steps run directly: best-effort, two tabs polling in the same instant can both pass the check. The notification tag still collapses the pair on screen; only the server relay could repeat. No hard cross-tab guarantee without Web Locks.

**Not changed (D8).** Grouping, precedence, quiet hours, windows, wording, the tag, the date-only machinery (#42), the server API. No server dedupe, cross-device logic or persistent history.

**Evidence.** `reminders/scheduler.timedClaims.test.ts` (32 tests: two tabs with and without locks, claim before delivery under the lock, a tab built before the other claimed, queued polls, reload/new tab inside the window, reschedule, recorded windows, expiry, failed delivery, merged groups, malformed/incoherent/hostile/throwing storage, the cap and that expired records never evict live ones, failing lock requests; the no-Web-Locks test is sequential and says so: it is not a race test). Two existing tests encoded the per-tab "new session re-sends" behaviour and were changed (`dateOnlyReminders.test.ts` exact-time retry test; `scheduler.grouping.test.ts` order test now clears the shared store between its two independent runs). Fourteen mutation checks (claim after send, no lock, shared claims ignored, failure releases the claim, expiry ignored, claim lasting the maximum, full merge sent, day lock reused, implausible `until` trusted, same-tab re-check dropped, no cap, `at` in the future trusted, negative `at` trusted, `at <= until` dropped): all killed except the last, an equivalent mutant (`at <= now < until` already implies it). NOT proven: real-browser multi-tab timing and real Web Locks behaviour (jsdom with a minimal lock model).

## Email Delivery (Issue #29)

Email is a server-side delivery channel for task reminders and an optional daily digest, next to (not instead of) the browser reminders. Browser notifications, the push relay and the client scheduler are unchanged; email is off for every account until the user turns it on.

### Architecture

`external cron → POST /api/internal/email-reminders/run → pure engine → delivery decision → ledger claim → emailService (SMTP → Brevo) → ledger settle`

- `utils/emailReminderEngine.ts` is pure: `computeReminderEvents(tasks, prefs, zone, now)` and `computeDigest(...)`. It reuses the browser's semantics (due-soon window 60 min, start-time/smart-start windows, date-only tasks are "due today" and "overdue" the next day only). `reminders/emailParity.test.ts` (client) and `emailReminderParity.test.ts` (server) pin the same vectors on both sides; `utils/zonedTime.ts` is a server port of the client zone helpers (the zone is always a parameter, never a global).
- `services/emailReminderRun.ts` is the only orchestrator. It reads opted-in users and their open tasks, applies preferences, quiet hours and the per-user daily cap, claims each event in the ledger, sends, and settles. It never writes tasks, and no task CRUD file imports an email module (source guard in `emailReminderBoundaries.test.ts`), so an email failure cannot affect task writes.
- There is no in-process scheduler (no `setInterval`/cron in the server). Render's free tier sleeps, so the trigger is an external cron.

### Trigger and auth

`POST /api/internal/email-reminders/run` with `Authorization: Bearer <EMAIL_REMINDER_CRON_SECRET>`.
- Secret unset → the route answers 404 (the endpoint does not exist). Set but shorter than 32 characters → the server refuses to start.
- The secret is compared as SHA-256 digests with `timingSafeEqual`; failures are rate limited (30 per 15 min per IP). Body and query are ignored; the server clock is the only clock.
- 503 when no email provider is configured; 409 if a run is already in progress in the process. The response contains counts only (never addresses, titles or errors).
- Safe to call repeatedly and to replay: idempotency lives in the ledger, not in the caller. Run about every 5 minutes. Use `curl --max-time` with a retry because a sleeping instance needs time to wake. Example: `docs/ops/email-reminder-cron.md`.
- Bounds: 50 s run budget, 500 tasks per user per run, users processed sequentially.

### Delivery, fallback and idempotency

- `services/emailService.ts` has two providers: SMTP (`SMTP_HOST/PORT/USER/PASS`, all four required; `secure` only on port 465) and Brevo (`BREVO_API_KEY`, `POST https://api.brevo.com/v3/smtp/email`, 201 with a `messageId`). Environment is read at call time. Resend is no longer used.
- Each failure is classified **definite** (provably not accepted: SMTP EAUTH/EENVELOPE/EDNS/ECONNREFUSED/ENOTFOUND/EHOSTUNREACH/ENETUNREACH/ECONFIG, a rejection before DATA, a 4xx/5xx SMTP response code; Brevo HTTP 4xx or an unreachable host) or **ambiguous** (everything else: timeouts, drops, Brevo 5xx, thrown errors, a 201 without `messageId`).
- Policy `definite-only` (task reminders and the digest): a definite failure falls through to Brevo; an ambiguous one stops with result `unknown`, with no fallback and no retry. A missed reminder is preferred to a duplicate. Policy `any-failure` (password reset): always falls through, as before.
- Results: `sent | failed | unknown | unconfigured`. Provider error text is never logged or returned, only a short code and the masked recipient.
- Ledger (`EmailDelivery`, unique `(userId, eventKey)`): `claimed → sent | failed | unknown`. A claim is an atomic upsert, so two concurrent runs cannot both send. A `failed` event is retried up to 3 attempts. A claim whose 2-minute lease expired (a crash mid-send) becomes `unknown` and is never resent. The ledger stores no address, subject, body or task title; a TTL index removes rows after 30 days.
- Event keys: `task:<type>:<taskId>:<dueDay>[:t<dueTime>@<zone>][:s<startISO>]`, `day:<type>:<taskId>:<dueDay>` (date-only), `digest:<localDay>`.

### Preferences and time

- `GET/PUT /api/user/email-reminders` (auth required). Stored server-side in `User.emailReminders` (no defaults in the schema; `resolveEmailPrefs` fills them): `enabled` (default false), per-type toggles (due soon, overdue, start, work-session), `bufferMinutes` (15/30/60/90), quiet hours (default 22:30–07:00), `digestEnabled` (default false), `digestTime` (default 07:30), `timeZone` (null = follow the account zone).
- Effective zone: the email override, else the account's saved zone (Issue #41), else UTC. It is never taken from the browser at run time. Quiet hours and the digest time use that zone. Events inside quiet hours are deferred, not dropped.
- The recipient is always the account email read server-side; no endpoint accepts an address.
- Digest: opt-in, separate from reminders, deterministic, at most 10 items per section and 3 upcoming days. A digest enabled after its time today is sent at the next run.
- Client: `EmailReminderSettings` on the Reminders page. The first enable copies the browser reminder settings once, only if the mirrored fields are still at their defaults.

### Delivery contract

Guaranteed:
- One durable claim per `(userId, eventKey)`; no concurrent duplicate attempt (atomic upsert plus the unique index).
- At most one delivery attempt after an ambiguous provider outcome: an `unknown` event, including one left by a lost response, a timeout or a process that died mid-send, is never attempted again.
- No duplicate after a process restart.
- The per-user daily cap holds across instances (see "Safety limits").

Not guaranteed:
- Exactly-once delivery. A definite failure may be retried (up to 3 attempts) and may fall through to Brevo; if a provider wrongly reports a definite failure for a message it did accept, the fallback can produce a second message. The classification is a heuristic and cannot remove provider-side uncertainty.
- Delivery after a provider accepted the message (spam filtering, bounces).

### Safety limits

- A per-user rolling-24 h cap (`EMAIL_REMINDER_DAILY_CAP`, 1–200, default 20) exists because sign-up has no email verification, so a user can enter anyone's address. It is enforced against the durable ledger: an event is claimed first, then the user's claimed/sent/unknown rows in the last 24 h are counted; if that is over the cap the claim is released unsent (`failed`, attempt not spent) and the event stays due. A sender never releases, so the senders in any window never exceed the cap, even with several server instances running (racing instances may both release, so the cap can under-send slightly; it never over-sends).
- Content: titles are flattened and cut to 80 characters and HTML-escaped. Emails carry no reset token and no credentials; the footer links to `/dashboard/reminders` built from `APP_BASE_URL`.
- Divergence from the browser, deliberate: a zone change does not suppress both the due-today and overdue emails. (The 24 h bound on a timed-overdue email is shared with the browser since Issue #14.) Email is not consolidated per task: each reminder is its own ledger event.

### Production configuration

`SMTP_*` (primary), `BREVO_API_KEY` (fallback) with `EMAIL_FROM` set to a sender verified in Brevo, `EMAIL_REMINDER_CRON_SECRET` (≥32 random characters), optional `EMAIL_REMINDER_DAILY_CAP`, and `APP_BASE_URL`. Moving from Resend to Brevo needs a new `BREVO_API_KEY` and a verified sender before the old key is removed. Never commit real values.

### Known limits

- Real SMTP and Brevo delivery, and the real-MongoDB ledger suite (`emailDelivery.realmongo.test.ts`), need CI or staging; they were not run locally.
- Cron cadence is the delivery resolution (GitHub Actions can delay scheduled runs); the sequential run and the 500-task cap bound scale.
- An `unknown` event is never resent, by design.
- No email verification at sign-up (the cap limits the damage). `docs/DUAL_EMAIL_TRANSPORT.md` was referenced by earlier docs but never existed; this section replaces it.

## Local-First Task Mutations (Issue #57)

Every dashboard task mutation is local-first: validate locally, commit to IndexedDB, render, then sync in the background.

`user action → local validation → ONE IndexedDB transaction (task list + queue) → render → coalesced drain of the queue when online`

### The primitive

- `offline/localMutations.ts` `commitLocalMutation({ derive, seed? })`. Under a shared store lock it opens ONE readwrite transaction (`offlineDb.transaction`), reads the stored task list and the account's queue, calls `derive(stored) → { tasks, actions }`, folds the actions into the queue with the pure `applyActionToQueue` (`offline/queueActions.ts`, the old merge policy moved out unchanged), writes both, and resolves with the result. The read, the derivation and the writes are all inside the transaction, so the transaction is the serialization boundary: a second mutation (or a second tab) cannot derive from a list the first has already replaced. If `derive` or a write throws, the transaction is aborted and neither the list nor the queue changed.
- The hook (`useDashboardTasks.commitMutation`) awaits that commit and only then calls `setTasks` and starts the drain. Nothing is shown that is not durable. A failure shows a message and stores nothing: a validation message (`MutationRejectedError`) or "storage unavailable".
- `persistTasks` (sync adoptions, AI-created tasks) is `updateCachedTasks`: the same lock and a transaction over the STORED list, so it can never put back a list a committed mutation replaced. `fetchFreshTasks` uses `reconcileServerTasks`: a task with queued work keeps its local copy, a task with a queued delete stays gone, a queued create stays, and a task with ANY queued work that the server's list omits (partial, empty or unrelated answer) keeps its local copy until that work is delivered or refused; everything else takes the server's version.
- Local ids are `local-` + `crypto.randomUUID()` (`newLocalTaskId`); a collision is refused (`assertNewLocalId`).

### Validation (`offline/mutationValidation.ts`)

Only what is demonstrably invalid under the client's existing rules: a non-empty title of at most 200 characters, a known priority, string tags, a numeric non-negative estimate, an `HH:mm` due time that sits next to a due date, an existing task for edits and completions. It adds no server rules and no completion rules: completing, re-opening and an already-completed task go through `makeCompletionTransition` exactly as before (events keep their idempotency by `kind:completionId`).

### Ordering

Per task, queue entries keep their relative order: an edit merges into the entry already queued for the task (same position), a completion is never merged or dropped, a delete drops the task's pending edits (not its completions) and goes last, and a delete cancels a queued create. Example: edit title, complete, edit priority, delete leaves `[completion, delete]`. Issue #59 made this an explicit contract ("Queue Contract (Issue #59)" below); #57 guarantees nothing is reordered or lost.

### Sync, stale answers and rejections

- After a commit the hook calls `syncBridgeRef.current.requestSync()` (online only). `useDashboardSync.requestSync` never runs two drains at once; requests during a drain cause exactly one more pass. Offline, entries wait for the existing triggers (load, coming online, recovery, manual retry).
- Stale answers: the processor remembers each entry's payload when the run starts. If an entry for the same task has changed or appeared by the time the answer arrives (an edit merged into the in-flight entry, or a new entry), the answer is stale: `onTaskUpdated` is not called, and for a create `onTaskCreated(..., { stale: true })` adopts only the server id and keeps the local fields; the later entries are sent next and their answers are adopted.
- Rejections: a permanent 4xx is still removed from the queue, but is now returned as `rejected: [{ type, taskId, title, status }]`. The hook says so (`describeRejections`: "Not saved: the server rejected the edit to “X” (error 400). Showing what the server has."), clears the pending flag on tasks with no queued work (and drops local-only tasks whose create was refused: `settleRejectedLocalState`), and reads the server back ONCE. No retry loop. Since #58 the message is kept (session only, nothing persisted) until the person dismisses it. 401 and transient failures keep their entries, as before.

### Scope

Dashboard task mutations only: create, edit, complete/re-open, delete, subtasks, clear completed, mark selected complete, delete selected. Out of scope and unchanged: the Insights completion toggle (online-only, follow-up), AI task creation (online-only), the sync-state model and the task badge (done in #58, below), the coalescing contract (done in #59, below), batching (#60), Background Sync, conflict resolution.

### Evidence and limits

- Tested locally on the real `idb` layer over `fake-indexeddb` (a dev dependency; set up for every test file in `src/test/setup.ts`): `localMutations.test.ts` (atomic rollback of the list when the queue write fails, writes visible after a simulated reload, 20 concurrent commits all kept in call order, two module instances committing at once, seed, reconcile, settle), `queueActions.test.ts`, `mutationValidation.test.ts`, `queueProcessor.localFirst.test.ts`, `rejections.test.ts`, `useDashboardTasks.localFirst.test.ts` (nothing rendered before the commit resolves, ordering, bulk), `useDashboardSync.localFirst.test.ts` (coalesced drain, rejection report, one reconcile fetch), `useDashboardTasks.growth.test.ts` (real Growth hook, dashboard hook, queue and processor: an online optimistic completion shows +10 once and the server award replaces the preview, never +20), and the converted hook and pipeline tests.
- Checked in real Chromium (Playwright, the same `idb` code bundled with esbuild, run once, not part of the suite): a queue write that throws `DataCloneError` rolls the list write back; two tabs committing 15 mutations each at once ended with all 30 in both the list and the queue; both survived a page reload.
- NOT proven: crash or power-loss durability, behaviour under storage pressure, Safari/Firefox, a real server round trip. `fake-indexeddb` models the spec in memory; it does not prove those.

## Sync State and Feedback (Issue #58)

What the person is told about synchronization is DERIVED from facts, never set by a code path. Files: `offline/syncState.ts` (pure `deriveSyncState`), `offline/queueSignal.ts`, `hooks/useDashboardSync.ts` (the only writer of the facts), `components/dashboard/SyncIndicator.tsx` (renders, decides nothing).

**Facts and their one owner**

| Fact | Meaning | Source |
| --- | --- | --- |
| `online` | existing connectivity signal | `isOnline` prop |
| `pending` | length of the durable queue | re-read from IndexedDB (`getSyncQueue`), never counted by hand |
| `draining` | a drain in THIS tab is running | the single funnel `processPendingQueue` |
| `blocked` | why the last drain stopped with work left: `unreachable` (network, timeout, 5xx, 408, 429: the server may not have received it) or `auth` (401, session changed). A drain that THROWS (unexpected/storage error) with work queued is also reported as `unreachable`, the conservative reading, so it is always actionable | `ProcessSyncQueueResult.blocked` |
| `rejections` | changes the server RECEIVED and refused (permanent 4xx), until dismissed; session memory only | `rejected[]` of a drain |
| `confirmedAt` | last time this session observed an empty queue as the result of a successful drain or list fetch | the hook |

`blocked` and `rejections` are different facts and must stay different: "could not send" vs "was refused".

**Invariant:** `confirmedAt` only advances when the queue is observed EMPTY as part of a successful drain (no refusal, not blocked) or a successful list fetch. Opening the app, a local mutation, a queue read or a failed drain never set it, and any read that finds work queued clears it, so "Synced HH:MM" is never older than the newest unsent change. It is not persisted: a new session claims nothing until it has synchronized.

**States (priority order)**

| State | Condition | Shown |
| --- | --- | --- |
| `attention` | rejections > 0, or online && pending > 0 && blocked && not draining | refusal text + Dismiss; or "Couldn’t sync with the server. N changes kept on this device." + Retry; or "Sign in again to sync N changes…" |
| `syncing` | draining && pending > 0 | "Syncing N changes…" |
| `offline` | not online | "Offline. N changes stored on this device." (or "Offline") |
| `pending` | online, pending > 0, not draining, not blocked | "N changes not synced yet" + Sync now |
| `synced` | pending = 0 and `confirmedAt` set | "Synced HH:MM" |
| `unverified` | pending = 0, no `confirmedAt` | nothing |

"Synced" means the server accepted every change this device queued. It does NOT claim other devices' changes are visible here, nor that a Growth Tree award was granted. The task badge now reads "Not synced yet" (the old "⟳ Syncing" claimed activity that might not exist). The old `cached` / `errors-pending` statuses, the Filters-panel "Status:" row, the persisted "Last sync" time and `PendingSyncNotice` are gone.

**Two tabs.** After a commit or a drain, a tab posts `queue-changed` on `BroadcastChannel('halotasks-queue')`; other tabs only re-read the queue length. A tab that merely read an empty queue shows nothing (`unverified`) rather than "synced". The task list is NOT refreshed across tabs (existing limitation). In Chromium the announcing page's own listener also hears the message (one harmless extra re-read, no loop).

**Not in #58:** automatic retry/backoff (Retry is manual; triggers are commit, reconnect, server recovery), persisted rejection records, cross-tab list sync.

**Evidence:** `syncState.test.ts` (every state and priority conflict), `queueProcessor.blocked.test.ts`, `useDashboardSync.confirmed.test.ts` (each way of NOT confirming), `syncState.integration.test.ts` (real offline layer + real processor + real hooks on fake-indexeddb: online/offline mutation, reconnect, success, transient failure, 401, permanent rejection, several queued, reload with a pending queue, two tabs), `SyncIndicator.test.tsx`. Checked once in real Chromium: BroadcastChannel delivery between two pages. NOT proven: real network failure modes, Safari/Firefox, screen readers (ARIA `role="status"` only reasoned about).

## Queue Contract (Issue #59)

Coalescing is NOT a separate mechanism. `applyActionToQueue` (pure, `offline/queueActions.ts`) is the only place entries are merged, and it runs at insertion, inside the commit transaction, on the STORED queue (so two tabs coalesce against the same state and a reload changes nothing). The audit is `claude/audit-issue-59.md`; every rule below is pinned by `queueActions.contract.test.ts` (pure matrix + a seeded property test) and `queue.contract.realdb.test.ts` (real storage, two module instances, the real processor).

| Rule | Meaning |
| --- | --- |
| 1 | Per task, plain field edits only: an update merges into the task's queued create, else its queued update; last value wins per field (a `null` clear is not lost). |
| 2 | A completion entry is an EVENT (`kind:completionId`): never merged, never reordered, never cancelled by another completion (complete, revoke, complete stays three events), never dropped by a delete (create, complete, delete keeps the completion, delivered standalone), de-duplicated only by its exact id. |
| 3 | A delete drops the task's queued updates, cancels a queued create (the task never reached the server), is queued once. **Nothing is queued behind a delete of the same task**: a later update is dropped (it could only reach a task that is gone and return a permanent 404, shown to the user as a spurious "Not saved"; reachable through another tab). |
| 4 | Entries keep their position or are removed; new work goes to the end; per-task order is preserved; across tasks, order of first queued. |
| 5 | An edit may merge ACROSS a completion of the same task (update, complete, update becomes update, complete) only while its payload cannot modify completion state. A payload naming any of `COMPLETION_STATE_FIELDS` (`completed`, `completedAt`, `completionId`, `completionEvent`) never merges backwards over a completion: it is appended after it. No writer sends those fields in an update today (completion has its own entry type), which is why the cross-completion merge is safe; the rule protects that reason, not the current payloads. |
| 6 | A merge keeps the earlier entry's `id`, `type` and `taskId` (only `payload`, `createdAt` and, since #60, `mutationId` change); a completion entry is never rewritten. `mutationId` is not identity: a changed payload always gets a new one. |
| 7 | All coalescing happens at insertion. The processor and `settleSyncQueue` rely on entries changing only that way (they key by entry id and diff payloads), so there is no compaction pass and no coalescing during a run. #60 (batching) takes the coalesced queue, in order and with ids intact, as its input; coalescing never depends on batching. |

Deliberately NOT done: cancelling an unsent complete + revoke pair (they are history events, and cancelling changes the Growth award day, which follows the event's day, and the CompletionRecord trail); turning create, complete, delete into an empty queue; per-task counts in the sync indicator (it keeps counting queue entries: three edits to one task read "1 change not synced yet", a create cancelled by its delete leaves nothing queued and the state claims nothing). Bulk operations produce one entry per task and are #60's concern, not coalescing's.

**Evidence:** pure matrix (every audit row), F1 and F2 cases, identity and idempotence, 400 seeded random sequences (order, no lost completion, no entry behind a delete, one create/update/delete per task, no update before its create); real idb: create/edit/edit/delete, F1 across two module instances, two tabs editing one task, reload determinism; processor: the coalesced queue sends the same requests the final state needs (one PUT, one POST carrying every edit, merged edit then completion event, only the delete, three distinct events); #58 counts; BroadcastChannel re-read after a collapse. 14 mutation checks on the policy, all caught. NOT proven: real-browser multi-tab timing (fake-indexeddb).

## Batched Task Synchronization (Issue #60)

Audit: `claude/audit-issue-60.md`. The offline queue now drains through one `POST /api/tasks/sync` per chunk instead of one request per entry. Business rules are unchanged: create/update/delete live in `services/taskMutations.ts` (`{status, body}` results, thin controller wrappers) and `applyTaskWrite` arbitration (task conditional write, completion record, convergence, Growth award) is untouched.

**Contract.** Request `{mutations: [{mutationId, type: create|update|completion|delete, task: {id}|{localId}, payload}]}`; response `{results: [{mutationId, status, ...}]}`, HTTP 200 whenever the envelope was processed. Statuses: `applied | replayed | rejected | failed | skipped`. Envelope problems (not an array, empty, over 50, bad item shape or mutationId, duplicate mutationIds) are a 400 `INVALID_SYNC_REQUEST` and fail the whole request; per-item validation failures are `rejected`. Limits: 50 mutations, the 1 MB body limit, 60 requests/min per user. Items run sequentially in array order; the batch is NOT atomic. Update mutations that carry `completed`/`completionEvent` are rejected (`UPDATE_CARRIES_COMPLETION`); completions use `payload: {completed, completionEvent}`. A completion for a missing task is rejected 404 (the client keeps its standalone fallback).

**Idempotency (bounded).** create: `clientKey` (`local-<uuid>`) stored on the task under a partial unique `(userId, clientKey)` index, plus a pre-lookup and a duplicate-key catch. update: a per-task marker `appliedMutations[{id, fp}]` (last 25 update mutations) is pushed in the same single-document conditional write and filtered with `'appliedMutations.id': {$ne: id}`; a miss is classified by re-reading: task gone, replay (same fingerprint), `MUTATION_ID_REUSED` 409 (different fingerprint), or the existing due-date 409. completion: `completionId`. delete: a repeat is `applied` with `alreadyDeleted` (the single `DELETE` keeps its 404; the client treats 404 on delete as success). A `replayed` result returns the current server task, never Growth. Past the window of 25 a very old replay is not recognised: idempotency is bounded, not unlimited.

**Ordering (D11).** #60 preserves server-arrival-order last-write-wins and does not establish client-operation ordering across devices.

**Blocking (D6, refined).** Only a transient `failed` item blocks later mutations of the same task (they become `skipped`, `BLOCKED_BY_EARLIER_MUTATION`); a permanent `rejected` does not, because its verdict is final and nothing about the task is unknown.

**Client.** Every queue entry carries a `mutationId` assigned when queued and regenerated on every merge (same IndexedDB transaction); legacy entries get one persisted before the first send (`ensureMutationIds`); residual updates and delete-on-sent-create entries get fresh ids. The processor plans the entries its loop would send, sends them in chunks (50 mutations or about 700 KB; on 413 it splits, and a single mutation that still gets 413 is rejected for good), and the existing loop asks the transport for each entry's answer, so callbacks, stale checks, due-time recovery and the completion fallback are unchanged. Nothing is planned that depends on an unplanned create. After a chunk with `failed`/`skipped` or a whole-request failure, later chunks are not sent. Fallback: 404/405 turns batching off for the page lifetime, a 400 `INVALID_SYNC_REQUEST` or malformed answer falls back for that run, using the single endpoints. A replayed create counts as sent only what the server task already holds; the rest becomes a residual update. The single `createTask` fallback does not send `clientKey` (unchanged, not idempotent). AI task creation stays online-only.

**Ops.** The unique partial index builds at startup (autoIndex) on existing data; there is no backfill, old tasks have no `clientKey`. `appliedMutations` is `select: false` and appears only on tasks that received a batched update.

**Evidence.** Server: `taskSync.routes.test.ts` (56 tests: envelope, 50 boundary, 413, rate limit, create/replay/race, marker/replay/reuse/window, completion, delete, ordering, single-route compatibility) on strict in-memory doubles; full suite 2654 pass. Client: `batchSync.test.ts`, `queueActions.mutationId.test.ts`, `queue.mutationId.realdb.test.ts` (real fake-indexeddb), updated processor suites; 99 files / 1982 tests, tsc clean, vite build ok. Mutation checks on both sides, all meaningful mutants killed. NOT proven locally: `taskSync.realmongo.test.ts` (10-way concurrent identical updates and creates, `$slice`, the unique index, marker hidden) needs real MongoDB in CI; D12 stays provisional until it passes (fallback if it fails: a transaction, no third mechanism). Also not proven: real network behaviour, 413 from a real proxy.

## Reconciling Acknowledgements (Issue #61)

Audit: `claude/audit-issue-61.md`. #60 made acknowledgements arrive in batches; #61 makes sure an acknowledgement (or a server list) never overwrites newer local state. Transport, mutation ids, queue semantics and server ordering are unchanged; there is no server change.

**What was wrong (each reproduced before the fix).** (F1) The staleness check read the queue outside any lock and the adoption wrote the list later, so an edit committed in between was overwritten by the older server copy (the card showed the old value and "synced" while the edit sat in the queue). (F2) Nothing ordered server snapshots: a list answered before an acknowledgement, applied after it, put the older data back. (F3) `pendingSync` was set by the adoption instead of derived from the queue, so a task could claim synced while a completion for it was still queued.

**Invariants.**
- I1: a server answer or list never replaces a task that has queued work it does not cover; the decision and the write are ONE transaction (`adoptServerAnswer`, `offline/localMutations.ts`). The transaction does no network, callback, React or other async work; `apply` is synchronous and pure (`offline/taskReconcile.ts`), and an async `apply` is refused before anything is written.
- I2/I4: every synchronization-induced write of the task list (adoption, `settleSyncQueue`, `reconcileServerTasks`, `settleRejectedLocalState`) derives `pendingSync` from the queue visible in the SAME transaction (`derivePending`), with no exception: `pendingSync === true` iff a durable queue entry names the task. An entry the server has just acknowledged is still a queue entry until `settleSyncQueue` removes it at the end of the run (that protocol is unchanged), so its task stays pending until then; the settle recomputes every flag from the final queue in one transaction. A crash between an adoption and the settle therefore leaves the cache and the queue in agreement ("queued"); the next run replays the entry idempotently (#60) and the settle clears the flag.
- I3: `Task.syncedRevision` (client-only, never sent) is the server `updatedAt` of the representation the copy was last adopted from. It advances only from a server payload (an acknowledgement or a server list) and only when that payload is adopted; a local edit never sets it, and a stale answer that adopts identity only does not advance it. An incoming snapshot with `updatedAt` strictly older than it is refused (ack adoption and list reconciliation, for tasks with no queued work); equal or newer is accepted. `updatedAt` is used here as a client-side ordering signal, NOT a unique version: equal timestamps are deliberately treated as equivalent (characterized by a test). A copy without a revision behaves as before; protection starts at a task's next adoption (no migration). A refused local change has no newer revision, so the list fetched after a rejection still replaces it.

**Shape.** The processor no longer decides staleness itself: it supplies facts (task ids, the run-start payload snapshot, the acknowledged entry id) to `adoptServerAnswer`, which reads list and queue together, decides, applies, derives the flags and writes. `onTaskCreated/Updated/Deleted` are notifications only (same arguments and conditions as before: an update/completion answer that is stale is not announced); the new `onTasksStored(tasks)` hands the stored list to the hook, which shows it (`showStoredTasks`: state, the seed ref, the 7-day snapshot). `settleSyncQueue` is now one transaction over queue and list (`settleSyncQueueAndTasks` also returns the list).

**Not changed on purpose.** Stale answers keep today's rule (identity only; the rest waits for the residual's answer): no field-level rebase. No cross-tab list refresh, retry/backoff, transport or server change.

**Evidence.** `offline/reconcile.realdb.test.ts` (29 tests, real fake-indexeddb, real processor and transactions): the F1 race injected deterministically for create, update and completion (an edit commit is already in line for the store lock when the adoption is requested), and between adoption and settle; F2 ack-then-older-list, newer-list-then-older-list, equal revision, no revision, queued work, refused change, two tabs in both orders; F3 queued completion behind an acknowledged create (pending stays true, next run clears it), several queued entries, settle flags both ways, every writer's flag against its queue, and the acknowledged-but-unsettled interval (adoption leaves the task pending while its entry is queued, the settle that removes the entry clears it; the UI is told queued, then clear); `syncedRevision` only from server data; purity; all six orders of edit/ack/list followed by settle. Mutation checks (patch, run, restore): the staleness read moved OUTSIDE the transaction fails exactly the three F1 tests; ten other mutants (no derive in adoption, acknowledged entries excluded from pending, stale never true, no list revision guard, older ack adopted, equal rejected, client clock as revision, settle without flags, stale create advancing the revision, callback on stale answers) are each caught. Client suite 100 files / 2011 tests, tsc and build clean. Existing suites changed only in test doubles (their stubbed IndexedDB gained a staged `transaction`; one hook test seeds the stored list as production does). NOT proven: a real browser's multi-tab timing, real network; no random model-based sequence test (the exhaustive order matrix is the interleaving proof).

## Task Conflict Semantics, Server Contract (Issue #62A)

Audit: `claude/audit-issue-62.md` (decisions D1-D10 locked, plus D11). This is the server half (62A) only. The client (62B: capturing `base`, the `conflict` notice, Keep mine / Use theirs) is NOT built; no client file changed, and no existing client sends `base`, so nothing behaves differently until 62B.

**Contract.** A batch `update` mutation may carry `base`: an object naming, for fields the SAME mutation sets or clears, the value the client expected the server to hold. Checkable fields: `title, description, priority, tags, subtasks, dueDate, dueTime, startTime, estimatedMinutes, reminderSent` (not `completed`: completions are their own mutation type). Per field the server compares what is stored now: stored == base -> apply; stored == requested -> apply (D5, someone already produced the wanted value); otherwise conflict. ONE conflicting field stops the whole mutation (D3): nothing is written and NO marker is recorded, so repeating it is judged again against whatever the server then holds. Result: `{mutationId, status: 'conflict', retryable: false, conflicts: [{field, base, requested, current}], task}` (dates as ISO strings, absent as `null`, `task` = the current server task without markers, for adoption). A conflict is a final answer, so it does not block later mutations of the task (only `failed` does). The replay (marker) check runs BEFORE the conflict check: an applied mutation still answers `replayed` however the field has changed since.

**Opt-in and unchanged paths (D2, D4).** Only a mutation with `base` is checked; everything else is last-write-wins exactly as before. The single `PUT /api/tasks/:id` never checks (a `base` in its body is ignored). `base` on a create, completion or delete is refused per item (400 `INVALID_BASE`) instead of being silently unchecked. A bad `base` (not an object, a field that cannot be checked, a field the mutation does not change, a value the field would refuse) is a per-item `rejected` 400 `INVALID_BASE`; the batch carries on. Values go through the same parser as a request body (trim, date parsing, `null` = absent), so expected and requested values are always comparable. The fingerprint covers `base` only when present, so every mutation without it keeps its #60 fingerprint; the same mutation id with a different `base` is `MUTATION_ID_REUSED`.

**Field rules (D1, D6).** The unit is the expected value of each field, not a task revision counter and not `syncedRevision` (a client-side snapshot ordering that never reaches the server): two devices editing different fields never conflict. `tags` and `subtasks` are ONE field each, compared as whole lists (order, length, and for subtasks `id`, `title`, `completed` of each entry); there is no merge. Absent optional fields are the value `null`: expected-absent vs set elsewhere conflicts. Dates are compared as instants. A field at its schema default (`description ''`, `priority 'medium'`, `estimatedMinutes 0`, `reminderSent false`, empty lists) also matches a legacy document that never stored it. Clearing `dueDate` still clears `dueTime` with it; `dueTime` is checked only if the mutation names it in `base`. Delete wins (D9): no precondition; delete -> update stays a rejected 404, update -> delete deletes.

**Mechanism.** The check is a read followed by a conditional write that repeats it atomically: the write's filter pins every checked field to the value just OBSERVED (not to the client's `base`), `{field: null}` for absent, a Date for a date, lists as `$size` plus positional paths (`tags.0`, `subtasks.0.title`, ...) because MongoDB's equality on a subdocument also compares key order. If another request changed a checked field between the read and the write, the write matches nothing and the service re-reads and evaluates again (up to `MAX_BASE_ATTEMPTS` = 4, then a retryable 503 `TASK_BUSY` -> `failed`; nothing was written). A miss that is really a removed due date keeps its #43 `TASK_DUE_DATE_REMOVED` answer. One more indexed condition per based update, no extra write, no new collection.

**Invariant for 62B (D11, base immutability).** `base[field]` is the canonical stored server-derived value at the start of the user's FIRST unsent edit of that field. Later local edits of that field change only `requested`, never `base`, until that field's mutation is settled or resolved (server A, user types B, then C, then D: base = A, requested = D). Coalescing in the queue must keep the earlier entry's `base` for a field it already holds. "Keep mine" is a fresh normal mutation whose base is the current server value; "Use theirs" drops the local value; no merge editor.

**Evidence.** `taskSync.conflict.routes.test.ts` (35 tests, strict in-memory doubles, extended with `$and`, `$size` and Date equality): unbased last-write-wins characterisation, conflict / no write / no marker / replay judged again, D5, different fields, all-or-nothing, absent and clear, instants, trimming, lists and subtasks, legacy defaults, completion independence, delete vs update both orders, base validation, fingerprint, races (re-check conflicts, applies on D5, bounded 503 that blocks the task's later mutations), #43 recovery. `taskConflict.writePaths.test.ts` (9 tests): the filter the REAL Mongoose model sends to the driver. Mutation checks: dropping the pinned filter and dropping D5 are each caught. **Real-MongoDB gate: PASS (CI, after 62A):** `taskConflict.realmongo.test.ts` (16 tests: MongoDB equality for strings, dates, absent, lists, subtasks incl. different stored key order, legacy documents, `$slice` with base; ten-way concurrent conflicting updates apply exactly once; same-value requests never conflict; different fields never collide; one mutation id raced against itself) ran against real MongoDB in CI and passed, so subtask equality holds and no last-write-wins fallback (D6) is needed.

## Task Conflict Handling, Client (Issue #62B)

Builds on the server contract above (62A). Decisions D1-D11 of `claude/audit-issue-62.md` apply; this is the client half. Code: `offline/conflicts.ts` (pure rules), the queue (`queueActions.ts`, `syncQueue.ts`), `localMutations.ts`, `batchTransport.ts`, `queueProcessor.ts`, `useDashboardSync.ts`, `useDashboardTasks.ts`, `SyncIndicator.tsx`.

**Capturing the base (D11).** `commitLocalMutation` gives every update of a task the server has a `base`: for each checked field the edit CHANGES, the value stored when the user acted (the last server-adopted copy). A field the edit merely repeats gets none: the edit form sends every field on every save, and a repeated field must not turn another device's change into a conflict the user never caused (it stays last-write-wins). Dates compare as instants; absent optional fields are `null`; lists are whole values. The base is stored on the queue record (optional, so entries queued before this keep today's behaviour, no migration) and survives a reload.

**Invariant (D11).** `base[field]` is the stored, server-derived value at the start of the FIRST unsent edit of that field; later local edits change only the payload (server A, user B, C, D: base A, requested D). Queue contract rule 7 enforces it in `applyActionToQueue`: a merge keeps the earlier entry's base for every field it holds and adds a base only for fields it does not hold; an entry without a base stays without one (its stored values may already be local edits); a create never has a base; only a resolution (`rebase`) replaces a base. Coalescing, the completion boundary rules (#59) and the mutation id regeneration (#60) are unchanged.

**What is sent.** The batch update mutation carries `base` only when it is non-empty. Creates, completions and deletes never do. The single-task fallback requests carry none: they stay last-write-wins.

**Residual updates.** After a request, edits made while it was out become a new update. Its base per field: a field the sent edit carried is based on the value the server STORED for it, read from the canonical task the server returned for that mutation (`SettledEntry.serverTask`, `canonicalBase`), never from the submitted payload, because the server normalises (a title sent as `  My task  ` is stored `My task`); if an applied answer carries no task nothing is guessed and the residual has no base (last-write-wins); another field keeps its earlier base. When the answer was a conflict nothing was applied, so every field keeps its ORIGINAL base: the late edit is kept (never silently lost) and, if the field changed again, conflicts again instead of overwriting.

**On a `conflict` answer.** `batchTransport` throws `TaskConflictError`; the processor (not a rejection, not a failure) removes the entry, records a `ConflictedMutation` (task, conflicted fields with base/requested/current, the discarded payload, the base it carried) in the run result, adopts the server's current task through the same transaction that decides staleness (a newer local edit is never overwritten; a completion still waiting behind the edit keeps the local copy), and carries on: a conflict does not block later work. The device is not claimed synced while a conflict is unresolved.

**Resolution (D7, D8).** Session memory only, as for rejections: `useDashboardSync` turns each conflict into a notice holding the conflict, shown by `SyncIndicator` with two buttons. Use theirs: nothing to do (the server's values are already shown); the notice is removed. Keep mine: `useDashboardTasks.keepMineAfterConflict` queues the discarded values again as an ordinary new edit whose base for the conflicted fields is the server's value the user has just seen (`keepMineEdit`); it replaces a stale base of a still-queued edit of the same field (`rebase`). No merge editor, no per-field chooser. Dismiss clears refusals but never a conflict. A task deleted meanwhile refuses Keep mine like any edit of a deleted task (delete wins, D9). Known limits: a notice lost by a reload leaves the server's values in place (the discarded edit is gone, as with any session-only rejection); a second conflict on the same field after Keep mine needs a second decision.

**Evidence.** `conflicts.test.ts` (pure rules), `queueActions.base.test.ts` (merge rules), `conflicts.realdb.test.ts` (real idb layer, real processor and settle: base capture, D11 sequences incl. a randomised property, reload persistence, what is sent, conflict settle, late edit during the answer, completion waiting, residual bases incl. the server-normalised title and an answer without a task, Keep mine), `useDashboardSync.conflicts.test.ts`, `SyncIndicator.test.tsx`. Client suite 104 files / 2069 tests, `tsc -b` clean. Mutation checks: later-base-wins, unchanged fields getting a base, residual base order, a conflict dropping late edits, adopting over a waiting completion, no base captured, base not sent, residual base taken from the sent payload instead of the server task: each caught (the equivalent mutant "a create gets a base" is covered by the no-base merge rule). 62A real-MongoDB gate (`taskConflict.realmongo.test.ts`): PASS in CI. Not covered: a real browser's IndexedDB and multi-tab timing, `vite build` (needs the production API URL).

## Projects and Membership Foundation (Issue #70, Team/Projects P2)

The server-side security boundary for Projects. Spec: `claude/audit-team-projects.md` (D1-D18, locked). Off by default.

**Flag.** `PROJECTS_ENABLED`; only the exact string `true` enables it. Off: nothing is mounted (every `/api/projects` path gets the standard unknown-route 404), the project modules are never loaded and the project models are never registered, so Mongoose creates no collection or index for them. The routes are loaded lazily in `app.ts`; the `require()` fallback there is for `npm run dev`, where ts-node-dev cannot resolve the `.js` import to the `.ts` source. (The `/mcp` lazy load has no such fallback, so it does not load under `npm run dev`; not changed here.)

**Models** (new collections only). `Project`: `name` (1-80, trimmed), `description` (optional, up to 1000), `status` `active`/`archived`, `archivedAt`, `createdBy` (attribution only: it grants nothing). `ProjectMember`: `projectId`, `userId`, `role` `owner`/`member`, `status` `active`/`left`/`removed`, `joinedAt`; unique `(projectId, userId)`, so a returning member must reuse the row; index `(userId, status)`.

**Routes** (all behind `requireAuth`; the JWT is unchanged and carries no role):

| Route | Action checked | Notes |
|---|---|---|
| `GET /api/projects` | (caller's own) | Active memberships, newest first; `?includeArchived=true` (exactly) adds archived |
| `POST /api/projects` | (any signed-in user) | `{name, description?}`, 201; creator becomes owner |
| `GET /api/projects/:projectId` | `project.read` | |
| `PATCH /api/projects/:projectId` | `project.update` | `name` and/or `description` (null or blank clears) |
| `POST .../archive`, `.../unarchive` | `project.archive` | Idempotent; the first `archivedAt` is kept |
| `GET .../members` | `project.read` | Active members: `userId`, `name`, `role`, `joinedAt`; never an e-mail |

Bodies are strict: any field other than `name` and `description` is a 400.

**Authorization.** `requireProjectAccess(action)` reads the caller's ACTIVE membership and then the project on every request, so a removal or role change applies to the next one. Not a member, left, removed, no such project, malformed or undecodable id: the same `404 {message: "Project not found"}`; body validation comes after, so it reveals nothing. `can(actor, action, project)` (`utils/projectPermissions.ts`) is the only rule set, over the whole D4 action list even though only some actions have routes yet. Owner: everything. Member: read, activity, and the task actions; NOT `project.update`, `project.archive`, `member.remove` (of others) or `member.invite` (D4 calls it "optional by setting"; there is no setting: owner only, locked in P3). Archived: only `project.read`, `activity.read` and `project.archive` (unarchive). A role that may never do it gets `403 FORBIDDEN`; one that could, were the project active, gets `409 PROJECT_ARCHIVED`. The PATCH write also filters on `status: active`, so an archive that lands after the check is not written over. Per-task rules (D5) are P5's, on top of `can()`. A new route with `:projectId` must start with `requireProjectAccess` and be added to the matrix in `tests/projects.routes.test.ts`, which reads the router and fails otherwise.

**Creation.** Two writes without a transaction, project first: if the membership write fails, the project left behind is unreachable and unlisted, and does not count toward the limit. It is not deleted (nothing is purged, D12). Limit: 10 owned ACTIVE projects (`409 PROJECT_LIMIT_REACHED`), counted through active owner memberships. It is an abuse bound, not an invariant: simultaneous creates can overshoot it, and it is checked at creation only, so archive -> create -> unarchive can take an owner past it. Rate limit: 20 creation attempts per user per hour, successful or not (process-local, see Rate Limiting).

**Boundary with personal data.** No personal model, route, cache or response changed; no project file imports task, history, Growth, reminder, push or MCP code (`tests/projects.structure.test.ts`).

**Not built.** Client UI and exposing the flag to it, including the invitation accept page (P4 or P4b); project tasks and assignments (P5); activity and outbox (P6: P2 and P3 record no activity, acceptable only while the feature is dark, D17); My Work (P7); notifications (P8); MCP project tools; offline project writes; any hard delete. Invitations and membership changes are the next section. Keep the flag off in production.

**Tests.** `projects.routes.test.ts` (route-by-route isolation matrix against strict in-memory doubles), `projectPermissions.test.ts` (every role x action x status), `projects.flag.test.ts`, `projects.structure.test.ts`. `projects.realmongo.test.ts` is the gate for what doubles cannot show: the unique index (incl. concurrent inserts), isolation with real casting and filters, concurrent archives and the conditional update. It needs a MongoDB binary.

## Invitations and Membership (Team/Projects P3)

Server only, behind the same `PROJECTS_ENABLED` flag. Spec: D11-D13 of `claude/audit-team-projects.md`.

**Deployment requirement.** Sending, revoking and accepting an invitation, leaving, removing a member and ownership transfer are MongoDB transactions, so `MONGO_URI` must point at a replica set. Every Atlas cluster, Free included, is one. A standalone `mongod` (the usual local install) answers these six with `503 TRANSACTIONS_UNAVAILABLE`, logs why and writes nothing; the other project routes work on it. Local development needs a replica set (a development Atlas database, or `mongod --replSet`).

**Routes** (all behind `requireAuth`):

| Route | Action checked | Result |
|---|---|---|
| `POST /api/projects/:projectId/invitations` `{email}` | `member.invite` | 201 `{invitation, delivery}`, `delivery` = `sent`, `failed` or `unknown` |
| `GET .../invitations` | `member.invite` | Pending ones, expired included and marked |
| `DELETE .../invitations/:inviteId` | `member.invite` | 204, also if already revoked; 409 if accepted; 404 if not this project's |
| `POST .../leave` | `project.read`, then role must be member | 204; owner: `409 OWNER_CANNOT_LEAVE`; allowed when archived |
| `DELETE .../members/:userId` | `member.remove` | 204, also if already removed or left (revokes pending invitations to them); self: 409; never a member: 404 |
| `POST .../transfer-ownership` `{userId}` | `member.remove` | 204; target must be an active member |
| `POST /api/invitations/accept` `{token}` | the token plus the account | 200 `{project, alreadyMember}` |

D4 has no action for listing, revoking, transfer or leaving, so the existing ones are used. There is no preview route.

**Tokens.** 32 random bytes; only the SHA-256 is stored. The token goes into the e-mail (`APP_BASE_URL/invitations/accept#token=...`, in the fragment) and the accept body, and is never returned or logged. The client page for that link does not exist yet. A link works once, for 7 days.

**Who can accept.** Only the account whose stored e-mail equals the invited address. This is a later decision that replaces D11's "the accepting account's email is NOT required to equal the invited address". Limit of that protection: registration does not verify e-mail, so for an address with no account yet, someone holding the link could register that address and accept.

**Accept errors.** Unknown, malformed, expired, revoked, used by someone else, addressed to another account, or issued before this person last left or was removed: one `400 INVITATION_INVALID`. With a live invitation of their own: `409 PROJECT_ARCHIVED` or `409 MEMBER_LIMIT_REACHED`, neither consuming it. An active member gets 200, keeps their role, and a pending invitation stays unused, so repeating an accept is harmless.

**Leaving and removal** stamp `endedAt`, and in the same transaction revoke the pending invitations to that account's address. Accept also refuses an invitation issued at or before `endedAt`. A later invitation reactivates the same row, always as `member`. Removing someone who has already left or been removed revokes the invitations to them sent since, and leaves their status and `endedAt` as they were. Someone who never was a member cannot be "removed": revoke their invitation by id.

**The project lock** (`services/membershipTransaction.ts`). Sending (a new invitation or a resend), revoking, accepting, leaving, removing and transferring each run in a transaction that first increments `Project.membershipRevision` (without touching `updatedAt`). Snapshot isolation alone would let two transactions that read the same rows and write different ones both commit; writing the project first makes them, and an archive, serialize. The permission check is repeated inside. A new membership or invitation write must go through `withProjectLock`.

**What the lock does and does not promise.** Overlapping requests take effect in one order or the other, never a mixture. So a revoked invitation never becomes pending again, and no invitation stored before a removal stays pending after it. It does not decide the order: if a revoke or removal goes first and an owner's send to the same address follows, that send is a new invitation and stays valid (after a removal, it lets the person rejoin). To undo it, revoke it or remove again. The order is compared by application timestamps and the invitation must be strictly later than the removal, so a same-millisecond tie or clocks that differ between server instances can leave such a new invitation unusable until it is sent again; this fails closed.

**One owner.** A partial unique index allows one active owner per project; only transfer changes an owner row, demoting then promoting in one transaction.

**Sending.** No account is looked up by the invited address. Without an e-mail provider or a plain http(s) `APP_BASE_URL`: `503 INVITATIONS_UNAVAILABLE`, nothing created. Otherwise the invitation is stored and committed, and only then sent with the `definite-only` policy; no transaction is open while the provider is waited on. If the write does not commit, nothing is mailed. The invitation is kept whatever the send result (`failed` and `unknown` are reported; inviting again resends). A revoke, removal or newer send between the commit and delivery leaves that e-mail with a dead link; a server stop in that gap leaves a pending invitation that was never mailed. One pending invitation per (project, address): inviting again gives it a new token and expiry **before** sending, so the previous link stops working even if the new mail fails. The inviter and project names are untrusted: one line, control and format characters removed, HTML escaped; fixed subject, no description. They can still contain text a mail client turns into a link.

**Limits.** 25 active members, checked at accept under the lock (concurrent accepts cannot overshoot). 100 unexpired pending invitations, checked at send under the lock (concurrent sends cannot overshoot). Transfer and unarchive do not check the 10-owned-projects limit. Rate limits, per process: invitations 20 per user, 60 per IP and 3 per (sender, address) per hour; accepts 20 per user and 60 per IP per 15 minutes.

**Known edges.** Rename, archive and unarchive are single writes outside any transaction that rely on the route's permission check, so one already in flight from an owner can apply just after they transfer ownership away. Listing invitations also relies on the route's check. Invitations survive their sender leaving or transferring ownership. Expired rows stay in the pending list, do not count towards the 100, and the list is not paginated.

**Tests.** `projectInvitations.routes.test.ts` and `invitationMessage.test.ts` use strict doubles whose transaction rolls back but never conflicts. Atomicity, the lock and the unique indexes are gated by `projectInvitations.realmongo.test.ts` (one-node replica set) and `projectTransactions.standalone.realmongo.test.ts`.

## Personal Task List Ownership (Team/Projects P4a-0)

The offline personal task list (`tasks` key) used to be unowned: after sign-out and sign-in as another account, the next account saw the previous one's tasks while offline, and a late response for the first account could be stored for the second.

- `src/offline/taskList.ts` owns the rules. The list is stored with a `tasks_owner` key written in the same transaction. `readTaskList(tx, accountId)` returns nothing unless that account is the signed-in account and the stored owner (so naming an account is not a key to its list; `getCachedTasks` follows the same rule). Anything that must read another account's list needs its own deliberately named primitive. `writeTaskList` refuses unless the account is the signed-in account, whether or not the next account has stored anything yet (the rule does not depend on who reached the slot first).
- `getCachedTasks`, `setCachedTasks`, `updateCachedTasks`, `commitLocalMutation`, `reconcileServerTasks`, settle and the sync queue all go through these helpers; none reads `tasks` directly.
- A list stored before owners existed is claimed on startup by the restored session (`claimLegacyTaskList` in `main.tsx`), or emptied when nobody is signed in.
- Late work is dropped by identity: `fetchFreshTasks` and AI creation compare `sessionGeneration`; `useDashboardTasks` pins the account it mounted with and refuses to commit for a different one.
- Intentional tradeoff: this is ONE slot with an owner label (`tasks` + `tasks_owner`), not a per-account store. When B writes, B takes the slot and A's cached list is gone; A's durable sync queue is separate (`sync_queue:<userId>`) and is not lost. Isolation, not per-account offline retention, is what this guarantees. A `tasks:<userId>` layout is a possible later change if keeping each account's offline list is wanted.
- Startup claim relies on auth hydration being synchronous: `authStore` reads token and user from localStorage while the store is created, so `useAuthStore.getState()` in `main.tsx` is already the restored session.
- `useDashboardTasks` pins the account AND the `sessionGeneration` it mounted with, so the same account signing out and in again also makes its unfinished work stale. `persistTasks` checks that again when its store finishes, before touching React state, the ref or the snapshot (a store begun for A that completes after B signed in is not shown).
- Project data (P4a) must not use the `tasks` key; it uses account-tagged `project:<userId>:<projectId>:...` keys.
- Results are checked again where they are consumed: `fetchFreshTasks` compares `sessionGeneration` after the network answer AND after `reconcileServerTasks` (the store can wait on the lock, and a refused store still returns a list), `reportRejections` does the same around `settleRejectedLocalState`, and `getCachedTasks` re-checks the signed-in account after its reads.
- Known equivalent mutants (defence in depth, no test can tell them apart now): the first `sessionGeneration` check in `fetchFreshTasks` and passing `ownerId` to `reconcileServerTasks`; the later checks and the refused write cover the same cases.

## Project Shell and Read Cache, Client (Team/Projects P4a)

Read-only project pages. Client only; no server change. Not in P4a: invitations and acceptance (P4b), create/rename/archive, leave/remove/transfer, project tasks, activity, My Work, notifications, offline project writes, MCP project tools, a project switcher.

- Routes (ProtectedRoute + `projects/ProjectLayout`, a layout of its own because the dashboard status line says changes are saved and sync later, which is false for projects): `/projects`, `/projects/:projectId`, `/projects/:projectId/members`. `returnPathFrom` allows exactly these shapes (project ids are 24 hex digits), nothing else under `/projects`.
- Feature detection is `GET /api/projects` (`projects/projectsFeature.ts`): 200 enabled; 404 disabled (the route is not mounted) and every saved project copy of the account is removed; a network failure, 5xx or 429 is unknown, never disabled, and is treated as enabled when the account has a saved list (so it stays readable offline). The answer is keyed by `sessionGeneration`: a new session starts unknown and an answer for an old session is dropped. The Projects entry in the dashboard header shows only when enabled. Asked once per session; if the first ask fails with nothing saved the entry stays hidden until the next session or until a project page gets an answer.
- Every read (`projects/useProjectRead.ts`): server first, a saved copy only when the server cannot answer or the browser is offline. States: loading, fresh, cached (labelled "offline" or "can't reach the server", with when it was saved, read only), error (nothing saved, with Try again), not-found, unavailable. 404/403 on a project beats any copy: its detail and members copies are removed and never shown; a 404 whose message is "Route ... not found" means projects are off, not that the project is missing. A copy is never shown while the server is still answering.
- Cache (`projects/projectCache.ts`) uses keys `project:<userId>:list`, `project:<userId>:<projectId>:detail`, `project:<userId>:<projectId>:members`, never `tasks`; each value repeats the account. Read, write and removal act only for the SIGNED-IN account (naming another account is not a key to its entries; a read re-checks after the IndexedDB read; a write re-checks inside its transaction). The auth store empties it: `clearAuth` removes every project copy, `setAuth` removes every copy not belonging to the new account. Late work is dropped by `sessionGeneration` (the same mechanism as the task list); there is no second auth lifecycle.
- Consequence: signing out, or a 401 that ends the session, removes the saved project copies, so a session that expired cannot read projects offline afterwards.
- Reads can degrade to cache; writes cannot silently become offline writes (there are none in P4a).
- Tested locally: client suite (fake-indexeddb, real auth store, HTTP service replaced) and a real-Chromium run against the dev server and a production build with a faked API (enabled, disabled, offline reading, network/503/429, server-beats-cache, account switch, late response, return to a project page, phone width). In the browser a page for A is unmounted by the guard when A signs out, so the late-response protection there rests on the unmount; the `sessionGeneration` guard is exercised by the unit tests with the page kept mounted.
- Not proven: a real server, Safari/Firefox, screen readers, real offline PWA reload (the app shell is not served offline in the dev run).

## Projects Shell and Header (Issue #84, step 1)

`projects/ProjectLayout.tsx` is still a layout of its own (no dashboard sync status line), but it now looks like the Personal workspace: the global `app-shell` / `top-nav` / `brand` / `user-actions` classes give the same brand-coloured header, and `projects.module.css` adds the rest from theme tokens only (no fixed colours).

- **Workspace switcher** (`nav` named "Workspace"): `Personal` goes to `/dashboard`; `Projects` is marked `aria-current="true"` (it is the workspace you are in, not the current page).
- **Projects navigation** (`nav` named "Projects navigation"): `All projects` (`/projects`, exact) and `My Work`; `NavLink` marks the one you are on with `aria-current="page"`, and neither on a single project.
- The brand name is a `span`, not a heading: every page below supplies the one `h1`.
- Content width is the shared `--content-width` token (Issue #53), the same column as Settings, Reminders and Insights.
- At 767px and below the switcher and navigation each take a full row under the brand and account.
- Not part of this step: the pages inside the shell (list, overview, tasks, members, activity, My Work) are restyled one at a time afterwards.

## Projects List Page (Issue #84, step 2)

`ProjectsListPage` inside the shared shell. Layout and styling only; no API, route or create-logic change.

- **New project is behind a button.** The heading row holds `Projects` and a `New project` toggle (`aria-expanded`, `aria-controls="new-project-panel"`). The fields are closed when there are projects and open when there are none; once the person chooses, their choice is kept. A successful create (the answer, or the reconcile re-read) closes the fields through `onCreated`.
- **The form is hidden, never unmounted.** `NewProjectForm` keeps its safety state (online only, no retry of an unclear answer, the unresolved lock, the re-read as the same session). Collapsing only sets `hidden` on the fields panel; the created / refused / unresolved notices sit outside that panel and stay on screen. Tests that look for "no form" use `expectNoForm()` (heading AND toggle absent), because a collapsed heading alone proves nothing.
- **Cards** show name, role badge, a 2-line description (not for archived), and `Updated <time>`; the whole card is the link. Archived cards use a sunken background and an `archived` badge.
- **Dates** come from `projectDates.formatProjectDate`: `2 Nov`, with the year only when it is not the current year, both decided in the person's effective time zone.
- **Empty state** is a short explanation, not a bare line. Offline, a saved copy shows no toggle (creating needs the server's own answer).
- Page-specific classes were added to `projects.module.css`; the shared `.card`, `.badge`, `.notice`, `.list`, `.form` are untouched (71 uses on other pages) and are consolidated page by page in later steps.

## Project Overview and Section Tabs (Issue #84, step 3)

The overview (`ProjectDetailPage`) and the four project pages share one tab bar. Layout and styling only: no API, route, role rule or write logic changed.

- **`ProjectTabs`** (`nav` named "Project sections"): Overview | Tasks | Members | Activity, on all four pages. `NavLink` marks the page you are on with `aria-current="page"`; Overview is matched exactly. It replaces the old "← All projects" and "← Project" links (the shell already has All projects).
- **Header:** the name is the `h1`; your role and "archived" are badges beside it (the role keeps a visually hidden "Your role:" for screen readers); the description sits under it.
- **Recent activity** is a card with an "All activity" link. Each entry shows the sentence and `formatActivityTime` ("27 Dec, 14:05", the year only when it is not the current one, in the person's effective time zone), with the full local time as the tooltip. The full Activity page uses the same list.
- **Settings** (owner, on a fresh answer only, as before) are a card with an **Edit details** button (`aria-expanded`, `aria-controls`); the fields start closed on the page (`startOpen={false}`; the component default is open). The draft, the write lock and the result line ("Saved.", "Check again") live in `ProjectSettings` outside the fields, so closing them loses nothing and the result stays on screen.
- **Danger zone** (`DangerZone`): Archive / Unarchive (inside `ProjectSettings`, one write lock) and Leave are grouped in a warning-toned card. An owner sees Archive and the note that an owner cannot leave (with the Transfer ownership link); a member gets the zone with Leave only. Each action keeps its own confirmation. Not offered on a saved copy.
- Page-specific classes are in `projects.module.css`; the shared `.card`, `.badge`, `.notice`, `.list`, `.form` are untouched (the Members, Tasks and My Work pages still use them).

## Project Tasks Page (Issue #84, step 4)

`ProjectTasksPage` inside the shared shell and tab bar. Layout and interaction only: the write queue, the "unconfirmed change" lock, Try again / Discard, the close/reopen rule (`mayClose`), the fresh-answer-only controls and the as-entered due dates are unchanged (the source guards in `projectTasks.structure.test.ts` and `projectTaskWrites.structure.test.ts` now cover `TaskActions.tsx` as well).

- **Heading row:** `Tasks` and the **New task** button (shown only when writing is possible and the form is not open). The create form opens as a card under the filter.
- **Filter:** Open | Closed as one segmented control; the same `aria-pressed` buttons.
- **Cards:** title, a priority badge (the word is always shown; only `high` has its own warning tone, so colour is never the only cue), the description, the "Due … · #tags" line exactly as before, assignees, and a closed card is sunken. The Edit form uses the same card look.
- **Actions** (`TaskActions`): one "…" button per card (`Actions for <title>`) that discloses Edit, Close or Reopen, and Delete (danger tone, last). It is a disclosure of ordinary buttons, not an ARIA menu: Tab and Enter work as everywhere, Escape closes it and returns the focus, so does a click elsewhere or choosing an action. The items keep the names `Edit <title>`, `Close <title>`, `Reopen <title>`, `Delete <title>` and are disabled while a write is out. Delete still asks first; while it asks, the "…" button gives way to the confirmation.
- **Assignees:** chips with each person's status ("Ada (Doing)"). On a fresh open task a **Manage** button (**Assign…** when nobody is on it) reveals the status select, Unassign and the Assign picker; closed and saved-copy cards show the old read-only text ("Assigned: Bob (done)").
- Page-specific classes are in `projects.module.css`; shared classes are untouched.

### Projects shape and colour rules (Issue #84, step 4 follow-up)

Applies to every page inside the Projects shell (`projects.module.css`, guarded by `projectsStyle.test.ts`).

- **Radius scale:** `--pr-radius: 6px` for surfaces (cards, panels, popovers, the segmented control), `--pr-radius-sm: 4px` for controls, badges and chips; a nested shape is the outer radius minus the gap between them. No pills, and no global `--radius-*` token in this file. Inside `.shell`, inputs, selects, textareas and buttons are forced onto the same scale over the global 12px.
- **Separation:** one device per boundary. Whitespace groups related things (title, description and meta sit close); a 1px hairline (`--color-border`) separates a card's content from its assignee zone and the rows of the Manage panel. Cards use 1px borders.
- **Control outlines:** `--pr-control-border` (55% of the text colour over the surface) is 3.0:1 or better in all six themes, as WCAG 1.4.11 asks for controls. The shared `--color-btn-secondary-border` and `--color-input-border` were measured at only about 1.5-2:1 in Sunrise, Midday, Sunset and Night, so Projects does not use them for outlines (the global inputs elsewhere in the app still do; not changed here).
- **Colour pairs** (measured with translucent colours composited, in all six themes): high priority is `--color-warning` on `--color-warning-bg` (4.8:1 or better; primary text on that tint had been 1.3:1 in Dark Mono); badge and chip text on the sunken surface is `--color-text-primary` or `--color-text-secondary` (7.3:1 or better), never tertiary (4.2:1 in Sunrise); danger buttons use `--color-danger` (4.5:1 or better on surface and sunken).

## Projects Members Page (Issue #84, step 5)

Layout and styling only; no safety logic changed. Members are one hairline-separated row each (name, role tag, join date), not stacked cards. For an owner, a member's Remove and Make owner… sit behind the same "…" disclosure as the task cards (`TaskActions`, labelled "Actions for <name>"); the menu items keep their old accessible names and are disabled by the same `locked` rule. The confirmations (remove, transfer ownership with the typed project name, resend) stay inline under their row, with focus on Cancel and Escape closing them; the destructive ones use a danger-coloured border and a danger button. Invitations are one card: an inline email field and Send invitation, then pending invitations as rows with Resend and Revoke (and an Expired tag). The rows use the Projects shape and colour rules (`--pr-radius`, `--pr-control-border`, secondary text on the surface). Tests that look for owner controls now open the menu first, and "no owner controls" checks assert the "Actions for" triggers are absent, since a closed menu hides the items anyway.

## Projects Activity Page (Issue #84, step 6)

Layout and styling only; the read side is unchanged (online only, never saved, no writes). The full feed now sits in the same `activityCard` as the Overview's recent activity, so the two views match. "Show older activity" gets a hairline above it and an outlined control button, and the empty state is a muted secondary-text line.

## Projects My Work Page (Issue #84, step 7)

Layout and styling only; the read side (online only, never saved, nothing written) and the bucketing (Overdue, Today, Upcoming, No date, with due times shown as entered) are unchanged. Each task is a bordered card that links to its project's tasks page, in the same card style as the tasks page: title, status and priority badges (high priority uses the warning colours, as on the tasks page), then the project name and due date in secondary text, with the due text in the danger colour in the Overdue group. Cards have a hover border and a visible keyboard focus ring.

## Invitation Acceptance, Client (Team/Projects P4b)

The page the invitation e-mail opens. Client only; the P3 API is unchanged (`POST /api/invitations/accept`, token in the body). Not in P4b: a project preview (the server has none, D11), invite/resend/revoke/remove/leave/transfer or other administration (P4c), project tasks.

- Route `/invitations/accept`, deliberately NOT wrapped in `ProtectedRoute` (its redirect would drop the fragment, and a signed-out visitor needs the page); it renders by the same launch `access` rule (hold, waiting room, signed-out view, signed-in view). The path is probed for readiness for anonymous visitors like the other public auth pages.
- The link carries the token in the URL fragment (`#token=...`). `main.tsx` calls `takeInvitationFromAddress()` before React renders, and the function itself takes a token only when the path is exactly `/invitations/accept` (a `#token=` fragment on any other path is left alone, neither stored nor scrubbed): a well-formed token (43 base64url characters, as the server) goes into `sessionStorage` (`halotasks_pending_invitation`, this tab only; memory fallback if storage is blocked) and the fragment is removed with `history.replaceState` (path, query and router state kept). A damaged fragment is scrubbed too and reported as damaged. A newer link replaces an older token. A link opened in a tab already on this page changes only the fragment, so the page re-checks on every fragment change. The token never goes to localStorage, IndexedDB, router state, a URL, the console or an error message.
- Signed out: Sign in and Create an account, each remembering only `{from: '/invitations/accept'}`. `returnPathFrom` allows exactly that path and drops any query or fragment, so sign-in returns to the page with the token still held and not in the address. A new account goes to the accept page first when an invitation is held (`afterRegistrationPath`), onboarding offered after joining; with none held registration is unchanged.
- Signed in: "Join a project", "Signed in as <email>", Join / Use another account / Dismiss. Nothing is sent on load; a double click sends one request; offline disables Join. The page does not name the project before joining. The invited e-mail is bound by the server: any problem with the invitation itself, including a different account, is one `INVITATION_INVALID` answer, shown as "invalid, expired, or sent to a different e-mail address".
- Answers (token kept unless stated): 200 joined or already a member (token removed, link to the project); 400 INVITATION_INVALID (kept until dismissed, no retry, Use another account); 409 PROJECT_ARCHIVED / MEMBER_LIMIT_REACHED, 429, 503 TRANSACTIONS_UNAVAILABLE, 404 (projects off), network failure or other 5xx (all kept, Try again). Retrying is safe: an active member gets success.
- The token leaves only after success, an explicit Dismiss, or an ordinary sign-out. Ordinary sign-outs go through `auth/signOut.ts` (AppLayout, ProjectLayout, WaitingRoom); a session that ends by itself (expiry, a 401) calls `clearAuth` directly and keeps the token, as does "Use another account". `src/test/signOutPaths.test.ts` pins the only files allowed to end a session, so a new one has to choose.
- Account safety: an answer is bound to the session that clicked Join (`captureSession`, `sessionGeneration`); if the account changed meanwhile it is neither shown nor acted on, and does not clear the token. The in-flight lock is per request (a symbol; a finished request releases it only if it still holds it), and when `sessionGeneration` changes under the mounted page the page returns to a fresh, usable Join for the new account, so A's pending request can never leave B on a disabled "Joining…". The per-request release check is defence in depth: the disabled button already stops a second click, so no UI test can tell it apart (the reset-on-session-change is tested and mutation-checked).
- **Contract with the real P3 API.** `halotasks-server/tests/contracts/invitationAccept.json` is the one canonical description of `POST /api/invitations/accept`. The server test (`projectInvitations.routes.test.ts`, "the accept contract the client relies on", real Express app, strict in-memory models) proves the server answers exactly that: valid invitee 200 with `{project, alreadyMember}` and the canonical project keys; repeat accept 200 `alreadyMember: true`; wrong account, garbage token and expired token the same 400 `INVITATION_INVALID`; archived 409 `PROJECT_ARCHIVED`; full 409 `MEMBER_LIMIT_REACHED`; standalone database 503 `TRANSACTIONS_UNAVAILABLE`; 429 after the per-user limit. Both tests also check the canonical request (method, path, and a body of exactly the canonical keys with a 43-character base64url token). The client test (`src/invitations/invitationContract.test.ts`) feeds the same file through the real `apiClient` (interceptors included), `invitationService.accept` and `problemFrom`, replaying only the network hop. Changing the file fails whichever side no longer matches. The in-memory models are the P3 tests' existing doubles, not a new fake API; the real-Mongo accept suite stays CI-gated.
- Limits: `sessionStorage` is per tab, so signing up in another tab means opening the e-mail link again. Not proven: the real invited-e-mail decision against a real MongoDB (the real-Mongo suites are the owner's CI gate), real e-mail clients keeping the fragment, installed-PWA link opening, Safari/Firefox, screen readers.

## Project Creation, Client (Team/Projects P4c, Patch 0)

The minimal "New project" form on `/projects`. Client only; the P2 API is unchanged (`POST /api/projects`, body `{name, description?}`, 201 `{project}`). Not in this patch: any project administration (settings, leave, remove, transfer, invitations: later P4c patches), project tasks, activity, My Work.

- **Where it is offered.** Only on what the SERVER last answered for the list (a fresh read, also while that list is re-reading after a create, so the confirmation stays on screen), never on a saved copy, an error, the first load, or a different account's list. Offline it shows one line and no fields. Nothing is queued or stored by creating; the only thing written to storage afterwards is the list the page re-reads (the existing list cache), never the form's text.
- **Client checks** mirror the server's (name 1 to 80, description at most 1000, after trimming, a blank description is not sent); the server's answer is the authority.
- **Exact answer shapes, enforced at runtime** (`CREATE_CONTRACT` in `createProjectOutcome.ts`; `halotasks-server/tests/contracts/projectCreate.json` is the canonical copy, read by the server tests that drive the real app, and `projectCreate.contract.test.ts` fails if the two differ, so a test is never stricter than production). A 201 is believed only with exactly the outer key `project`, exactly the nine project keys, the right type for every field, `status: active`, `archivedAt: null`, `role: owner`. A refusal is believed only as an exact body: 400 with one of the three pinned `{message}` bodies, 409 `{code: PROJECT_LIMIT_REACHED, message}` word for word, 429 `{message}` word for word, 404 exactly `{message: "Route /api/projects not found"}`. The server also answers 400 `Only name and description can be set` to any other body key (pinned in the contract; the client never sends one).
- **Three outcomes, never blurred.** `created` (a pinned 201, or evidence from the re-read), `refused` (a pinned refusal, raised before anything is written: these, and only these, prove nothing was created, show the reason and keep what was typed), and `unresolved` (everything else: a 5xx, no answer, a 403, a 404 with another text, a 400 with another message, a 201 of another shape, or a re-read that does not show the project). An unknown answer is never acted on destructively: creating removes nothing from any cache and records no feature status.
- **A lost answer is never retried, and absence proves nothing.** Creating is not idempotent (two sends make two projects), and the P2 create is not atomic (the project and the owner membership are separate writes), so a 500 can leave an orphan project that `GET /api/projects` never lists. On an unresolved answer the form closes and the SAME session re-reads the list (bound to the session that clicked). A project that is new since the list the form was shown on AND has the requested name is reported as created. Otherwise, or if the re-read fails, the form stays closed in an explicit unresolved state ("…isn't in your projects, but that doesn't prove it wasn't created" / "We couldn't confirm whether X was created") with Check again; the client never says "not created" for it and never re-enables creating because the project is absent. Only a pinned refusal re-enables creating. Leaving the page and coming back is the person's own choice outside this form.
- **Known limitation (causality).** A new id with a matching name is evidence, not proof, that THIS request created it: a project with the same name created concurrently by the same account (another tab or device) is indistinguishable and would be taken for it. The server offers no request id to tell them apart (no server change in this patch).
- **Account safety.** The request is bound to the session that clicked and is refused before any HTTP request is built when no session is given (`projectService.create` takes a non-null `BoundSession`); the re-read is bound too. An answer for an earlier session is neither shown nor acted on, and does not ask the page to re-read. The in-flight lock is per request (a symbol) and carries its session, so a lock taken under another account is not a lock. The form's whole state (fields, status, uncertain/unresolved notice) is tagged with the session generation and another session's state is never rendered, not even for one frame (the same approach as `useProjectRead`); the page remembers the last fresh list per session.
- **Fix found while building this (P4a hook).** `useProjectRead` kept its state in an untagged value, so for one render after an account switch the previous account's state (a list, a project) was still the current state until the effect that restarts the read ran. Every state is now tagged with the session it was obtained for and a tag that is not the current session reads as loading.
- Tests: `projectCreate.contract.test.ts` (real `apiClient`, service and reader, replaying only the network hop from the canonical file; the production contract equals the canonical file; every 201 field and every refusal body mutated), `NewProjectForm.test.tsx` (where it is offered, creating, confirmed refusals, every lost-answer path, unresolved state and Check again, no previous-session frame after an account switch, two account-switch races for the page and the form on its own), the server contract blocks in `projects.routes.test.ts` (exact request keys, required and optional keys, unknown keys refused) and `projects.flag.test.ts`.
- Not proven: a real server round trip against MongoDB (the real-MongoDB suites are the owner's CI gate), a second device, Safari/Firefox, screen readers.

## Project Settings and Write Infrastructure, Client (Team/Projects P4c, Patch A)

Client only (plus test-only server contract tests); no server behaviour, endpoint, authorization or schema change. Adds rename/description, archive and unarchive for a project's owner, the shared write infrastructure every later P4c patch (leave/remove/transfer, invitations) reuses, and the cache and 404 corrections the P4c review required.

- **Exact answer shapes** (`projectResponses.ts`; canonical copy `halotasks-server/tests/contracts/projectAdmin.json`, read by the server tests that drive the real app and by `projectAdmin.contract.test.ts`, which also proves the production constants equal the file). A 404 means "projects are off" only as exactly `{message: "Route <url> not found"}` for the URL that was sent (the list URL includes its `?includeArchived=true`), and "not yours" only as exactly `{message: "Project not found"}`. A 403 is believed only as the pinned FORBIDDEN body, a 409 only as the pinned PROJECT_ARCHIVED body, a 400 only as one of the seven pinned messages, a 200 only as exactly `{project}` with nine typed keys for the project asked about, in the state asked for, role owner. Anything else (another 404, a 403 with another body, a 5xx, extra keys) is UNKNOWN: it never removes saved copies, never records "projects are off" and never says "this did not happen". This replaces the P4a behaviour (any 404, and any 403 on a project, removed the copies; a regex on the message decided "projects are off").
- **`useProjectWrite` (the one way to run a project write).** Online only, nothing queued or stored. Bound to the session that clicked (the request and the re-read carry it; nothing is sent when the account changed; a late answer for another session is neither shown nor acted on); one request at a time (a per-request symbol lock that carries its session); never retried automatically; state tagged with the session generation so no frame of the previous account is rendered. An unresolved answer triggers a session-bound re-read (`verify`): effect visible -> done (evidence); project gone -> gone; effect not visible in a VALID owner view of this project (judged on the WHOLE response via `projectService.getAnswer`: status 200, body exactly `{project}`, the pinned nine keys, this id, role owner) -> for idempotent ops (all three settings writes: the server repeats them harmlessly) "not applied, try again" is offered; a re-read that is malformed, has an extra key anywhere, is for another id, has an unexpected status or is no longer an owner's view is no evidence and stays unresolved (`readProject` throws); a rename is `applied` when the re-read shows the requested values whatever the project's status is now (it may have been archived since), `not-applied` only when a valid view lacks them; the display read (`projectService.get`, which unwraps) is never used as write evidence; if the re-read cannot run the form stays closed in an explicit unresolved state with Check again. Pinned refusals (403, 409, 400, exact 404) prove nothing changed; 403, 409 and 404 also make the page re-read what is now true.
- **Settings UI** (`ProjectSettings`, on the existing project page; no new route, no `returnPathFrom` change). Offered only to an owner on an answer the SERVER gave in this session (`useProjectRead` now returns `fresh`, the last server answer tagged with session and project; it is state, not a ref); never from a saved copy or a role remembered earlier. While the page re-reads the controls stay on screen (nothing typed or reported is lost) but cannot send. Cached/offline: no controls, one line saying changes are not available. Archived: only Unarchive and the read-only data, with the reason; archive asks first, unarchive does not. The server's answer replaces the page's data (`adopt`) and is saved to the detail copy and the matching entry of the saved list in one transaction (`saveProjectAnswer`).
- **Cache corrections.** `removeProjectCopies` now also removes the project's entry from the saved list (a removed member who is offline no longer sees its name), only on the exact "Project not found". `useProjectRead`'s state is tagged with what was read (scope and project) as well as the session, so a component pointed at another project by the URL never shows or keeps the previous project's data.
- **Not in this patch (by decision):** leave, member removal and ownership transfer (Patch B, documented in its own section below; the server lets members leave archived projects and that stays), invitations (Patch C). After a transfer, Patch B must invalidate the current user's fresh-owner state at once (`reload` hides the controls until a fresh read confirms the role).
- Tests: `projectAdmin.contract.test.ts`, `ProjectSettings.test.tsx` (who is offered what, every refusal, every unresolved path, account switches including a frame probe, offline, project switch, write-service source guards), additions to `projectCache.test.ts`, `ProjectPages.test.tsx`, `projectsFeature.test.ts`, and the server contract blocks in `projects.routes.test.ts` and `projects.flag.test.ts`.

## Leave, Member Removal and Ownership Transfer, Client (Team/Projects P4c, Patch B)

Client only (plus test-only server contract tests); no server behaviour, endpoint, authorization or schema change. Builds on Patch A's `useProjectWrite` and exact-shape rules.

- **Who is offered what.** A member sees "Leave project" on the project page (also on an archived project: the server allows it); an owner has no Leave and a link to the members page ("transfer ownership first"). On the members page an owner sees "Remove" and "Make owner…" for every other member, never on their own row; on an archived project they stay visible but disabled, with the reason and a link to unarchive (the server refuses both while archived); a member sees the list only. Controls come only from a project answer the SERVER gave in this session (`fresh`), never from a saved copy or a role remembered earlier; offline, or while the page shows a saved copy, none is enabled.
- **Operations** (`projectMemberOps.ts`; canonical copy of every answer `halotasks-server/tests/contracts/projectMembership.json`, read by the server tests that drive the real app and by `projectMembership.contract.test.ts`, which also proves the production constants equal the file). The only believed success is 204 with no body. Exact refusals (raised before anything is written, so each proves nothing changed): 403 FORBIDDEN, 409 PROJECT_ARCHIVED, 404 "Member not found", 409 OWNER_CANNOT_LEAVE / CANNOT_REMOVE_SELF / ALREADY_OWNER, 503 TRANSACTIONS_UNAVAILABLE, and the four transfer validation messages. The exact "Project not found" is `gone`. Anything else (a network failure, 5xx, 429, an off-contract 404, a 200 with a body) is unresolved and settled by a re-read.
- **Re-reads are evidence only as the WHOLE pinned response** (`projectEvidence.ts`, `projectService.getAnswer` / `membersAnswer`, bound to the session that wrote): status 200, body exactly `{project}` or `{members}`, exact keys (project nine, member rows four), this id, a believable role, and for the member list the caller's own row present. Anything else throws and the write stays unresolved. Leave: "Project not found" means out (done or removed), a valid view as a member means not applied (leaving again is harmless, so a retry is offered). Remove: the target absent from a valid list means done, present means not applied (a repeat is harmless, retry offered). Transfer: only "target is the owner AND the caller is a member" proves it; anything else stays unresolved (a lost request may still land and a repeat is a 403 that proves nothing): never "not applied", never a retry, Check again only.
- **After a transfer** (a 204 or a proving re-read) the caller's owner state is dropped at once: `useProjectRead.invalidate()` sets `fresh` to null in the same commit and reads again, so no owner control is rendered again, not for one frame, until a newer answer confirms the role; the saved detail and list entry say `member` and the saved member list is removed (`demoteSavedProject`, account-checked, one transaction). After leave (204, "Project not found", or a re-read that says so) this account's saved copies, including the saved list entry, are removed and the person goes back to the project list.
- **Deliberate steps.** Remove and Leave ask first, inline, naming the person or project; Transfer states the consequence ("You will become a member, and only <name> can give ownership back") and needs the project's name typed (surrounding spaces ignored, otherwise exact); Cancel has the focus, Escape closes. One request at a time per page; a confirmation belongs to its project.
- **Not in this patch:** invitations (Patch C, documented in the next section); project tasks and later milestones; polling (other members' views update on their next read).
- Tests: `projectMembership.contract.test.ts`, `MemberAdmin.test.tsx` (who is offered what, every refusal, every unresolved path including malformed and extra-key re-reads, the transfer owner-state drop, leave cleanup, account switches, offline), `useProjectRead.invalidate.test.tsx` (frame probe), additions to `projectCache.test.ts`, the write-service source guard in `ProjectSettings.test.tsx`, and the server contract blocks in `projectInvitations.routes.test.ts` and `projects.flag.test.ts`.

## Invitations, Client (Team/Projects P4c, Patch C)

Client only (plus test-only server contract tests); no server behaviour, endpoint, authorization or schema change. Builds on Patch A's `useProjectWrite` and Patch B's evidence rules.

- **Who is offered what.** On the members page, a fresh OWNER of an active project sees an "Invitations" section: an address field, the pending list (each row: address, sent date, expiry or an "Expired" label, Resend, Revoke). A member sees nothing of it and the list is never asked for. On an archived project the section is shown disabled with the reason and a link to unarchive, and the list is NOT fetched (the server refuses it with 409 while archived). Offline, or while the page shows a saved copy, nothing is enabled. After an ownership transfer the section is gone until a fresh read says owner. A section and the members actions take turns: one write at a time per page.
- **No saved copy of the addresses.** `useInvitations` is a read with no cache key: the pending list lives in hook state tagged with the session generation AND the project id (a session or project change shows nothing of the old list, not for one frame; a late answer is ignored), and the section is re-created for another project or session. The addresses never reach IndexedDB, localStorage, sessionStorage, a log or a URL (the send carries the address in the body only). Source guards and a storage-contents test enforce it.
- **Operations** (`projectInvitationOps.ts`; canonical copy of every answer `halotasks-server/tests/contracts/projectInvitations.json`, read by the server tests that drive the real app and by `projectInvitations.contract.test.ts`, which also proves the production constants equal the file). Send and resend are the same request (`POST /invitations {email}`; the client sends the trimmed address and shows the server's own validation message). The only believed success of a send is 201 with exactly `{invitation, delivery}` for the address asked for; of a revoke, 204 with no body. Exact refusals (raised before anything is written): 403, 409 PROJECT_ARCHIVED, 409 INVITE_LIMIT_REACHED, 503 INVITATIONS_UNAVAILABLE (the form is replaced by "Inviting isn't set up on this server"), 503 TRANSACTIONS_UNAVAILABLE, the limiter's own 429 (exact body only; any other 429 is unknown), the four validation messages, and for revoke 404 "Invitation not found" and 409 INVITATION_ALREADY_ACCEPTED. The exact "Project not found" is `gone`.
- **A send is never repeated by the client.** Each send rotates the link (the old one dies), mails and spends rate budget, so it is not idempotent. An unresolved send is settled by a session-bound re-read of the pending list, judged on the whole response (200, exactly `{invitations}`, every row exactly the seven keys and `pending`, no id or address twice). The op remembers what the list showed for the address AT THE CLICK (`id`, `sentAt`, or nothing); afterwards a pending row for the normalized address (trimmed, lower case) that is new, or has another id or another `sentAt`, is EVIDENCE the request was made. It is evidence, not proof (another tab of the same owner could have sent it), and it says so ("It looks like the invitation ... was made ... we can't say whether the e-mail was delivered"). The same row, no row, or a re-read that cannot run or is not the pinned list proves nothing: the write stays unresolved with Check again only (no retry, no "Send again" offered from that state).
- **Revoke** is idempotent (the server repeats it harmlessly). Unresolved: the id absent from a valid list means "no longer pending" (revoked, or accepted meanwhile; the list cannot say which, so the page never says "revoked" for it); present means not applied and another try is offered; an invalid or failed re-read is unresolved. "Already accepted" re-reads the list and the members.
- **Resend** asks first, inline: "Send the invitation to <address> again? The previous link will stop working." Cancel has the focus, Escape closes. An expired row is shown as such and can be resent or revoked.
- **Delivery lines** (`sent`, `unknown`, `failed`) come only from the answer to the send, are session-only, and are never inferred after a reload or after a re-read.
- **Server limits the UI lives with:** `Retry-After` is not readable by a browser (no wait time is shown); about two resends per address per hour (the first send counts); the limiter runs before validation, so a 400 or 503 also spends budget; no remaining budget is shown; inviting is neutral (never "already a member"); expiry is the server's `expired` flag, never the client clock.
- **Not in this patch:** project tasks and later milestones; polling (other owners' views update on their next read); changing the server's CORS, limiter or answers.
- Tests: `projectInvitations.contract.test.ts`, `projectInvitationOps.test.ts` (the click-time baseline and the revoke re-read), `Invitations.test.tsx` (who sees it, every read outcome, every refusal and unresolved path, resend and revoke, one write at a time, the transfer, account and project switches, the stored-contents and source guards), additions to `MemberAdmin.test.tsx` and the write-service guards in `ProjectSettings.test.tsx`, and the server contract blocks in `projectInvitations.routes.test.ts` and `projects.flag.test.ts`.

## Project Tasks, Server (Team/Projects P5a)

Server only, behind `PROJECTS_ENABLED` like every project route (the router is loaded lazily, so with the flag off the `ProjectTask` model is never registered). No personal file changed (D2): `Task.model`, `taskMutations`, `taskSync`, `taskCompletion`, `treeAward`, `completionRecords`, `taskConflict`, `taskValidators` and `mutationFingerprint` are byte-identical. No client, activity or notification code (P5c-P5e, P6, P8). Assignments are added in P5b (section below).

**Data.** `ProjectTask` is its own collection (D1) and has no `userId`, so no personal `{ userId }` query can match a project task. Fields: `projectId` (immutable), `title`, `description`, `priority`, `tags`, `dueDate`, `dueTime`, `status` (`open`/`closed`), `closedAt`/`closedBy`, soft delete `deletedAt`/`deletedBy` (D12: nothing is ever removed), `createdBy` (immutable), `createMutationId`/`createFp` (create idempotency), `appliedMutations` (never returned), `rev` (never returned). No subtasks, start time, estimate or reminder (Q2). Indexes: `(projectId, status, deletedAt, createdAt)` for lists, unique partial `(projectId, createdBy, createMutationId)`, `(projectId, rev)`.

**Routes** (all under `/api/projects/:projectId`, all start with the membership check; non-members, removed members and malformed ids get the same 404 as everywhere else; an archived project is 409 `PROJECT_ARCHIVED` for writes):

| Route | Action | Notes |
|---|---|---|
| `GET /tasks?status=open\|closed\|deleted&known=&page=&limit=` | `project.read` | open: one list (not paged), newest first, with `version`; closed/deleted: paged (`parsePagination`); deleted is Owner only (403) |
| `POST /tasks` | `task.create` | `{mutationId, title, description?, priority?, tags?, dueDate?, dueTime?}`; 201, replay 200 |
| `GET /tasks/:taskId` | `project.read` | a deleted task is 404 except for an Owner |
| `PATCH /tasks/:taskId` | `task.update` | `{mutationId, base?, <fields>}`, at least one field; closed tasks stay editable |
| `POST /tasks/:taskId/close`, `/reopen` | `task.close` | `{mutationId}`; compare-and-set on `status`; already in the wanted state = 200, no field changes, the no-op is recorded |
| `POST /tasks/:taskId/delete` | `task.delete` | `{mutationId}`; soft; any member |
| `POST /tasks/:taskId/restore` | `task.delete` + Owner rule (C1a) | `{mutationId}`; 403 for a member; a task that is not deleted = 200 no-op, recorded |

Every body is strict (an unknown key is a 400 naming the allowed keys). The canonical contract is `halotasks-server/tests/contracts/projectTasks.json`, produced by the real app in `tests/projectTasks.routes.test.ts`; the P5c client will replay it.

**Per-task rules** (`utils/projectTaskRules.ts`, pure, on top of `can()`): edit and delete, any member; close/reopen, the creator, a current assignee, an Owner, or any member while nobody is assigned (the assignees are the ones in the task's `assignees`, P5b); restore and seeing deleted tasks, Owner only.

**Idempotency (Q4).** `mutationId` (8-64 of `A-Za-z0-9_-`) is required on create and on every task write. A create is deduplicated by the unique partial index; the same id with the same payload answers 200 with the same task, with a different payload 409 `MUTATION_ID_REUSED`. Every other write pushes `{id, fp, by}` onto `appliedMutations` (window 50) in the SAME single-document write as the change, and a task that already holds THIS member's marker for the id matches nothing (markers are scoped to (id, member): another member's identical id is an independent mutation), so a replay writes nothing and answers 200 with the current task. A successful no-op (close of a closed task, reopen of an open one, restore of a task that is not deleted, including one produced by a concurrent request) is recorded in the same way (marker and `rev`, no business field), so its id stays a replay after the state changes again. A retry of an applied delete answers with the deleted task; any other request for a deleted task is "Task not found".

**Conflicts (#62, Q5).** An edit that carries `base` is judged by the personal `evaluateBase`, unchanged, over the six shared fields; the write filter pins the observed values, a pinned value that changed is re-judged (at most 4 times, then 503 `TASK_BUSY`), and a conflict (409 `TASK_FIELD_CONFLICT`) writes nothing and leaves no marker. Close/reopen is a compare-and-set on `status`; `status` is not added to the personal `CHECKED_FIELDS`.

**Version token (R2).** `version` is `2.<membershipRevision>.<taskCount>.<taskRevSum>.<assignmentCount>.<assignmentRevSum>` (P5b; P5a's was `1.<m>.<count>.<revSum>`): integers only, never a timestamp. Every committed change to a task increments its `rev` in the same write (the write module adds the `$inc` itself), documents are never removed, so two different committed states never share a token with any interleaving and any number of servers. The token is computed BEFORE the open list is read and that pre-read value is returned (a write in between costs one harmless extra refetch). `?known=<version>` answers `{unchanged: true, version}`. The client only compares it for equality. Cost: one `(projectId, rev)`-covered aggregate per collection per poll, linear in the project's task count including closed and deleted ones; not measured, and closed tasks are not capped.

**One write module (Q13).** Only `services/projectTaskWrites.ts` creates or updates a `ProjectTask` or (P5b) a `TaskAssignment` (a structure test enforces it, and the model refuses every other write path), so P6 adds the activity append in one place. No activity or outbox code exists yet.

**Limits.** At most 500 open tasks per project (checked at create, reopen and restore; an abuse bound that concurrent requests can overshoot), 120 task writes per minute per user (after the permission check), the marker window of 50.

**Known limits.** A task write can land one request after an archive or a member removal (Q9: no transaction on task writes; membership and project status are read per request). The unique index, the conditional writes and the concurrency claims are covered by `tests/projectTasks.realmongo.test.ts` (real MongoDB, CI); the in-memory doubles in the default suite cannot prove them.

## Project Task Assignments, Server (Team/Projects P5b)

Server only, behind `PROJECTS_ENABLED`, on top of P5a. No personal file changed (D2), no client, activity or notification code (P5c-P5e, P6, P8).

**Data.** `TaskAssignment` is its own collection: `projectId` and `taskId` (denormalized so a later My Work query needs no join; immutable), `userId` (the ASSIGNEE; immutable), `status` (`todo`/`doing`/`done`), `doneAt`, `removedAt` (soft unassign, D12), `assignedBy`, `rev` (never returned). Unique `(taskId, userId)`; indexes `(projectId, taskId, removedAt)` and `(projectId, rev)`. An assignment write touches ONLY its own row, never the task document (C2), so it never takes part in a task's conflict check and does not change the task's `rev` or `updatedAt`.

**Routes** (under `/api/projects/:projectId/tasks/:taskId/assignees/:userId`; the assignee is in the URL, bodies are strict, no mutation id because these are target-state operations):

| Route | Action | Notes |
|---|---|---|
| `PUT` | `task.assign` | "this user is assigned": adds the assignee, or revives a removed row as `todo`; no body |
| `DELETE` | `task.assign` | "this user is not assigned": soft (`removedAt`); not assigned already or never = 200, nothing written; no body |
| `PATCH` `{status}` | `assignment.update-own` + rule | `todo`/`doing`/`done`; the assignee for their own row, or an Owner for any row |

Every answer is `200 {task}` with the task and its assignees as they are after the request, including a request that was already true (then nothing is written and `rev` does not move). The task in the answer is read AFTER the write (never the document read before it), so a task edited or closed by another request in between is returned as it is now; a task deleted in between answers 404 `Task not found`, the assignment change itself staying as written (the Q9 window). Errors: the target of `PUT` must be an ACTIVE member (400 `ASSIGNEE_NOT_A_MEMBER`, also for a malformed id); at most 20 assignees are active (409 `ASSIGNEE_LIMIT_REACHED`, counted over currently active members' rows, so a removed member's leftover row does not block); a deleted, unknown or other-project task is 404 `Task not found`; `DELETE` naming a malformed user id, or `PATCH` (by an Owner, or by a Member naming themselves) on someone who is not assigned, no longer a member, or a malformed id, is 404 `Assignee not found`; a member changing another member's status is 403, answered before anything is read. Precedence for PATCH: authority first, from role and the URL's user id alone, so a Member naming anyone but themselves (a malformed id or someone not assigned included) gets 403 and an Owner reaches the target and gets 404 `Assignee not found`; the same status again, also when an identical request wins the race, writes nothing (the write requires the stored status to differ). A closed task keeps its assignments and their status can still change (D5.3).

**Read time (D5.5).** Every task view carries `assignees`: rows that are not removed AND whose user is an ACTIVE member now, oldest first (`{userId, status, doneAt, assignedBy}`). Nothing is written when a member leaves or is removed; they simply disappear from every task, and reappear with their old row if they rejoin. A list reads the assignees of the whole page with one assignment query and one member query.

**Close/reopen** now use the assignees (D5.2): the creator, an assignee, an Owner, or any member while nobody is assigned (an assignee who left does not count).

**Version token.** Assignments are in the token (five integers, prefix `2`), computed before the list is read; a membership change moves it through `Project.membershipRevision`, which is what makes a leaving assignee visible to a polling client. A structure test checks that every `ProjectMember` write runs in the transaction that holds the project lock.

**No transaction (Q9).** An assignment write can land one request after a task is deleted or a member is removed; the read-time exclusion is the authority. The 20-assignee bound can be overshot by concurrent requests (abuse bound). The unique index, conditional writes (revive, unassign, status) and the concurrent token property are covered by `tests/projectTasks.realmongo.test.ts` (real MongoDB, CI); the in-memory doubles cannot prove them. The canonical contract (`tests/contracts/projectTasks.json`) now includes the assignment routes, shapes and errors.

### Project task due times

A project task's `dueDate` is a calendar day: requests accept only a real `YYYY-MM-DD` (a timestamp or an impossible date is a 400; `base` may also echo the canonical instant the server returned), and it is stored and returned as the `00:00:00.000Z` instant of that day. The personal parser is not used for it and is unchanged and its `dueTime` is a wall-clock `HH:mm` that belongs to no time zone. The server stores and returns exactly what it validated and never converts either; a test reads the same task under several `TZ` values and asserts identical output. Members in different zones therefore see the same clock string, and a deadline "17:30" is a different real moment for each member's zone: a team spanning zones has to agree what zone it means (for example by writing it in the title or description). Clients must show a project task's due time as entered and must never build an instant from its date and time. No reminder or notification uses it (D9). P7 (My Work) will read it in the viewer's zone with the personal rules (D8.3); that decision must repeat this limitation, not hide it. A project time zone field, `startTime` and reminders are out of scope.

## Project Tasks, Client Read Side (Team/Projects P5c)

Client only; no server change. Read only: nothing in this patch writes a project task (creating, editing, closing, assigning are P5d/P5e).

- **Route and page**: `/projects/:projectId/tasks` (`ProjectTasksPage`), linked from the project page ("Tasks · Members"). Open / Closed switch. Names come from the members list; a user who is not in it is shown as "Former member"; while the members list is unknown only a count ("2 assigned") is shown, never a guessed name.
- **Open list**: `useProjectTasks` wraps `useProjectRead` (server first, saved copy only when the server cannot answer, exact-404 handling unchanged). Saved under ONE key, `project:<userId>:<projectId>:tasks` (`projectKeys.tasks`), as `{tasks, version}`. `removeProjectCopies`, `removeAllProjectCopiesFor`, sign-out and a replaced session remove it (tests fail without the `removeProjectCopies` extension). The closed list is never saved.
- **Poll (Q11)**: every 45 s while the page is visible, online and showing a SERVER answer (not a saved copy), one request at a time; `GET ...?status=open&known=<version>` answers `{unchanged:true, version}` or the whole list. The version is opaque: compared for equality only, never parsed. A failed or unbelievable poll changes nothing on screen; a poll that proves "Project not found" or "projects are off" restarts the full read, which does the removing. Becoming visible polls at once.
- **Closed list (Q10)**: read on request, online only, paged (`page`, `limit` 200, "Show more"), held in memory, dropped with the session. Its state is tagged with the session, the project and the open view, and hidden in render (before any effect) unless the tag is current; a page request, success or failure, changes nothing once the session, project or view is no longer the one that asked.
- **Parsers** (`projectTaskReads.ts`): only the exact pinned shapes are believed (17 task keys, 4 assignee keys, day `YYYY-MM-DDT00:00:00.000Z` that exists on the calendar, time `HH:mm` only with a day, no deleted task, no other project's task, no duplicate ids or assignees, at most 500 open / 20 assignees). Anything else is treated as the server not answering.
- **Due day and time (R1)**: shown as entered (`Due 2026-12-24 17:30`), never through a `Date`, never converted; the page says "Times are shown as entered. They are not converted to each member's time zone." when any task has a time.
- **Contract**: `projectTasks.contract.test.ts` replays `halotasks-server/tests/contracts/projectTasks.json` through the real `apiClient` and proves the client constants equal it.

## Project Tasks, Client Writes (Team/Projects P5d)

Client only; no server change. Create, edit, close, reopen and delete (soft) of project tasks from `/projects/:projectId/tasks`. Assignments are P5e; there is no restore UI in P5 (Q7).

- **Online only, from a fresh answer only**: controls appear only when the open list AND the project answer came from the server this session (so role and archived status are current), the project is not archived, the browser is online and no write is in flight or unresolved. A saved copy shows no controls. Nothing is queued offline and no write data is saved anywhere.
- **One write at a time**: the page uses one shared `useProjectWrite()` (single flight). `projectTaskOps.ts` holds the operations (`createOp`, `updateOp`, `statusOp`, `deleteOp`), all `idempotent: true`, sent through `projectService` and classified by `taskWriteResponses.ts`.
- **Mutation ids (Q4)**: `useIntentId` holds one id per intended change (same change → same id, any other change → a new id), released on done or any proven refusal, tied to the session. A manual retry after an unknown outcome therefore resends the SAME id; the server replays instead of applying twice. Ids come only from `newMutationId` (32 hex characters).
- **Unknown outcome**: never retried automatically. A session-bound re-read settles it: update/close/reopen read the task (matching the sent fields / wanted status), delete treats the exact 404 "Task not found" as applied, create re-reads the open list but always reports "not confirmed" (tasks carry no mutation id; the manual retry with the same id settles it). If the re-read cannot be made the controls stay closed with "Check again".
- **Unconfirmed attempt stays locked**: after a "not confirmed" result the page keeps that attempt (same payload, same mutation id) and locks every other write control and the form, because a changed payload would carry a NEW id while the first request may still land (two creates). Only "Try again" (the exact same request) or "Discard this attempt" (asks first: it may still have been saved; reads the lists again; releases the id) is offered. Tagged with project and session like the rest of the page state.
- **Edit**: the form works from a snapshot taken when "Edit" is clicked; only changed fields are sent, with `base` = the values the edit began from (clearing sends null; clearing the day also clears the time). A 409 `TASK_FIELD_CONFLICT` saves nothing, shows per field what it is now and what you wanted, and "Start again from the latest" reloads the form from the task in the 409.
- **Due day and time (R1)**: entered with `type=date` / `type=time`, sent as `YYYY-MM-DD` and `HH:mm`, never through a `Date`, never converted; the form says "Times are shown as entered. They are not converted to each member's time zone."
- **Refusals** shown as proven: 403, `PROJECT_ARCHIVED`, task not found, project not found, task limit (500 open), busy (503), rate limit (429), field conflict, and 400 with a pinned message (shown with generic text, server text is not echoed). Only exact contract-pinned shapes count; anything else is an unknown outcome.
- **Not covered by the contract file** (`projectTasks.json`), pinned from reading the server source instead: the 400 validation messages (`projectTaskValidators.ts`) and the `TASK_DUE_DATE_REMOVED` message. Suggest adding them to the contract in a later server patch.
- **Tests**: `taskDraft.test.ts`, `projectTaskOps.test.ts`, `projectTaskWrites.contract.test.ts` (replays the write contract through the real `apiClient`), `ProjectTasksPage.write.test.tsx`, `projectTaskWrites.structure.test.ts` (source guards).

## Project Tasks, Client Assignments (Team/Projects P5e)

Client only; no server change. Assign, unassign and set an assignee's own status on the open tasks of `/projects/:projectId/tasks`, and a read-time "everyone is done" hint. No restore UI (Q7).

- **Same gates as every task write (P5d)**: controls appear only when the open list AND the project answer AND the members list are fresh server answers of this session, the project is not archived, the browser is online and no write is in flight or unconfirmed. A saved copy, a cached members list or a closed task shows who is assigned but offers no control (closed tasks: assignments are read-only in the UI; the server would allow a status change on a closed task, D5.3).
- **Target-state writes, no mutation id**: `PUT|DELETE|PATCH /api/projects/:projectId/tasks/:taskId/assignees/:userId` (no body for PUT and DELETE, exactly `{status}` for PATCH). Repeating one changes nothing more, so after an unknown outcome the re-read (`GET` of the task, whole response) shows whether the person is assigned / not assigned / has that status; "not applied" offers a manual retry of the exact same request. All three operations are `idempotent: true` (`projectAssignmentOps.ts`).
- **Unconfirmed attempt stays locked** (the P5d follow-up rule applies): two different target-state writes can reorder if the first one's outcome is unknown, so while an attempt is unconfirmed every other write control is locked and only "Try again" (same request) or "Discard this attempt" is offered.
- **Who may do what (the server decides; the UI mirrors it)**: any member assigns and unassigns; only an active member can be assigned (the picker lists the fresh members list minus those already assigned); an assignee changes their own status, an Owner anyone's; a plain member sees other people's status as text.
- **Answers**: believed only as exactly `{task}` for this project, not deleted, that shows the wanted state for that person. Pinned refusals (exact bodies from the contract file): 400 `ASSIGNEE_NOT_A_MEMBER`, 409 `ASSIGNEE_LIMIT_REACHED` (20 active assignees), 404 `Assignee not found`, plus the shared task not found, busy 503, rate limit 429, 403, archived and project gone. Anything else is an unknown outcome.
- **Everyone-done hint (D5.6)**: an open task with at least one assignee, all done, shows "Everyone assigned is done." (and "You can close this task." to someone who may close it). It is computed when the task is shown, never stored or sent, and closes nothing by itself.
- **Tests**: `projectAssignments.contract.test.ts` (production constants equal the contract; the real client sends the canonical requests), `projectAssignmentOps.test.ts` (re-reads), `ProjectTasksPage.assign.test.tsx` (page flows), `projectTaskWrites.structure.test.ts` (source guards).

## Project Activity Outbox, Server (Team/Projects P6a)

Server only, behind `PROJECTS_ENABLED`; no route, no sweeper, no client change (P6b-P6e). Implements D10 = C for task and assignment changes; decisions Q1-Q14 are in `claude/audit-team-projects-p6.md` (locked 2026-12-12).
- **One event per visible change, in the same write.** `services/projectTaskWrites.ts` (still the only writer of `ProjectTask` and `TaskAssignment`) appends the event to the `outbox` of the document the write changes: task events on the task, assignment events on the assignment row (assignment writes still never touch the task, C2). A creation is part of the created document. Replays and recorded no-ops (close of a closed task, restore of a live task, an edit that changes no field, a repeated assign) write no event. A write that changes something must state its event or pass `activity: null`; leaving it out throws.
- **Event content (Q2):** type, actor, server time, ids, and small facts only: a title snapshot, the NAMES of the fields an edit changed (never values), an assignment status. Size-checked (`ACTIVITY_DATA_MAX_BYTES`, 1 KB). Types are pinned in `utils/projectActivityTypes.ts`.
- **Projection (`services/projectActivityOutbox.ts`):** `drainHost` inserts each pending event into `ProjectActivity` (unique `eventId`: a duplicate means "already projected"), with name snapshots of actor and target taken at projection, and only then removes it from the outbox. It stops at the first failure and keeps the rest. Inline, after the commit, the write module calls `drainQuietly`: it never throws and never changes the answer; a failure leaves the event for the next trigger (the next change to that document, or the sweeper in P6c).
- **Backpressure (G5):** `ACTIVITY_OUTBOX_CAPACITY` (50) is part of the write's own filter (`outbox.49` must not exist), so concurrent writers cannot overshoot. A miss on a full outbox drains once and retries; still full means nothing was written and the route answers 503 `ACTIVITY_BACKLOG` (`{ message, code }`). A change that is not an event is never refused by it.
- **Not a visible change:** the drain's removal moves neither `rev` nor `updatedAt` (`timestamps: false`, no `$inc`), so it cannot wake a poller or disturb a conflict base. `ProjectActivity` has its own model guards: create only.
- **Known limits:** nothing reads the feed yet (P6d); events whose projection failed wait for the next change to that document until P6c adds the sweeper; project, membership and invite events are P6b; `ACTIVITY_BACKLOG` is not yet pinned in the client's refusal classifier (P6e), so the P5d/P5e write flows show their generic unknown-outcome text for it. A write that misses for an ordinary reason while the outbox happens to be full is also reported as 503 (retryable, nothing written). The real-MongoDB file (`tests/projectActivity.realmongo.test.ts`) is the gate for the unique index, the room condition on a real array and concurrency; it runs in CI only.

## Project Activity Outbox, Project/Membership Events (Team/Projects P6b)

Server only, behind PROJECTS_ENABLED. The Project document is a third outbox host (`outbox`, select:false, capacity 50, partial index on `outbox.0`). Events: `project.created/updated/archived/unarchived`, `invite.sent/revoked`, `member.joined/left/removed`, `owner.transferred` (accepting an invitation is ONE `member.joined`; there is no `invite.accepted`).
- Membership and invitation events are appended INSIDE the membership transaction (`appendProjectEvent`, room filter in its own filter), so an abort takes the event back and a commit keeps it. `withProjectLock` drains inline after the commit (never throws).
- Create/update/archive use `insertProject` / `writeProjectDocument` (single-document write carrying its event). `updateProject` / `setProjectStatus` take the actor id. Idempotent no-ops (repeat archive, update with no fields, remove of an already-inactive member with nothing pending) emit nothing. Removing an already-inactive member whose re-invitation is pending revokes it and records `invite.revoked` (one per invitation actually revoked). Leaving or removing an ACTIVE member who also has a pending invitation records `member.left`/`member.removed` followed by one `invite.revoked` per invitation `endMembership` revoked.
- A full outbox drains once and retries; still full -> `ACTIVITY_BACKLOG` (503, nothing written). For membership transactions the whole transaction is re-run once after a drain.
- `invite.sent` never carries the address; `project.updated` lists field names sent, never values.
- Known limits: nothing reads the feed until P6d; sweeper is P6c; the client does not pin `ACTIVITY_BACKLOG` until P6e.

## Project Activity Sweeper and Retention (Team/Projects P6c)

Server only, behind PROJECTS_ENABLED. Nothing reads the feed yet (P6d).
- **Sweeper** (`services/projectActivitySweeper.ts`, `sweepActivity`): finds every Project, ProjectTask and TaskAssignment document that still holds outbox events (the partial `outbox.0` index, `pendingHostIds`) and drains it through the projector (`drainHost`), so an event whose projection failed is never stranded when no later change to its document comes. Each host is tried at most once per run (a host that cannot be drained is counted in `failed` and cannot stall the run); the run is bounded by a SOFT time budget (25 s, checked between operations: a database call or host drain already running is not interrupted) and 2,000 hosts per kind, trims at most 25 over-cap projects (it reads 26 to know whether more wait, and then answers `complete: false`), and reports `{hosts, drained, failed, trimmed, complete}`. A drain is idempotent (unique `eventId`), so overlapping, repeated or concurrent sweeps are harmless. It never moves `rev`, `updatedAt` or `membershipRevision`.
- **Triggers:** `POST /api/internal/activity/sweep` with `Authorization: Bearer <ACTIVITY_SWEEP_CRON_SECRET>` (an external scheduler every 5-15 minutes: the production host scales down when idle, so there is no in-process timer), and one sweep after the server starts listening (`runStartupSweep`, never throws, never blocks startup). The route exists only with `PROJECTS_ENABLED=true`; with the secret unset it answers 404; a wrong or missing credential 401 (constant-time digest compare); an overlapping call 409; a failed run 500 `{message}` with no detail. The secret is separate from `EMAIL_REMINDER_CRON_SECRET` (min 32 characters, `getActivitySweepCronSecret`; startup refuses the two secrets being equal, `assertDistinctCronSecrets`); the body and query are ignored; the answer is counts only.
- **Retention (D13):** age: a TTL index on `ProjectActivity.at` (`ACTIVITY_RETENTION_DAYS` = 180; changing it later needs `collMod` on the live collection). Count: after draining, the sweeper finds projects over `ACTIVITY_MAX_PER_PROJECT` (5,000; an index-only group) and deletes the entries beyond the newest 5,000 by the feed order `(at, eventId)`, at most 25 projects per run. The cap's `deleteMany` (`activityStore.trim`, a native collection call) is the only delete path in code; the model still refuses every Mongoose update/delete.
- **Known limits:** until a scheduler is configured only startup and later changes sweep; the TTL monitor runs about once a minute, so an entry may outlive its age briefly; a project that grows past the cap is trimmed at the next sweep, not at once.

## Project Activity Feed, Server (Team/Projects P6d)

Server only, behind PROJECTS_ENABLED. `GET /api/projects/:projectId/activity` (`services/projectActivityFeed.ts`, `utils/projectActivityFeed.ts`, contract `tests/contracts/projectActivity.json`).
- **Access:** `activity.read`: every active member and the Owner, archived projects included (D12). Non-members, former members and unknown or malformed ids get the same 404; anonymous 401.
- **Pure read:** one `ProjectActivity.find` and nothing else. It never drains an outbox, writes, or touches `updatedAt`; an entry appears once its change has been recorded (normally in the request that made the change, at worst at the next sweep, P6c), so a poll may briefly miss a change.
- **Paging:** newest first by `(at, eventId)` descending. `?limit=` 1-50 (default 30), `?before=<cursor>`: entries strictly older than the cursor, so entries recorded while a client pages never shift or repeat a page. The cursor is opaque (base64url of `<at millis>.<eventId>`) and only the exact text the server writes is accepted. The query fetches `limit + 1` rows to know whether `nextCursor` is a string or `null`. Any other query key, a bad limit or a bad cursor is 400.
- **Answer:** `{ activity: [{ id, type, at, actor:{id,name}, target?:{id,name}, taskId?, data }], nextCursor }`. Names are the snapshots taken when the entry was projected (`''` for an account that no longer existed). `data` is always an object (`{}` when none) and never holds a description, an address or a token.
- The feed index `{projectId, at:-1, eventId:-1}` serves the query in its own order.
- Known limits: no filtering by type, task or person (the client reads it since P6e).

## Project Activity, Client (Team/Projects P6e)

Client behind the projects flag, plus a test-only server addition (the 503 body in the contract file). Nothing new is written by the client.
- **Activity tab** (`/projects/:projectId/activity`, `ProjectActivityPage` -> `ActivityFeed`) and the Overview's **Recent activity** (newest 5, only while the project answer is fresh from the server, link to the tab). Archived projects show activity too.
- **Reader** (`projectActivityReads.ts`): believes a page only in its exact pinned shape (exact page/entry/person/data keys per type, ISO instants, 24-hex ids, at most `limit` entries, newest first by `(at, id)`, no repeats, a cursor only after a non-empty page, `taskId` exactly on task/assignment entries). Anything else is "the server did not answer"; nothing of it is shown. Constants are proven equal to `halotasks-server/tests/contracts/projectActivity.json` (`projectActivity.contract.test.ts`), the 503 body and kinds also against the server source (`projectActivity.drift.test.ts`).
- **Hook** (`useProjectActivity`): never saved, online only (offline shows "needs a connection"); state tagged by session generation, project and run, hidden in render unless current; keyset paging with the opaque cursor (never parsed or built); one older-page request at a time; a 45 s poll while the page is visible asks for the newest page again and merges it on top (`mergeNewer`; a gap of more than a page starts again from the new first page); a failed or unbelieved poll changes nothing.
- **Text** (`activityText.ts`): one sentence per kind from the entry only (no e-mail, no values); `''` name is "A former member".
- **ACTIVITY_BACKLOG:** exactly `503 {code:'ACTIVITY_BACKLOG', message:...}` is the refusal `activity-backlog` on every write route (universal in `classifyWriteError`, `createProjectOutcome`, the invitation-accept page): proves nothing changed, "Try again in a moment". Any other 503 stays an unknown outcome. The server route tests now assert the real app produces exactly the contract body.
- Known limits: the feed is eventually consistent (your own change may show a moment late); no filtering by type/task/person; the poll refreshes only the top page.

## My Work, Server (Team/Projects P7a)

Server only, behind `PROJECTS_ENABLED` (D17). `GET /api/me/work` is the viewer's open assignments across their projects: a projection computed at read time (D8), never stored and never copied into the personal task list, the `tasks` cache key or any reminder path (D2). A pure read: no write, no outbox, no activity entry.
- **Mounting:** `routes/me.routes.ts` (`/api/me`), lazy-loaded inside the same flag block as `/api/projects`. Flag off: the standard route-missing 404 and no project model is loaded (`projects.flag.test.ts`). `requireAuth`; the viewer is the token user and nothing in the request names anyone. Any query parameter is 400 `{ message: 'This route takes no query parameters' }`.
- **Response** (`tests/contracts/meWork.json`): `{ work: [{ taskId, projectId, projectName, title, priority, dueDate, dueTime, myStatus }], truncated }`. `dueDate` is the task's stored calendar day (`YYYY-MM-DDT00:00:00.000Z`) or null, `dueTime` the floating `HH:mm` or null, both exactly as stored and never converted (R1); `myStatus` is `todo` or `doing`. No description, tags, other assignees, other people's names or versions.
- **Inclusion (D8.2):** the viewer's assignment not removed and not `done`; the viewer an ACTIVE member now (`listProjects(userId, false)` also excludes archived projects); the task `open` and not deleted. Each read is point-in-time.
- **Order (locked):** dated before undated; the due day ascending; on one day timed tasks (by the `dueTime` text) before date-only; then `createdAt`, then task id. No instant is built from a day and a time (R1): a structure test bans `Date`/zone code in the My Work files. Buckets (Today/Overdue/Upcoming/No date) are the client's job (P7b), by day only.
- **Bounds:** at most 1,000 assignment rows are read, in `(projectId, _id)` order (one extra row is asked for, so `truncated` is exact), and at most 200 items returned. `truncated: true` means a bound dropped something and the list is a subset (the first assignments by project and id, not the most urgent overall); no total is ever given.
- **Index:** `TaskAssignment { userId, status, removedAt, projectId, _id }` (`userWork`, additive; built by Mongoose with the model). The read is ONE query per open status (`todo`, `doing`), each an equality on `userId`, `status` and `removedAt` and an `$in` on `projectId`, sorted and limited, merged and cut at the limit in memory. Every field ahead of the sort key is an equality, so a scan walks only open rows in order and stops at the limit: a user with thousands of `done` rows costs nothing extra. (A `status: { $in }` filter, or `status` after `_id` in the key, would make the scan examine rows it then rejects, so the cap would bound returned rows but not examined ones.) `tests/myWork.realmongo.test.ts` (CI gate) asserts the winning plan of each query is an IXSCAN of it with no SORT and no COLLSCAN, and, from `executionStats`, that keys examined stay within the limit plus one seek per project and documents examined equal those returned, with 3,000 done rows and 4,000 other users' rows present.
- **Readers:** `loadMyOpenAssignments` (projectAssignmentReads) and `loadOpenTasksByIds` (projectTasks) are the only new model reads; the structure tests still allow only those modules to import the two models.
- Known limits: no filtering; no inline writes (P7b links to the project's task page); the plan and scan assertions could not be run in the sandbox. The endpoint is bounded in assignment rows read, not in everything it does: `listProjects` first reads ALL the viewer's active memberships and their projects, and the number of projects a user may belong to has no cap, so that read grows with membership. The `projectId $in` list grows with it. Rows whose task is closed or deleted still count against the 1,000 cap.

### My Work, Client (Team/Projects P7b)

Client only; the server is P7a (above). `/projects/work` (`MyWorkPage`, a child of the protected `/projects` frame) and a "My Work" link in the projects navigation. The personal dashboard and its task list are unchanged, and nothing outside `src/projects` and the router reaches My Work (structure test).
- **Read:** `projectService.myWork()` → `GET /api/me/work` (no query, no body). `myWorkReads.asMyWork` believes only the pinned shape (`tests/contracts/meWork.json` is the canonical copy; `myWork.contract.test.ts` proves the constants equal it, `myWork.drift.test.ts` reads the server source): a 200 with exactly `{ work, truncated }`, at most 200 items, every item exactly the eight keys with `myStatus` `todo`/`doing`, a known priority, a `dueDate` that is null or exactly `YYYY-MM-DDT00:00:00.000Z` of a real day, a `dueTime` that is null or `HH:mm` and never without a day, no task twice, and the promised order (dated before undated, the day, timed before date-only, the time text). Anything else is "the server did not answer": an error, nothing shown. The exact route-missing 404 (`Route /api/me/work not found`) is "projects are off here"; every other failure is an error with a retry.
- **Buckets (locked Q1):** by day only. `dueDayKey(dueDate)` against `dateKeyInZone(now, viewerZone)`: before today Overdue, the same day Today, later Upcoming, none No date; the server's order is kept inside each bucket. No instant is ever built from a day and a time (R1): a task due today whose time has passed stays in Today until the day ends, and a time is shown as entered (`Dec 24, 17:30`, never converted, never AM/PM). The page re-checks the day every 30 s and when it becomes visible, so a task moves to Overdue when the viewer's day turns, not before. The page says: "Times are shown as entered, not converted. A task due today stays in Today until the day ends."
- **Online only, never saved:** My Work is a projection; an offline copy would show work as if it were current. Offline the page says "My Work needs a connection. It isn't saved on this device." State is tagged by session and view and hidden in render unless current; a late answer after a session change changes nothing. A 45 s poll (visible page, online, an answer on screen, never two at once) replaces the list; a failed or unbelieved poll changes nothing; a poll that finds projects off restarts the read, which says so. No `known` token: every read is the whole answer.
- **Truncation:** the "only part of your work" notice shows only when the server says `truncated: true`, and no total is ever shown. When it is true the list is the first assignments by project and id, not the most urgent overall.
- **Read-only (Q8):** each task links to its project's tasks page; there is nothing to change here.
- Known limits: no filtering or search; the list is point-in-time (the poll is 45 s); a task assigned in a project the viewer has just left disappears on the next read; times shown "as entered" are the project's floating times, which are not tied to any zone, so "overdue by time" is deliberately not computed.

## Documentation System

The main documentation index is:
- `docs/HaloTaskPro-Documentation-Index.md`

Important docs:
- `docs/logs.md` - human-readable changelog
- `.logs` - machine-readable changelog
- `docs/HalotaskPro-Client-UpgradePlan.md` - live client-side upgrade backlog
- `docs/server_upgrade_plan.md` - server-side upgrade notes
- `docs/ops/` and `docs/product/` - retained reference content and planning docs

The changelog workflow is:
- update `.logs`
- sync the same event into `docs/logs.md`

## Recent Completed Work

Recent feature and fix work that is already committed:
- Added protected dashboard subpages for insights, reminders, and settings
- Replaced the settings stub with a full adaptive theme settings page
- Added the Growth Tree orb/sheet behavior
- Added mobile task create sheet behavior
- Fixed offline deletion sequencing so queue writes happen before UI mutation
- Hardened auth token handling and request behavior
- Improved accessibility across several components
- Updated dashboard layout and desktop nav spacing
- Fixed dashboard grid structure and responsive spacing
- Added or expanded logging for completed work batches

## Known Working Constraints

Important practical constraints:
- Run npm commands from `d:\Desktop\College\PROJECT\HaloTaskPro\halotasks-client`
- Running npm from the workspace root fails because there is no package.json there
- Vite dev server can shift ports if the default is busy
- Build validation has been successful after the recent UI updates

## Verified Commands

Successful validation has included:
- `npm run build` in `halotasks-client`

`npm run verify` (repo root, `package.json`) runs `halotasks-client`'s `verify` (`test` then `build`) and then
`halotasks-server`'s `verify` (`test`, `typecheck`, `typecheck:tests`, `build`), stopping at the first failing
step with a non-zero exit. Each package owns its own `verify`; nothing about the underlying scripts changed
(`halotasks-server`'s `typecheck` is new: `tsc -p tsconfig.json --noEmit`). The server `test` script is still
plain `vitest run`, so it includes `tests/api.routes.test.ts`, which needs `mongodb-memory-server` to download a
MongoDB binary; in environments where that download is blocked (e.g. the sandbox used for development) `verify`
correctly fails at that suite. Nothing was excluded or skipped to hide it.

## Current Implementation Notes

If future work touches these areas, keep the current behavior in mind:
- Settings page should remain thin and use the shared theme/auth stores
- Route additions should preserve the `ProtectedRoute -> AppLayout` pattern
- Offline mutations should not remove UI state before queue writes succeed; since Issue #57 every dashboard mutation is committed (list + queue, one transaction) BEFORE it is rendered, online or not
- Growth orb behavior should preserve desktop tooltip fallback
- Changelog updates should be written in both `.logs` and `docs/logs.md`

## Repository Memory Notes

A compact repository memory note has been saved for future assistance with:
- project location
- client structure
- route layout
- theme system
- offline architecture
- logging convention
- recent validation state

## Suggested Maintenance Rules

When adding new features:
- Prefer the existing store/hook architecture
- Keep UI changes aligned with the current theme tokens and global CSS conventions
- Add routes through the shared app shell and protection pattern
- Update logs after meaningful feature or bugfix batches
- Validate with a build after significant frontend changes

## High-Level Purpose

HaloTaskPro is not just a task list. It is designed around:
- fast task capture
- reliable offline operation
- visible progression through the Growth Tree
- responsive dashboard UX
- practical reminder support
- secure authentication and recovery

The project should continue to optimize for execution, not just task storage.

## Project Notifications, P8b (server slice)

Assignment push notifications for Team/Projects. Server only; the client settings screen and the service-worker click-through are P8c. Email is NOT built (P8d: no verified email ownership).

Flow:
- Source of truth is the durable `task.assigned` `ProjectActivity` row (written with the assignment, carries `eventId`). The assignment row stores `assignedEventId`; a later reassignment changes it, which cancels older pending notifications.
- `materialize` pages `task.assigned` rows from the last 6 h (newest first, 200/page, 2000/run, deadline) and upserts one `ProjectNotification` per (recipient, eventId, channel `push`). Unique index; duplicate-key is tolerated. Self-assignment produces no row.
- `deliver` claims a pending row (conditional `pending -> claimed`, 2 min lease), rechecks, reserves from the hourly counter, sends, settles only while still `claimed`.
- Recheck: assignment active and not done with matching `assignedEventId`; task open; project active; recipient a current member and not the actor; `User.projectNotifications.push === true` (absent = off). Subscriptions come from P8a ownership (`ownedSubscriptions`); none means `skipped/no_endpoint`.
- Cap: 30 pushes per user per fixed hourly bucket (`NotificationCounter`, conditional `$inc`, no upsert race).
- Triggers: detached call after the assignment insert/revive (setImmediate, never awaited, errors swallowed), the activity sweep (`runNotificationPass` after `sweepActivity`; response body unchanged), and startup. The pass is a no-op without VAPID keys.
- Preference: `GET/PUT /api/me/notifications` `{push:boolean}`, default off, `no-store`.

States: pending, claimed, sent, failed, unknown, skipped. All settled states are terminal. The one retry: a failure BEFORE anything could be sent (a recheck, ownership or cap lookup threw) releases the claim back to `pending` with `attempts` counted, at most 3 attempts in total (then `skipped/lookup_failed`), because nothing was attempted and a retry cannot duplicate a message; a row is tried once per pass, so the retry comes with the next trigger, and the 6 h window bounds it. The hourly counter may be incremented before such a failure, so a retry can count a slot twice (errs towards sending less). Once the send may have started nothing is retried. Expired lease -> `unknown/lease_expired`; pending older than 6 h -> `skipped/expired`; send machinery throw -> `unknown/send_error`. Push outcomes: 201/202 accepted; 404/410 gone (subscription pruned, `failed/all_gone`); 401/403 `failed/rejected`; everything else ambiguous -> `unknown`. Any accepted endpoint makes the row `sent`.

Guarantee: a notification may be lost (crash after claim, ambiguous response, three failed lookups) but is never delivered twice to the same user for the same event.

Limits: 6 h window; fixed (not sliding) hourly bucket; endpoints registered before P8a must re-subscribe; the detached trigger is not durable (the sweep covers it); the `typeAt` index is `(type, at, _id)` so page boundaries are exact; payload sets `renotify:true` for P8c's service worker.

## Project Notifications, P8c (client)

The settings switch and the service-worker click-through for the P8b server slice. No server behaviour changed; the only server file touched is a test-only contract, `halotasks-server/tests/contracts/notificationPrefs.json`, read by `tests/projectNotificationPrefs.routes.test.ts` (the real app must produce exactly it) and by `halotasks-client/src/projects/notificationPrefs.contract.test.ts` (the real client must send and read exactly it). Email is still not built (P8d).

- **Settings section "Project notifications"** (`components/settings/ProjectNotificationSettings.tsx`, mounted by `SettingsPage` between Time zone and Account). Shown only when `PROJECTS_ENABLED` is on for the session: the page READS the feature store passively (`featureStatusFor`) and never starts the projects check itself (AppLayout does that once per session), so with projects unknown or off nothing is requested. One switch, "Notify me when I am assigned a task", default OFF, backed by `GET/PUT /api/me/notifications` (`projects/notificationPrefs.ts`). Online only, never cached, never queued.
- **What it shows is what the server last confirmed.** The body is exactly `{ push: boolean }` in both directions; an answer of any other shape is not believed (load: no switch and an alert; save: an error and the switch unchanged). Every request is bound to the session that asked: nothing is sent if the account changed first, and a late answer for an older session changes nothing.
- **It never prompts and never subscribes.** Turning ON needs a browser with push support and notification permission already `granted` (read at render time); otherwise the switch is disabled with a note that browser reminders must be enabled first. Turning OFF is always possible (online), so a setting that is on keeps working to switch off after permission was withdrawn. Offline, the switch is disabled with a note. There is no email control.
- **Click-through** (`public/sw.js`, `safeTarget`). The push payload's optional `url` is accepted only if `new URL(candidate, self.location.origin)` parses and its origin is the app's own; the worker then uses the path, query and fragment of the PARSED address, never the candidate text. Anything else becomes `/`: other origins, `//host`, `/\host`, `javascript:` and `data:`, malformed or empty values, non-strings, and any result that still starts with two slashes (`/.//evil.example` resolves to the path `//evil.example`, which `openWindow` would read as another host). A payload with no `url` (every personal reminder) shows and opens exactly as before. On click, an open window counts as showing the destination only by PARSED comparison (`showsDestination`): this app's origin, the same route (one trailing slash ignored), and a query or fragment only when the destination has one; a substring of the address never counts (`/dashboard?next=/projects/abc/tasks` and `/projects/abc/tasks-archive` are other pages), so the worker opens the destination instead. The root destination is shown by any window of the app, as before. The server sends `/projects/<projectId>/tasks` with a per-task `tag` and `renotify: true` (a tag is required for `renotify`).
- **Tests.** The worker script is run in a fake worker scope (`src/serviceWorker.click.test.ts`: every URL case, the unchanged personal payload, focus-or-open on click); the component runs against the real API client with a fake server; a drift test reads the server source for the route, the body validator and the push payload; source guards pin who may reach the endpoint (the projects folder and this one component) and that the component never asks for permission, subscribes or mentions email.
- **Not proven here:** a real browser service worker, a real push service, a real notification click, real-device behaviour, and a round trip against a real server and MongoDB (CI).
- **Limits:** the switch reads the permission when it renders (a permission change made while the page is open shows after the next render); a click opens a new window when none shows the destination (it does not navigate an existing window); old payloads and legacy endpoints behave as P8a/P8b describe.
