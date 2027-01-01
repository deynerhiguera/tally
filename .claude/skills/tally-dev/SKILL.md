---
name: tally-dev
description: How to work on Tally, the macOS habit and challenge tracker (Electron + electron-vite + React + TypeScript). Use whenever you start or continue work in this repo, add or change a habit type, touch streaks/limits/scoring, add a screen, change storage or the preload API, run tests or typecheck, build or install the Mac app (npm run install:mac), or create an issue, branch, commit or PR for Tally.
---

# Working on Tally

Read `CLAUDE.md` first: its authorship and Git rules are mandatory (sole author Deyner Higuera, no AI attribution anywhere, never commit to `main`, never merge PRs).

## Architecture

```
src/
  shared/              Platform-independent code (no Electron, Node, React)
    domain/            Pure business logic + unit tests (*.test.ts next to the file), 100% coverage enforced
      date.ts          IsoDate helpers, weekStartOf (Monday), eachDay, logicalDateOf (04:00 rollover)
      time.ts          TimeOfDay (HH:mm), minutesFromGoal, formatMinutesFromGoal
      habit.ts         Habit, HabitTarget, LogValue, HabitLog types + validateTarget / validateLogValue
      evaluate.ts      evaluateDay / evaluateRange → DayStatus, indexLogs, weekCountThrough
      stats.ts         currentStreak, bestStreak, successRate, scoredPeriods, effortBreakdown, averageMinutesFromGoal, scaleTrend
      miss-twice.ts    missState (missed-once / missed-twice / behind), isBehindThisWeek, missedTwiceRuns, comebacks
      review.ts        WeeklyReview, REVIEW_QUESTIONS, validateReview, summarizeWeek (per-habit stats of a week)
      focus.ts         FocusPeriod, FocusDecision, focusProgress (30-day bar, days done toward 66), pendingFocusDecision
      goal.ts          Goal, GoalRule, fundingProblem (max 5 funded per year), quarterOf, defaultGoalYear
      test-helpers.ts  makeHabit / makeLogs for tests only
    sync/              Cloud sync merge rules (pure, 100% coverage): tables, rows, merge, status, wire
    api/
      tally-api.ts         TallyApi contract (= HabitRepository + app info + sync) + IPC channel names
      habit-repository.ts  HabitRepository: the storage contract the UI depends on
      parse.ts             Runtime parsers for untrusted input (IPC args, imported files)
      memory-repository.ts In-memory HabitRepository with the same rules (UI tests, future web build)
      focus-changes.ts     setFocus / decideFocus: focus rules shared by the SQLite store and the memory repository
      backup.ts            Backup file format: createBackup, parseBackup (strict validation), summarizeBackup
    store/             SQLite stores shared by every platform (async, over SqlDriver; tested from src/main/db)
      sql-driver.ts        SqlDriver (all / get / run / exec / transaction) + createDriver(connection): one lock per connection
      migrations.ts        MIGRATIONS + migrate / schemaVersion (PRAGMA user_version)
      habit-store.ts       HabitStore: queries for habits, logs, reviews, focus, goals (+ exportAll / replaceAll)
      sync-store.ts        SyncStore: dirty rows, versions, apply pulled rows, sync_state
  main/                Electron main process
    index.ts           Window, single-instance lock, creates DataSources, registers IPC
    data-sources.ts    DataSources: real tally.db + demo.db while demo mode is on
    settings-store.ts  SettingsStore: typed settings.json (demoMode, showInMenuBar, reminder, missAlertEnabled); tolerant of old or broken files
    tray-summary.ts    buildTraySummary(habits, logs, today) → menu bar title ("3/7") and items (pure, tested)
    tray.ts            TrayController: Electron Tray with a template icon; menu rebuilt on every click
    reminder.ts        isReminderDue / reminderMessage: pure daily-reminder rules (tested)
    miss-alert.ts      missAlertMessage: the 06:00 "never miss twice" notification text (pure, tested)
    ipc-handlers.ts    createIpcHandlers(store): channel → parse args → store (no Electron imports, tested)
    db/database.ts     openDatabase(path): node:sqlite connection → SqlDatabase, migrated (nodeConnection caches statements)
    backup-service.ts  BackupService: export to file, two-step import (pickImport → confirmImport), FileDialogs injected
  mcp/                 MCP server for Claude: index.ts (stdio entry), store-access.ts, tally-tools.ts (+ tests)
  preload/             Maps TallyApi → ipcRenderer.invoke, exposes it as window.tally (CJS, sandboxed)
  renderer/
    index.html         CSP lives here
    src/
      main.tsx         <ApiProvider api={getApi()}> + HashRouter
      api/client.ts    getApi(): the ONLY place that reads window.tally
      api/ApiProvider.tsx, api/useApi.ts   React context: screens call useApi(), never window.tally
      AppRoutes.tsx    Routes: / (Today, ?date=YYYY-MM-DD for past days), /month (?month=YYYY-MM), /habits, /habits/new, /habits/:id, /habits/:id/edit, /review (?week=YYYY-MM-DD), /goals (?year=YYYY), /goals/new (?year=), /goals/:id/edit, /settings
      components/      Shared UI pieces (Layout, StatusPill, TrendChart, …)
      components/log-controls/  One control per target type (Check, Counter, Time, Scale), all take LogControlProps
      pages/           One file per screen + its *.test.tsx
      lib/             UI helpers: format.ts (labels, describeTarget, formatDayTitle), status.ts (statusLabel), month.ts (month params, monthDays, cellText), errors.ts (errorMessage), today.ts
      test/render.tsx  renderApp(path, repository): full app with an in-memory repository
      styles.css       Plain CSS with variables; light and dark via prefers-color-scheme
build/                 icon.svg → icon.png and tray.svg → resources/trayTemplate(@2x).png (`npm run icon`)
                       icon.svg: 824px superellipse (n = 5) body on a 1024 canvas (macOS grid), green gradient,
                       cream tally marks + amber fifth stroke. Check changes at 32 px and 16 px too.
resources/             Files shipped inside the app (menu bar icon); listed in electron-builder `files`
scripts/               install-mac.sh, render-icon.sh
test/setup.ts          Testing Library matchers
```

Data flow: **page → `getApi()` → `window.tally` (preload) → IPC → `parse.ts` → `HabitStore` → SQLite**.

### MCP server (Claude)

- `src/mcp/index.ts` → `out/main/mcp.js` (second input of the main build in `electron.vite.config.ts`; the SDK and zod are devDependencies so they're bundled, not needed at runtime).
- `store-access.ts`: `createStoreAccess(dir)` reads `settings.json` and opens `tally.db` (or `demo.db` while demo mode is on; error if it's missing) **for each call**, then closes it. Never writes real data in demo mode.
- `tally-tools.ts`: `createTallyTools(withStore, now)` returns the tools (zod input shape + `run`). `resolveHabit` accepts an id, a name or a unique part of a name and prefers habits that aren't archived. Writes go through `parse.ts` and `HabitStore`, so the app's rules apply. `toToolResult` turns errors into `isError` results.
- Tests: `tally-tools.test.ts` runs every tool against a temp data folder (`// @vitest-environment node`).
- Run it by hand: `npm run build`, then `TALLY_DATA_DIR=<folder> ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron out/main/mcp.js` and send JSON-RPC lines on stdin.
- Connected clients (Claude Code user scope, Claude desktop `claude_desktop_config.json`) point at `/Applications/Tally.app`, so they pick up changes after `npm run install:mac` (restart the Claude desktop app; start a new Claude Code session).
- **New tool** → add it to `createTallyTools` with a test; adding a habit type makes `describeTarget` / `progressOn` in `tally-tools.ts` fail to typecheck until they handle it.
- Tools: `tally_get_day`, `tally_list_habits`, `tally_get_habit_stats` (with `fullVsMinimumLast30Days`), `tally_get_logs`, `tally_get_missed_twice`, `tally_log` (`effort: full | minimum`), `tally_clear_log`, `tally_create_habit` / `tally_update_habit` (`minimumVersion`), `tally_archive_habit`, `tally_unarchive_habit`, `tally_save_review` (merges answers into the week's review), `tally_get_reviews` (with each week's stats), `tally_get_focus`, `tally_set_focus`, `tally_decide_focus` (focus habit; the month defaults to the one that is due), `tally_list_goals` (`year` defaults like the Goals screen), `tally_create_goal`, `tally_update_goal`, `tally_delete_goal`, `tally_link_habit` (`goal: null` unlinks), `tally_add_goal_rule` (quarter defaults to the current one), `tally_remove_goal_rule`, `tally_list_recoveries`, `tally_start_recovery` (habits by name, mode PAUSED by default), `tally_end_recovery` (the open period by default; only the habits the user says yes to), `tally_save_review` (`mode: RECOVERY`). `tally_list_habits` shows `recoveryToday`; stats read `habit.recovery`, so they respect recovery without extra code. `resolveGoal` accepts an id, a title or a unique part of it. `reward` is a habit field in the habit tools; `habitInputFrom` keeps `goalId`, so updating a habit never unlinks it.
- Known limit: the app window and menu bar don't refresh after a change made through MCP until you navigate or log something in the app.

### Demo mode

- `src/shared/demo/demo-data.ts` → `createDemoData(today)`: deterministic example data (every target type, a weekdays-only habit, a per-day goal time, 1 archived habit, 90 days). Update it when adding a habit type.
- `DataSources` (main) keeps the real store always open and, while demo mode is on, a separate `demo.db` that is rebuilt every time demo mode turns on and deleted when it turns off. IPC handlers resolve `sources.active()` on every call. The flag lives in `userData/settings.json`, so demo mode survives restarts.
- Anything that must never touch demo data (backups, imports) calls `sources.assertNotDemo(action)`. `BackupService` always works on `sources.real`.
- UI: `useDemo()` (from `DemoProvider`) gives `{ enabled, setEnabled }`; the sidebar shows a "Demo data" badge.
- Screenshots for the README and videos: always take them in demo mode, with the badge visible.
- **Retaking README screenshots** (`docs/screenshots/*.png`, 1600 px wide): `npm run build`, run `electron . --remote-debugging-port=9333`, turn on demo mode with the **Settings** switch (not through `tally.demo` directly, so the badge updates), then capture each route with the DevTools protocol (`Page.captureScreenshot`; `Emulation.setEmulatedMedia` with `prefers-color-scheme: dark` for the dark shot) and resize with `sips -Z 1600`. Turn demo mode off afterwards. Check every image before committing.

### Menu bar and preferences

- Preferences that are not habit data live in `settings.json` via `SettingsStore`, never in the database (so imports don't change them). **New preference** → add it to `Settings` + `DEFAULT_SETTINGS`, to `Preferences` in `tally-api.ts` if the UI edits it, and to `parsePreferencesChange`.
- The menu bar title refreshes after every channel in `DATA_CHANGING_CHANNELS` (`tally-api.ts`) and when the habit day rolls over at 04:00 (checked every minute). A test fails if a new write channel is missing from that set.
- Tray icons must be _template images_ (black + alpha, file name ending in `Template`) so macOS tints them for light and dark menu bars.
- Closing the window keeps the app running (macOS convention); `openWindow()` in `index.ts` recreates it. A second launch from Spotlight also calls `openWindow()`.

### Daily reminder

- Settings `reminderEnabled` + `reminderTime` (`HH:mm`, default 21:00). A one-minute ticker in `index.ts` calls `isReminderDue`: due from the reminder time until 60 minutes later, at most once per calendar day (kept in memory). The ticker also refreshes the menu bar at the 04:00 rollover.
- The message uses `TraySummary.open` (to do + unlogged scale habits). Nothing is sent when everything is logged.
- Clicking the notification calls `openWindow('/')`. An open window gets the `RendererEvent.navigate` event and `Layout` navigates (only paths starting with `/`). A closed window is recreated with that route as its hash.
- Known limit: the catch-up window does not cross midnight, so a 23:30 reminder missed during sleep is skipped after 00:00.
- Notifications from `npm run dev` show as "Electron"; the installed app shows "Tally". macOS asks for permission the first time; **Send test notification** in Settings triggers it.

### Backups

- Format: `{ app: 'tally', schemaVersion, exportedAt, habits, logs, reviews }`, habits in display order. `BACKUP_SCHEMA_VERSION` lives in `src/shared/api/backup.ts` (currently **7**: notes on any log in v2, schedules in v3, descriptions in v4, areas in v5, minimum versions, Minimum logs and weekly reviews in v6, rewards, goal links, focus periods and decisions, goals and if-then rules in v7; older files import unchanged). `BackupExtras` holds every list besides habits and logs: a list missing from a file keeps what is saved. Keep the version history comment in that file up to date.
- `reviews` is optional when reading: a file without it (v1–v5) **keeps the saved reviews** (`HabitStore.replaceAll(habits, logs, reviews?)`); a file with it replaces them.
- **Changing the data shape** (new habit field, new log value): bump `BACKUP_SCHEMA_VERSION` and teach `parseBackup` to read every older version, with a test that imports an old file. Never break old backups.
- Import is two steps: `pickImport` validates the whole file and keeps it in memory behind a token; `confirmImport(token)` writes a safety copy to `userData/backups/before-import-*.json` and then calls `HabitStore.replaceAll` in one transaction.
- `BackupService` gets its dialogs injected (`FileDialogs`), so tests run with real temp files and fake dialogs.

### UI conventions

- Screens get data with `const api = useApi()` and call `api.habits.*` / `api.logs.*`. Show failures with `errorMessage(e)` in a `role="alert"` element.
- Today's date always comes from `today()` in `lib/today.ts` (04:00 rollover), never `new Date()` directly.
- UI tests: `renderApp('/route', createMemoryRepository({ habits, logs }))`, then query by role and label (Testing Library). Every form control has a visible label.
- Labels for kinds and target types live in `lib/format.ts`; reuse them instead of hard-coding strings.
- Status wording comes from `statusLabel(target, status)` in `lib/status.ts` (limits say "Within limit" / "Over limit", times say "Late").
- Load data in an effect with an `active` flag and bump a `refresh` counter after writes (see `TodayPage`); this keeps the React hooks lint rules happy.
- Habit detail (`/habits/:id`): stat tiles come from `src/shared/domain/stats.ts`; archived habits are measured up to the day before `archivedDate`. Scale habits without a rule show averages instead of streaks.
- Charts: hand-written SVG, no chart library. Follow the dataviz rules: one series → no legend (the caption names it), 2px line, 8px dots with a surface ring, gaps for missing days, crosshair + tooltip that also works with arrow keys, a "Show as table" view, and labels outside the plot. The series color is `--chart-line` (validated for light and dark surfaces).
- Month grid: load logs from `weekStartOf(first day)` so weekly limits count the days of the first week that fall in the previous month. Cells link to `/?date=…` to edit that day. `.content` has `min-width: 0` so wide tables scroll instead of stretching the layout.
- Log controls clear the log instead of storing an "empty" value: unchecking a check, a counter back to 0, an emptied time, or pressing the selected scale level again.

### Android app (Capacitor)

- `src/android/main.ts` sets `window.tally = await createAndroidApi(version)`, then imports the renderer's `main.tsx`: the screens don't know they're on a phone. Built by `vite.android.config.ts` (root `src/android`, its own `index.html` with `connect-src https://*.supabase.co`) into `out/android`; `npx cap sync android` copies it into the native project `android/` (committed; build output and copied assets are gitignored).
- `android-api.ts`: the full `TallyApi` with the same parsers as `ipc-handlers.ts`, the shared `HabitStore` / `SyncStore` / `migrate`, demo mode in a separate `tally-demo` database (never synced), settings via `parseSettings` in `@capacitor/preferences`, the Supabase session in preferences (`sync-session:*`), first-sync backups via `@capacitor/filesystem` (`Directory.Data/backups`). Auto sync 3 s after start, on `resume` (`@capacitor/app`), `SYNC_AFTER_CHANGE_MS` (2 s) after the last write (every mutation goes through `changed()`) and every 5 minutes. Backups and reminders say they aren't on Android yet, and Settings hides them (`usePlatform() === 'android'`).
- Phone layout (renderer, any platform under 640 px): `usePhoneLayout()` → `Layout` renders `PhoneLayout` (sticky `.topbar` with Review / Settings, fixed `.tabbar` with four icon tabs, `PullToRefresh`). Style phone tweaks only inside the `@media (max-width: 640px)` block at the end of `styles.css` (44 px buttons, one-column rows); don't fork screens. Tests stub `matchMedia` (`PhoneLayout.test.tsx`); jsdom has none, so tests default to the desktop layout. The month grid scrolls today into view when it overflows.
- `sqlite-connection.ts`: `SqlConnection` over `@capacitor-community/sqlite`; the plugin's own transactions are off (`transaction = false`) because `createDriver` runs BEGIN / COMMIT.
- `android-api.test.ts` runs in Node with the plugins mocked (SQLite through `nodeConnection`), so it's in `tsconfig.node.json` and may import `node:*`.
- Emulator check: `~/Library/Android/sdk/emulator/emulator -avd Pixel8_API34 -no-window`, `adb install -r release/android/tally-debug.apk`, `adb shell am start -n com.deynerhiguera.tally/.MainActivity`, `adb exec-out screencap -p > shot.png`.
- New native plugin → install as a devDependency, `npx cap sync android`. Gradle needs JDK 21.

### Cloud sync (Supabase)

- Local-first: every device keeps its own SQLite and works offline; Supabase is only the hub. One generic cloud table, `tally_rows` (`kind`, `key`, jsonb `data`, `changed_at`, `device_id`, `deleted_at`, server `synced_at`), created by `supabase/migrations/20261226120000_tally_sync.sql` (idempotent). The Supabase CLI is a devDependency: `npx supabase login`, `npx supabase link --project-ref <ref>` (asks for the database password), `npx supabase db push --dry-run`, then `npx supabase db push`. A cloud schema change is a new file in `supabase/migrations`, never an edit to a pushed one. `supabase/.temp` (link state) is gitignored. RLS: `user_id = auth.uid()`; no delete policy. `tally_push_rows(rows)` upserts and keeps the newer version; `tally_server_time()` for the clock-skew warning.
- `src/shared/sync` (pure, 100% coverage): `tables.ts` (`SYNC_KINDS` in push/apply order, `SYNC_TABLES`: key + data columns per local table), `rows.ts` (`SyncRow`, `rowKey`, `compareVersions`: later `changedAt`, ties by larger `deviceId`), `merge.ts` (`rowsToApply`, `settleFocus`: one open focus after a pull, like `setFocus`), `status.ts` (`summarizeUpload` dry run, pull cursor with a 60 s overlap, `clockSkewWarning`, `syncErrorMessage`), `wire.ts` (`toWire` / `fromWire`, which skips unknown kinds from newer apps).
- `src/shared/cloud`: `SyncService` (pull → merge → push, one at a time; `auto` syncs skip quietly) and `createSupabaseRemote` (supabase-js, bundled as a devDependency; session storage is a `SessionStorage` interface).
- `src/shared/store/sync-store.ts`: `SyncStore` (dirty rows, `markPushed`, `versions`, `apply` in one transaction with deferred foreign keys, `sync_state`: device_id, user_id, pull_cursor, last_sync_at, first_upload_done). `src/main/sync`: `EncryptedFileStorage` (session in `userData/sync-session.bin` via `safeStorage`), `MemoryCloud` (in-memory cloud with the server rules, for two-device tests).
- Local writes are stamped by migration 9 triggers (a write that doesn't set `changed_at` is local → new stamp, `dirty = 1`); pulled rows are written with their own version and `dirty = 0`. Stamps never go backwards (`max(now, old + 1)`).
- First upload into an account: `previewFirstUpload` writes `backups/before-first-sync-*.json` and returns counts per table; `syncNow('run it')` (`FIRST_UPLOAD_CONFIRMATION`) is required while this device has rows the account never received. A device with nothing to upload just pulls. Changing the project or account resets cursor and first-upload state.
- Auto sync: 5 s after start, then every 5 minutes (`index.ts`). After a sync the main process sends `RendererEvent.syncChanged` with `dataChanged`; `Layout` bumps `useDataVersion()`, which display pages add to their load effects (forms don't, so a sync never wipes a draft).
- Settings → **Cloud sync** (`components/SyncSection.tsx`): project URL + anon key, sign in/out (email + password; create the user in Supabase → Authentication), Sync now, last sync, pending changes, errors, clock warning, first-upload dry run. Demo mode: paused, nothing read.
- **New synced table** → add its kind to `SYNC_KINDS` / `SYNC_TABLES` (parents first), and in a new migration add `changed_at`, `device_id`, `deleted_at`, `dirty` plus the two triggers (copy `syncMigration` in `src/shared/store/migrations.ts`); reads filter `deleted_at IS NULL`, deletions become tombstones.

### Storage

- The stores (`src/shared/store`) are async and platform-independent: they run SQL on a `SqlDriver`. On the Mac it wraps Node's built-in `node:sqlite` (`DatabaseSync`, `src/main/db/database.ts`), so there's no native module to rebuild for Electron, and Vitest uses the same engine; Android will wrap the Capacitor SQLite plugin.
- `createDriver` runs calls one at a time, so a transaction never interleaves with another caller. Inside `db.transaction(async (tx) => …)` run every statement on `tx` (helpers take a `q: SqlDriver` argument): a call on the outer driver waits for the transaction to end and never finishes. A store method that runs more than one statement uses a transaction; `tx.transaction` joins the open one.
- File: `~/Library/Application Support/Tally/tally.db` (installed app) or `…/Tally Dev/tally.db` (`npm run dev`). WAL mode, foreign keys on.
- Tables: `habits` (target stored as JSON, `position` for order, `archived_date`, `active_days` JSON since migration 2, `description` since migration 3, `area` since migration 4, `minimum_version` since migration 5), `logs` (primary key `habit_id, date`, value stored as JSON, including `effort`) `weekly_reviews` (primary key `week_start`, since migration 6), `focus_periods` + `focus_decisions` and `habits.reward` (migration 7; a partial unique index allows one open period), and `goals` + `goal_rules` and `habits.goal_id` (migration 8; deleting a goal cascades to its rules and sets `goal_id` to NULL).
- Logs are upserted: one value per habit per day. Habits are archived, never deleted. A habit's target _type_ can't change after creation.
- Migration 9 (sync): `changed_at` / `device_id` / `deleted_at` / `dirty` on every synced table, stamping triggers, `sync_state`, and `one_open_focus` ignoring tombstones. Nothing is hard-deleted any more: clearing a log, emptying a review, deleting a goal or rule, and rows an import leaves out become tombstones (`deleted_at`); every read filters them; upserts bring a row back. `writeFocus` writes only the periods and decisions that changed.
- **Schema change** → append SQL to `MIGRATIONS` in `src/shared/store/migrations.ts`, add a test in `src/main/db/database.test.ts`, never edit a shipped migration. An app opening a DB from a newer schema refuses with a clear error.
- **New IPC call** → add the method to `HabitRepository` (or `TallyApi`), a channel in `IpcChannel`, a parser in `parse.ts` if it takes input, the handler in `ipc-handlers.ts` (the "every channel has a handler" test catches misses) and the mapping in `src/preload/index.ts`.
- Main-process tests start with `// @vitest-environment node` and use `await openDatabase(':memory:')`; every store call is awaited, and errors are checked with `await expect(...).rejects.toThrow(...)`. Domain functions are called from main (to validate and compute) and from the renderer (to display), never with side effects.

Boundaries are enforced by ESLint `no-restricted-imports`:

- `src/shared/**` cannot import `electron`, `node:*`, `react`.
- `src/renderer/**` cannot import `electron` or `node:*`.

Path aliases: `@shared/*` → `src/shared/*`, `@renderer/*` → `src/renderer/src/*`.

## Habit model

Each habit has a **kind** and a **target type**:

| Target type  | Value logged        | Success when                                                |
| ------------ | ------------------- | ----------------------------------------------------------- |
| Daily check  | done / not done     | done (BUILD)                                                |
| Daily limit  | count               | count ≤ N that day                                          |
| Weekly limit | count               | week total ≤ N (weeks start Monday)                         |
| Weekly goal  | count               | week total ≥ N (streaks count weeks)                        |
| Monthly goal | count               | calendar month total ≥ N (streaks count months)             |
| Target time  | `HH:mm`             | at or before the goal; show minutes early/late              |
| Daily scale  | 1–5 + optional note | matches optional "good if ≤/≥ X" rule; no rule → trend only |

Rules: unlogged day on a BREAK limit counts as 0 (success); unlogged BUILD check / target time is a miss; times before 04:00 belong to the previous day; today never breaks a streak until it is over.

Scoring is decided by the **target type**, not the kind. The kind (`BUILD` / `BREAK`) is how the habit is framed in the UI. A daily check always means "done = success", so word BREAK checks positively ("No sugar today").

`DayStatus` values returned by `evaluateDay`:

| Status                  | Meaning                                                                                                                                                                                                                                 |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `success` / `fail`      | Decided day. Counts toward streaks and the success rate                                                                                                                                                                                 |
| `pending`               | Today, not decided yet. Skipped by streaks, so it never breaks one                                                                                                                                                                      |
| `tracked` / `untracked` | Scale habit without a rule: logged or not. No streak                                                                                                                                                                                    |
| `partial`               | A weekly/monthly goal's period that ended below N but that the habit didn't fully cover (`isPartialPeriod`: a scheduled day before `startDate` or from `archivedDate`). Skipped like a day off, never a miss; neutral in the Month grid |
| `paused`                | Recovery: the habit is paused that day. Neutral like a day off, even when logged (a paused day in a week/month that met its goal is a `success`)                                                                                        |
| `rest`                  | Recovery: the habit is at its minimum and wasn't done (yet). Optional, never a miss, not even today; a logged day is `success`                                                                                                          |
| `inactive`              | Before `startDate` or from `archivedDate` on                                                                                                                                                                                            |
| `future`                | After today                                                                                                                                                                                                                             |

**Schedules.** A habit can have `activeDays` (e.g. `['MON','TUE','WED','THU','FRI']`; absent = every day, and a full week is normalized away). `isActiveOn` includes the schedule, so days off are `inactive`: hidden on Today and in the menu bar, blank in the Month grid, left out of rates, and **skipped** (not broken) by streaks. Target-time habits can have `goalByDay` (e.g. `{ FRI: '23:30', SAT: '23:30' }`); always score times with `goalOn(target, date)`, never `target.goal` directly.

A habit can have an optional `area` (`AREAS`, in display order: SPIRIT, ENGLISH, LIFE, ATHLETE, BRAND, CAREER, UNIVERSITY). Today and Month group habits with `withAreaHeadings` (`lib/areas.ts`): area order, habits without an area last under "Other", and no headings at all when no habit has an area.

A habit can have an optional `description` (≤ `MAX_DESCRIPTION_LENGTH` = 1000 characters, trimmed, line breaks kept). It's edited in the form and shown above the stats on the habit's page (`white-space: pre-wrap`).

Every logged value can carry an optional `note` (`withNote(value, note)` sets or removes it). Controls keep the note when the value changes; clearing a log removes it. Today shows a **Note** button per habit (scale habits keep their own note field).

**Minimum version.** `supportsMinimum(type)` is true for daily checks, weekly goals and monthly goals. Such a habit can have `minimumVersion` (≤ 80 chars), and a done check or a count above 0 can carry `effort: 'MINIMUM'` (`withEffort`, `effortOf`; Full is the default and never stored). Scoring ignores effort. Today shows a Full / Minimum switch (`EffortToggle`) for habits with a minimum version; the counter keeps the effort when the count changes. Stats: `effortBreakdown`.

**Never miss twice.** `missState(habit, logs, today)` looks at the last two decided periods by `missUnit` (`scoredPeriods`, except weekly limits, which are grouped into Monday–Sunday weeks: a week fails as soon as one of its days fails, is pending while today is open, and succeeds once all its days are within the limit; skipping pending, partial and inactive). Weekly limit streaks still count days: `missed-once`, `missed-twice`, else `ok`; weekly goals return `behind` first when `isBehindThisWeek` (Thursday on, total < ceil(N × 3/7) or N unreachable logging once per active day left; never in a partial week), then `ok` when `isOnPace` (a weekly or monthly goal's open period with something logged, not behind and N still reachable once per active day left), so an older run never overrides an on-pace week; the review's `still-open` follows it too. Today shows badges only for the current day and loads `MISS_LOOKBACK_DAYS` of logs. `comebacks` counts success → miss → success (a single miss). `openMissedTwiceRun(habit, logs, at, today)` gives the run of misses still open at a date. `tally_get_missed_twice` leaves archived habits out and reports `missUnit`. The main process sends one combined notification at 06:00 (`missAlertMessage`, catch-up until noon, setting `missAlertEnabled`, on by default) for daily checks missed yesterday, weekly goals on the Monday after a missed week, monthly goals on the 1st after a missed month, and weekly goals behind pace. Limits, times and scales are never in it.

**Focus habit.** Today shows `FocusCard` (only on the current day): day N, a 30-segment bar of `firstDays` marks, a `<progress>` toward 66 and "Earn it: reward". When `pendingFocusDecision` returns a month, the card asks Keep / Adjust (note) / Replace (habit select). The habit page has `FocusPanel`: make it the focus from a start date, or see its progress and past periods and decisions. Store: `getFocus`, `setFocus`, `decideFocus`, each in a transaction through `focus-changes.ts`.

**Goals.** `/goals?year=` lists the year's goal cards (funded first) with "X of 5 funded", a funded switch, linked habits with their current streak, if-then rules with a Q badge and a delete button, an add-rule form (quarter defaults to `quarterOf(today)`), and delete with an inline confirmation. `/goals/new` and `/goals/:id/edit` hold the form. The habit form has a **Goal** select. The import preview shows how many goals a file has, or that saved goals stay.

**Recovery mode.** `domain/recovery.ts` + `habit.recovery` (`RecoverySpan[]`, filled by `HabitStore.listHabits` / `getHabit` from live spans of live periods; never part of habit input or backups of habits). Store: `listRecoveries`, `startRecovery(RecoveryStartInput)` (refuses overlaps via `findOverlap`, archived habits, Minimum without a minimum version), `endRecovery(RecoveryEndInput)` (closes the chosen habits' spans the day before `resumeDate`, optional 7-day MINIMUM span; the rest stay open), `changeRecoveryMode`, `updateRecoveryNote`, `deleteRecovery` (tombstones). Parsers: `parseRecoveryStart`, `parseRecoveryEnd`. A period ends when every span is closed (`recoveryEndOf`). Scoring: see `paused` / `rest` above; `missOrPartial` makes a recovery week/month `partial`; `decided()` in miss-twice keeps one recovery marker between runs. Tests: `domain/recovery.test.ts` (streaks, targets, focus, missed twice) and `main/db/recovery-store.test.ts`. UI: `components/RecoverySection.tsx` in Settings (start form with per-habit Paused / Minimum and an inline minimum version that saves the habit first; open period: note, mode per habit from today, "Bring habits back" with a resume date and "First week at minimum versions", delete; past periods). Today hides paused habits and shows `.recovery-banner` with the minimum ones, plus "N optional" in the summary. Month cells `cell-paused` (hatched) / `cell-rest` (dashed), legend entries when a habit has recovery. Review: a week with recovery days (or a saved `mode: 'RECOVERY'` review) uses `reviewQuestions` and hides the Missed twice column and hint. `api/recovery-changes.ts` holds the change rules shared by the store and the memory repository. Demo data has a finished flu week a month ago. Migration 10 resets `pull_cursor` so a device that skipped the new kinds on an older app pulls them after updating.

**Weekly review.** `/review` shows `summarizeWeek` (per habit: result, full / minimum, missed twice as `this-week` / `still-open` / null, comebacks; `still-open` = a run from before the week that nothing in it has broken yet, shown as "Still open from last week" in the table and the hint) and the three `REVIEW_QUESTIONS`; saved via `api.reviews.save` (one per Monday; no answers → deleted) and listed newest first in the history.

Weekly goals are scored per week: a week is `success` once its total reaches N (all its days, even days without a log), `pending` while the week is still open, and `fail` once it ends below N (`partial` instead when the habit started or was archived during that week). Streaks and success rates for weekly goals count **weeks** (`streakUnit(habit)` returns `'week'`); the UI uses that unit in labels.

Monthly goals work the same way per calendar month (`monthStartOf` / `monthEndOf`, `monthCountThrough`): `streakUnit` returns `'month'`, Today and the menu bar show "x of N this month".

Weekly limits are scored per day: a day fails when the week total up to that day is over the limit, so the rest of that week shows as failed. Limits within range today are `pending`; going over fails at once.

Storage keeps logs as `HabitLog { habitId, date, value }`. Index one habit's logs with `indexLogs()` before calling the evaluation and stats functions. Pass `today` explicitly; use `logicalDateOf(new Date())` to get it.

### Adding a new habit type

1. **Domain** (`src/shared/domain`): add the variant to the target-type union and its config/log value types; implement day evaluation and any streak/rate specifics; add unit tests (edge cases: month/week boundaries, empty logs). The TypeScript `switch` exhaustiveness check will point at every place that needs a case.
2. **Storage**: targets and values are JSON, so usually no migration is needed. Extend `parseTarget` / `parseLogValue` in `src/shared/api/parse.ts` and their tests.
3. **API** (`src/shared/api`): extend types only if the contract changes; keep preload a thin mapping.
4. **UI**: form fields in `HabitFormPage`, a control in `components/log-controls` wired in `TodayPage`'s `LogControl` switch, a mark in `cellText` / `describeValue` (`lib/month.ts`), a cell renderer in the Month grid, stats in Habit detail; component tests for each.
5. **Demo data**: add an example habit of the new type to `createDemoData` (its test checks every target type is covered).
6. Update the table above, `CLAUDE.md` and the README.

## Commands

```bash
npm run dev            # app with hot reload
npm test               # vitest run  (npm run test:watch while developing)
npm run test:coverage  # with coverage; fails if src/shared/domain drops below 100% (CI runs this)
npm run typecheck      # tsc for node (main/preload/shared) and web (renderer) projects
npm run lint           # eslint
npm run format:check   # prettier (npm run format to fix)
npm run install:mac    # build → ad-hoc sign → strip quarantine → replace /Applications/Tally.app
npm run android:apk    # debug APK → release/android/tally-debug.apk (JDK: Android Studio's jbr unless JAVA_HOME)
npm run android:dev    # build + install + open on a USB phone or a running emulator
```

Run lint, format:check, typecheck and tests before every push; CI runs the same on every PR.

`install:mac` never touches user data (`~/Library/Application Support/Tally`). After installing, open with Cmd + Space → "Tally".

## Git flow (every change)

1. **Issue**: `gh issue create --milestone MVP --label <label>` (or use the existing one).
2. **Branch** from an up-to-date `main`: `git switch main && git pull && git switch -c feat/<short-name>`.
3. **Small commits**, conventional and in English: `feat: add weekly limit evaluation`. Stage explicit paths, never blind `git add .`. No `Co-Authored-By` or AI lines.
4. **Push and open a PR**: `git push -u origin <branch>` then
   `gh pr create --title "feat: …" --body "…"` with sections **What**, **Why**, **How to test**, and `Closes #n`. English, no AI attribution.
5. **Stop.** The owner reviews and merges. Do not merge.
6. After the merge: `git switch main && git pull`, delete the local branch, start the next issue.

## Keep this skill current

Update this file in the same PR whenever folders, commands, the habit model or the workflow change.
