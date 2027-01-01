# CLAUDE.md — Tally

Tally is a personal habit and challenge tracker, shipped as a native-feeling macOS app
(Electron + electron-vite + React + TypeScript). It is a public, build-in-public project.

For day-to-day "how do I work on this" guidance, load the project skill:
`.claude/skills/tally-dev/SKILL.md`.

> These project rules **override** the global `~/.claude/CLAUDE.md` where they differ
> (PR language and template, branch names without HU-XXX, no AI attribution).

---

## Authorship — non-negotiable

- The only author is **Deyner Higuera** (GitHub `deynerhiguera`). Commits use the local Git identity; never change `git config user.name` / `user.email`.
- **Never** add `Co-Authored-By` trailers, "Generated with Claude Code" lines, or any AI attribution to commits, PR titles, PR descriptions, issues or code comments.
- `gh` must be on the `deynerhiguera` account (`gh auth status`). If another account is active, stop and ask before switching.

## Git and GitHub workflow

- `main` is always releasable. **Never commit directly to `main`.**
- One branch per issue: `feat/…`, `fix/…`, `docs/…`, `chore/…`, `test/…`, `refactor/…` (kebab-case, no HU numbers).
- Conventional commits in English, imperative, ≤ 72 chars, no trailing period:
  `feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`, `style:`, `perf:`, `ci:`.
- Small commits that each do one thing. Stage files explicitly; show what is staged.
- Flow for every feature: **GitHub issue → branch → small commits → `gh pr create` → the owner reviews and merges → `git switch main && git pull` → next branch.**
- PRs: in English, link the issue with `Closes #n`, and a short description with three sections: **What**, **Why**, **How to test**.
- **Never merge PRs.** Never force-push `main`. Ask before the first push of a new branch if unsure.
- Milestones: `MVP`, `Post-MVP`. Labels: `domain`, `ui`, `electron`, `data`, `tooling`, `documentation`.

## Commands

| Command                           | What it does                                                              |
| --------------------------------- | ------------------------------------------------------------------------- |
| `npm run dev`                     | Run the app in development with hot reload                                |
| `npm test`                        | Vitest (domain + UI tests)                                                |
| `npm run typecheck`               | `tsc` for main/preload/shared and renderer projects                       |
| `npm run lint` / `npm run format` | ESLint / Prettier                                                         |
| `npm run build`                   | Build main, preload and renderer into `out/`                              |
| `npm run package:mac`             | Build `release/mac-arm64/Tally.app`                                       |
| `npm run install:mac`             | Build, ad-hoc sign, remove quarantine, replace `/Applications/Tally.app`  |
| `npm run icon`                    | Re-render `build/icon.png` from `build/icon.svg`                          |
| `npm run android:apk`             | Debug APK → `release/android/tally-debug.apk` (uses Android Studio's JDK) |
| `npm run android:dev`             | Build, install and open the app on a USB phone or emulator                |

Before opening a PR: `npm run lint && npm run format:check && npm run typecheck && npm run test:coverage`.
`src/shared/domain` must keep 100% coverage (enforced by Vitest thresholds and CI).

## Architecture rules

- `src/shared/domain` is **pure TypeScript**: no Electron, Node, React or DOM imports (enforced by ESLint). All business logic (streaks, limits, scoring) lives here and is unit tested.
- `src/shared/api` defines the `TallyApi` contract. The renderer talks to the platform **only** through `window.tally` via `src/renderer/src/api/client.ts`. The renderer never imports `electron` or `node:*` (enforced by ESLint).
- `src/main` owns windows, IPC handlers and storage. `src/preload` only maps `TallyApi` to IPC channels.
- `src/mcp` is a stdio MCP server for Claude, built to `out/main/mcp.js` and run with the installed app's runtime (`ELECTRON_RUN_AS_NODE=1`). It reuses `HabitStore`, `parse.ts` and the domain, opens the database per call, and follows demo mode (`demo.db` only while it's on). Every feature must be readable and writable through it.
- Android (Capacitor, `capacitor.config.ts`, native project in `android/`): `src/android/main.ts` sets `window.tally` from `createAndroidApi` before loading the same renderer (`vite.android.config.ts` → `out/android`). It runs the shared stores, migrations, parsers and `SyncService` over `@capacitor-community/sqlite` (`sqlite-connection.ts`); settings and the Supabase session live in `@capacitor/preferences`. Its own `index.html` allows `connect-src https://*.supabase.co`. Capacitor packages are devDependencies (Vite bundles them; the Mac `.app` stays free of them). `loggingBehavior: 'none'` keeps tokens out of logcat. The keystore is never committed. It syncs on open, on resume (`@capacitor/app`), 2 s after the last change and every 5 minutes. Backups and reminders aren't on Android yet (Settings hides them via `usePlatform()`).
- Phone layout: below 640 px (`usePhoneLayout`, `PHONE_QUERY`; the Mac window's minimum is 900) `Layout` renders a top bar (Review, Settings), bottom tabs (Today, Month, Habits, Goals) and pull to refresh (syncs only when signed in and past the first upload, then reloads the screen). Phone CSS lives in the `@media (max-width: 640px)` block at the end of `styles.css`; screens keep one markup for both layouts.
- Storage: `HabitStore`, `SyncStore` and the migrations live in `src/shared/store`, async over a small `SqlDriver` (one lock per connection; inside a transaction every statement runs on its `tx`). On the Mac the driver wraps Node's built-in `node:sqlite` (no native module to rebuild) in the main process (`src/main/db/database.ts`), at `~/Library/Application Support/Tally/tally.db`. `npm run dev` uses `~/Library/Application Support/Tally Dev/` so development never touches real data. Never store user data inside the `.app` bundle.
- Rows are never hard-deleted: a deletion sets `deleted_at` (a tombstone) and every read filters `deleted_at IS NULL`. Migration 9 triggers stamp each local write (`changed_at` ms, `device_id`, `dirty = 1`) on habits, logs, weekly_reviews, goals, goal_rules, focus_periods and focus_decisions; store SQL never sets them itself.
- Cloud sync (local-first; Supabase is only the hub): merge rules in `src/shared/sync` (pure, 100% coverage: last write wins per row by `changed_at` then `device_id`, tombstones, one open focus after a merge), SQL in `src/shared/store/sync-store.ts`, orchestration in `src/shared/cloud/sync-service.ts` (with `supabase-remote.ts`; the Mac wires it in `src/main/index.ts`, Android in `src/android/android-api.ts`), cloud schema as Supabase CLI migrations in `supabase/migrations` (`npx supabase db push`; never edit a pushed one; one generic `tally_rows` table, RLS `user_id = auth.uid()`, `tally_push_rows` keeps the newer version, pulls use the server's `synced_at`). The project URL and anon key live in `settings.json`; the session in an encrypted file (`safeStorage`). Demo mode never syncs or reads the real sync state. The first upload of a device's data needs a backup + dry run and typing "run it". A new synced table needs a kind in `SYNC_TABLES` and its sync columns in a migration.
- Schema changes: append a migration to `MIGRATIONS` in `src/shared/store/migrations.ts`; never edit a shipped one.
- Demo mode uses a separate `demo.db`; real data must never be read or written while it is on. Screenshots and videos are taken in demo mode only.
- Every IPC argument is untrusted: parse it with `src/shared/api/parse.ts` before it reaches the store.
- Single-instance app; security defaults: `contextIsolation`, `sandbox`, no `nodeIntegration`, CSP in `index.html`.
- TypeScript strict (plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).

## Habit model

- Kind: `BUILD` (do it) or `BREAK` (stay inside a limit).
- Target types: daily check, daily limit (≤ N/day), weekly limit (≤ N/week), weekly goal (≥ N/week, streaks in weeks), monthly goal (≥ N/calendar month, streaks in months), target time (vs goal, minutes early/late), daily scale 1–5. Any log can carry an optional note. Habits can have a schedule (active weekdays; days off are skipped, not missed), and target times can differ per weekday.
- Scoring depends on the target type; the kind is framing for the UI (a daily check always means done = success).
- Agreed rules: weeks start Monday; unlogged day on a BREAK limit = success; unlogged BUILD check / target time = miss; times before 04:00 belong to the previous day; scale habits have an optional "good if ≤/≥ X" rule (no rule → trend only); today never breaks a streak until it is over; a week or month a weekly/monthly goal doesn't fully cover (it started or was archived mid-period; days off don't count) is `partial` when it ends below the goal: skipped like a day off, never a miss, while reaching the goal in it is still a success (a weekly limit going over in a partial week is still a miss).
- Minimum version: daily checks, weekly goals and monthly goals can have a `minimumVersion`; a done check or a count above 0 can be logged with `effort: 'MINIMUM'` (Full is the default and isn't stored). Both count as done; stats split full vs minimum.
- Never miss twice (`domain/miss-twice.ts`): `missState` is `missed-once` / `missed-twice` over the last decided periods (`missUnit`: weeks for weekly goals and weekly limits, months for monthly goals, days otherwise; pending periods and days off skipped; a weekly limit's week is a miss as soon as it goes over, while its streaks still count days), or `behind` for a weekly goal from Thursday when the week's total < ceil(N × 3/7) or N is out of reach logging once per active day left (never in a partial week). A weekly or monthly goal whose open period is on pace (`isOnPace`: something logged, not behind, N still reachable) is `ok`: an older run doesn't override it, on Today, in `needsAttentionToday` and in the review. A comeback is a success right after a single miss. The weekly review marks a habit `this-week` (a run touching the week) or `still-open` (a run from before the week that nothing in it has broken yet, so it agrees with Today's badge). `tally_get_missed_twice` leaves archived habits out. The 06:00 alert (`main/miss-alert.ts`) covers daily checks and weekly/monthly goals only, never limits.
- Weekly review (`domain/review.ts`): one per week (Monday), three answers; saving one with no answers deletes it. Backups since v6 carry `reviews`; an older backup without them keeps the saved reviews.
- Focus habit (`domain/focus.ts`, rules in `api/focus-changes.ts`): one open focus period at a time (start date; replacing ends the old one). Progress: day N, a bar of the first 30 days and days done toward 66 (Minimum logs count; weekly/monthly goals: a day with a log above 0). End-of-month Keep / Adjust (note required) / Replace (new habit) is due from the last day of a month until decided, skipped when the focus started in that month's last 7 days. Habits can have an optional `reward`.
- Goals (`domain/goal.ts`): yearly cards (title, difficulty EASY / HARD / IMPOSSIBLE, why, feeling, year, funded). At most 5 funded per year (`fundingProblem`). A habit links to at most one goal (`goalId`); deleting a goal deletes its if-then rules and unlinks its habits. Rules have an optional quarter (the form defaults to the current one). The Goals screen opens on next year in December, this year otherwise (`defaultGoalYear`).
- Recovery mode (`domain/recovery.ts`; wartime, for injury or illness): a period (start date, private note) split into per-habit spans (`recovery_periods` / `recovery_spans`, migration 10, synced kinds `recovery_period` / `recovery_span`). Each span has a mode, `PAUSED` or `MINIMUM` (only for habits with a minimum version), a start and an optional end (last day, included). The store fills read-only `habit.recovery` when reading habits, so every domain function sees it; `recoveryModeOn` resolves overlaps (latest-started span wins). `evaluateDay`: a paused day is `paused` (neutral, even if logged), a minimum day that isn't a success is `rest` (optional, never a miss, even today); a week or month (or a weekly limit's week) with recovery days that ends below the goal is `partial`, and a paused day shares its period's success when the goal was met. Streaks and rates skip `paused` / `rest`; a recovery period separates runs of misses (missed twice starts over, no comeback across it); weekly goals are never `behind` in a recovery week; focus day N and the 30 / 66 counts skip paused days (`rest` marks unlogged minimum days). Nothing restarts on its own: `endRecovery` closes the spans of the chosen habits only (optionally a first week at minimum, `RETURN_AT_MINIMUM_DAYS`); new periods can't overlap existing ones. A recovery review (`mode: 'RECOVERY'`) asks `RECOVERY_REVIEW_QUESTIONS` in the same three fields. Change rules live in `api/recovery-changes.ts` (shared by `HabitStore` and the memory repository); `TallyApi.recovery` (list, start, end, changeMode, updateNote, delete) is wired on the Mac, Android and MCP (`tally_list_recoveries`, `tally_start_recovery`, `tally_end_recovery`). UI: Settings → Recovery, a calm Today banner with only minimum habits (paused ones hidden), hatched paused / dashed optional cells in Month, and the recovery review (no missed-twice list) for any week with recovery days.
- Backups since v8 carry `recoveryPeriods` and review `mode`; an older backup keeps the saved recovery periods.
- Backups since v7 carry `reward` / `goalId` on habits, `focusPeriods` / `focusDecisions` and `goals` / `goalRules`; an older backup without them keeps the saved focus (for habits still there), goals, rules and goal links.

## Keep docs in sync

When the architecture, commands or habit model change, update this file, the skill (`.claude/skills/tally-dev/SKILL.md`) and the README in the same PR.
