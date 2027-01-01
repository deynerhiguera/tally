<p align="center">
  <img src="build/icon.png" width="128" alt="Tally icon" />
</p>

<h1 align="center">Tally</h1>

<p align="center">A personal habit and challenge tracker for macOS. Built in public.</p>

<p align="center">
  <a href="https://github.com/deynerhiguera/tally/actions/workflows/ci.yml"><img src="https://github.com/deynerhiguera/tally/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20(Apple%20Silicon)-lightgrey" alt="macOS, Apple Silicon" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license" /></a>
</p>

<p align="center">
  <img src="docs/screenshots/month.png" alt="Month grid with habits as rows and days as columns, cells marked green for success and red for misses" width="900" />
</p>

> All screenshots use Tally's built-in **demo mode**. They show example data, not real habits.

## What it does

Tally tracks two kinds of habits:

- **Build** habits, which you want to do: review Anki cards, 10 minutes of mobility.
- **Break** habits, which you want to keep inside a limit: at most one TV episode a day, sweets at most twice a week.

Each habit uses one of six targets:

| Target              | Example                     | Counts as a success when…                                       |
| ------------------- | --------------------------- | --------------------------------------------------------------- |
| **Daily check**     | Anki review                 | it's done that day                                              |
| **Daily limit**     | ≤ 1 TV episode a day        | the day's count stays within the limit                          |
| **Weekly limit**    | Sweets ≤ 2 times a week     | the week's total stays within the limit                         |
| **Weekly goal**     | Basketball ≥ 3 times a week | the week's total reaches the goal (streaks count weeks)         |
| **Monthly goal**    | ≥ 1 YouTube video a month   | the month's total reaches the goal (streaks count months)       |
| **Target time**     | Wake up by 05:30            | it's at or before the goal; shows minutes early or late         |
| **Daily scale 1–5** | Stress level, with a note   | it meets an optional "good if ≤ 2" rule, or just tracks a trend |

### Screens

|                                                                                                                                                                     |                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| ![Today screen](docs/screenshots/today.png)                                                                                                                         | ![Habit detail with streaks and a stress trend chart](docs/screenshots/habit-detail.png)                                        |
| **Today:** habits grouped by area. Log each one in a few clicks (a check, a +/− counter, a time with "18 min early", or a 1–5 level) and add a note to any of them. | **Habit detail:** current and best streak, success rate, average distance from a time goal, and a trend chart for scale habits. |
| ![Habits list](docs/screenshots/habits.png)                                                                                                                         | ![Month grid in dark mode](docs/screenshots/month-dark.png)                                                                     |
| **Habits:** create, edit, reorder and archive, each with an area, a schedule and an optional description. Archived habits keep their history.                       | **Month grid** in dark mode: grouped by area, weekends shaded, success rate per habit, and you can click any day to edit it.    |

Habits can apply on some weekdays only (a morning ritual Mon–Fri), and time goals can differ per day (in bed by 22:00, by 23:30 on Friday and Saturday). Days off are skipped, not counted as misses.

Each habit can also have an **area** (Spirit, English, Life, Athlete, Brand, Career or University), which groups Today and the Month grid in that order, and a **description**, for example the rules you're practicing. Any log can carry a short **note**, like the type of gym session.

Daily checks, weekly goals and monthly goals can have a **minimum version**, the smallest version that still counts ("5 cards", "15 minutes"). When you log, pick **Full** or **Minimum**. Both keep the streak, and the habit's page shows how many days were full and how many were minimum.

**Never miss twice.** Missing once is an accident, missing twice starts a new habit. Today flags habits you missed last time ("Don't miss twice"), habits you missed twice in a row (weekly goals and weekly limits count weeks, monthly goals count months), and weekly goals that are behind from Thursday on (below 3/7 of the goal, or no longer reachable). A week or month a habit only partly covers (it started or was archived in the middle) is never counted as a miss, and a week that is on pace shows as on track even after older misses. Each habit's page counts its **comebacks**: the times you did it right after a single miss.

**Recovery mode.** For when you're injured or sick. Start it from **Settings**: pick a start date (it can be in the past), an optional end date and a private note, and set each habit to **Paused** or **Minimum**. A habit with no minimum version asks you to write one, or stays paused. Paused days are neutral: they don't break or extend streaks and aren't counted in success rates or "missed twice". Minimum habits are optional: doing them counts, skipping them is never a miss. A week or month with recovery days is never a miss, and still counts as a success if you meet the target. **Today** shows a calm banner with only your minimum habits, **Month** shows paused days hatched and optional days outlined, and the weekly review asks only _How am I? What is my one non-negotiable? What do I need?_ Nothing restarts on its own: you choose which habits come back, optionally with a first week at their minimum versions.

**Weekly review.** The **Review** screen shows how each habit did that week and asks three questions: _What did I commit to? What did I miss twice? What needs to change?_ A run of misses that started last week and isn't broken yet shows as **Still open from last week**, so the review matches Today. Reviews are saved per week, with a history of past ones.

**Focus habit of the month.** Pick one habit to focus on, from a start date. Today shows it on top: the day you're on, a bar of the first 30 days, how many days are done toward 66, and the reward you'll earn (any habit can have one). At the end of each month Tally asks whether to **keep** it, **adjust** it (say what changes) or **replace** it, and keeps a history of those decisions.

**Goals.** The **Goals** screen holds a card per goal for the year: difficulty (easy, hard or impossible), why it matters, how it will feel, and whether it's funded. At most five goals can be funded per year; the rest stay off the table. Link habits to a goal to see them with their streaks on its card, and add if-then rules ("If I travel, then I do 5 cards on my phone"), tagged with a quarter. In December the screen opens on next year, for planning.

It also has:

- **A daily reminder** notification at a time you choose, only when habits are still open. Clicking it opens Today.
- **A morning "never miss twice" alert** at 6:00: one notification for the daily checks you missed yesterday, the weekly or monthly goals you just missed, and weekly goals behind pace. Limits are left out. You can turn it off in Settings.
- **A menu bar icon** with today's progress (like `3/7`). Click it to see each habit's status and open Tally. You can turn it off in Settings.
- **Light and dark mode** that follow macOS.
- **Demo mode** for recording videos without showing your data.
- **JSON backups** that you can export and import.

All data stays on your Mac. There is no account, no cloud and no tracking.

## Why I built it

I used to track habits on a paper poster: one row per habit, one column per day. I liked seeing the whole month at once. I wanted that view, plus things paper can't do:

- limits ("at most once a week")
- times ("in bed by 22:00, and how late was I?")
- how I felt on a 1–5 scale
- streaks calculated for me

I'm building it in public to learn, and to keep myself accountable. Follow along in the [issues and pull requests](https://github.com/deynerhiguera/tally/pulls?q=is%3Apr).

## Install on a Mac (Apple Silicon)

Requirements: an Apple Silicon Mac (M1 or later) with macOS 13 or later, [Node.js](https://nodejs.org) 26 or later, and Git.

```bash
git clone https://github.com/deynerhiguera/tally.git
cd tally
npm install
npm run install:mac
```

`npm run install:mac` does four things:

1. builds `Tally.app`
2. signs it locally (ad-hoc)
3. removes the macOS quarantine flag
4. copies it into `/Applications`, replacing any older version

Then open it like any other app: press **Cmd + Space** and type "Tally", use Launchpad, or right-click its Dock icon and choose **Options → Keep in Dock**. Opening it again while it's running brings the existing window to the front.

To update, run `git pull && npm install && npm run install:mac`.

### If macOS blocks the app the first time

Tally isn't signed with an Apple Developer ID. macOS only checks apps that carry the quarantine flag, which is added to files downloaded from the internet. The install script builds the app on your Mac and removes that flag, so it normally opens straight away.

If you copied a built `Tally.app` from somewhere else, or macOS still says it "can't be opened" or is "from an unidentified developer":

1. Try to open Tally once and close the warning.
2. Open **System Settings → Privacy & Security**.
3. Scroll down to the message about Tally, click **Open Anyway**, and confirm with your password or Touch ID.

Or, from Terminal:

```bash
xattr -dr com.apple.quarantine /Applications/Tally.app
```

You only need to do this once per install.

## Your data

- **Where it lives:** `~/Library/Application Support/Tally/tally.db`, a single SQLite file outside the app. It survives updates and reinstalls.
- **Backups:** open **Settings → Backup** to export everything to a JSON file, for example in iCloud Drive. To restore, choose **Import backup…**. Tally shows what the file contains before anything changes. If you confirm, it saves a copy of your current data to `~/Library/Application Support/Tally/backups/` first. Backups include weekly reviews, the focus habit and goals; importing an older backup without them keeps the ones you have.
- **Demo mode:** **Settings → Demo mode** swaps in example habits with 90 days of history, so you can record or take screenshots without showing your own data.
  - Your real data isn't shown or changed while it's on.
  - The demo data resets each time you turn it on.
  - A **Demo data** badge shows in the sidebar.
  - Backups are disabled in demo mode.

## Sync with your phone (Supabase)

Tally can sync this Mac with the [Tally Android app](#android-app) through **your own** free [Supabase](https://supabase.com) project. It stays local-first: each device keeps its own database and works offline, and Supabase only passes changes between them. When two devices edit the same thing, the newest edit wins. Deleted items stay deleted everywhere.

1. Create a Supabase project, then push Tally's [migrations](supabase/migrations) with the Supabase CLI (installed with `npm install`). They create one table, protected by row level security, so each account only ever sees its own rows:
   ```bash
   npx supabase login
   npx supabase link --project-ref <your-project-ref>   # asks for the database password
   npx supabase db push
   ```
2. In **Authentication → Users**, add a user with an email and password (Tally only signs in, it doesn't sign up).
3. In Tally, open **Settings → Cloud sync**. Paste the project URL and the **publishable** key (or the legacy **anon** key) from **Project Settings → API Keys**. Never paste the secret or service key. Then sign in.
4. The first sync uploads your data, so Tally asks first:
   - It saves a backup to `~/Library/Application Support/Tally/backups/`.
   - It shows how many rows of each kind will be uploaded.
   - Nothing leaves the Mac until you type **run it**.

After that, Tally syncs when it opens and every 5 minutes, and **Sync now** syncs right away. The Supabase URL and key are kept in the app's settings and your session in an encrypted file, never in this repository. Demo mode never syncs. Claude (MCP) reads the local database, so it sees what you logged on your phone after the next sync.

## Android app

The phone app is the same Tally (same screens, same rules, same database schema) wrapped with [Capacitor](https://capacitorjs.com). It keeps its own database on the phone, works offline, and syncs with the Mac through the Supabase project above. On a phone it has its own layout: Today, Month, Habits and Goals are bottom tabs, Review and Settings sit in the top bar, every screen is one column with big tap targets, and the Month grid opens on today and scrolls sideways. It syncs when it opens, when you come back to it, a couple of seconds after you log something, and every 5 minutes; pull down on any screen to sync right away. Reminders and backup files are still Mac only, so the phone's Settings leaves them out.

### Build the APK

You need the Android SDK and a JDK 21. [Android Studio](https://developer.android.com/studio) installs both, and the scripts use its JDK automatically.

```bash
npm run android:apk   # debug APK → release/android/tally-debug.apk
npm run android:dev   # installs and opens it on a phone connected by USB (USB debugging on)
```

### Install it on a phone

1. Send `release/android/tally-debug.apk` to the phone: by USB, Google Drive, or WhatsApp (send it as a **document**; WhatsApp keeps the `.apk` intact that way).
2. Open the file on the phone. Android asks to allow installing apps from that source (WhatsApp, Files or Drive) once: allow it, then **Install**.
3. Open Tally → **Settings → Cloud sync**, paste the same project URL and publishable key as on the Mac, and sign in with the same account. The phone pulls your habits on the first sync.

A debug APK is fine for your own phones. Android warns that it comes from an unknown developer, and a newer APK installs over the old one only if it's signed with the same key: debug builds made on the same Mac are.

### Signed release APK

For an APK to keep and update for longer, sign it with your own key. The keystore and its passwords never go in the repository (`.gitignore` blocks `*.jks`, `*.keystore` and `keystore.properties`); keep a copy in your password manager, because a lost key means the app can't be updated, only reinstalled.

```bash
# Once: create the key (asks for passwords)
keytool -genkey -v -keystore ~/keys/tally-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias tally

# Each release: build and sign
npx vite build -c vite.android.config.ts && npx cap sync android
JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" npx cap build android \
  --keystorepath ~/keys/tally-release.jks --keystorealias tally --androidreleasetype APK
```

`cap build` asks for the keystore passwords and writes the signed APK under `android/app/build/outputs/apk/release/`.

## Use Tally from Claude (MCP)

Tally ships with a local [MCP](https://modelcontextprotocol.io) server, so Claude can read and log your habits: "how am I doing today?", "log basketball, pickup game", "what's my Anki streak?", "make sweets at most 1 a week".

It runs on your Mac with the installed app's own runtime. Nothing is sent anywhere except to the Claude app you connect it to. It follows the same rules as the app and respects demo mode.

**Claude Code:**

```bash
claude mcp add --scope user tally -e ELECTRON_RUN_AS_NODE=1 -- \
  /Applications/Tally.app/Contents/MacOS/Tally \
  /Applications/Tally.app/Contents/Resources/app.asar/out/main/mcp.js
```

**Claude desktop app:** add this to `~/Library/Application Support/Claude/claude_desktop_config.json` and restart Claude:

```json
{
  "mcpServers": {
    "tally": {
      "command": "/Applications/Tally.app/Contents/MacOS/Tally",
      "args": ["/Applications/Tally.app/Contents/Resources/app.asar/out/main/mcp.js"],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

Tools: `tally_get_day`, `tally_list_habits`, `tally_get_habit_stats`, `tally_get_logs`, `tally_get_missed_twice` (read), `tally_log` (with `effort: full | minimum`), `tally_clear_log` (log a day), `tally_create_habit`, `tally_update_habit`, `tally_archive_habit`, `tally_unarchive_habit` (manage habits), `tally_save_review`, `tally_get_reviews` (weekly reviews), `tally_get_focus`, `tally_set_focus`, `tally_decide_focus` (focus habit), `tally_list_goals`, `tally_create_goal`, `tally_update_goal`, `tally_delete_goal`, `tally_link_habit`, `tally_add_goal_rule`, `tally_remove_goal_rule` (goals), `tally_list_recoveries`, `tally_start_recovery`, `tally_end_recovery` (recovery mode; the stats tools already respect it).

## Development

```bash
npm run dev             # run with hot reload (uses a separate "Tally Dev" data folder)
npm test                # unit and component tests (Vitest + Testing Library)
npm run test:coverage   # tests with coverage; the domain layer must stay at 100%
npm run typecheck       # TypeScript strict
npm run lint            # ESLint (npm run format:check for Prettier)
npm run install:mac     # build and install the app into /Applications
```

CI runs lint, format check, typecheck and tests on every pull request.

### How it's organized

```
src/
  shared/domain/   Pure TypeScript: habit model, day scoring, streaks, stats (no Electron, Node or React)
  shared/api/      The TallyApi contract, input validation, backup format
  shared/sync/     Sync merge rules: last write wins per row, tombstones (pure, fully tested)
  shared/store/    SQLite stores and migrations, async over a small driver so the phone can reuse them
  shared/demo/     Demo data generator
  shared/cloud/    The sync engine (SyncService) and the Supabase client, used by the Mac and the phone
  main/            Electron main process: window, SQLite storage, IPC, backups, demo mode, cloud sync
  preload/         Exposes TallyApi to the UI as window.tally
  renderer/        React UI (talks to the platform only through TallyApi)
  mcp/             MCP server for Claude, built into the app as out/main/mcp.js
  android/         The Android app's TallyApi over the phone's SQLite (Capacitor); android/ at the root is the native project
```

The business logic is pure TypeScript. The React UI depends only on a typed API contract, never on Electron directly. Both can be reused later for a web or mobile version with a different storage backend.

## Tech stack

- [Electron](https://www.electronjs.org) and [electron-vite](https://electron-vite.org), packaged with [electron-builder](https://www.electron.build) for Apple Silicon
- [React](https://react.dev), [React Router](https://reactrouter.com) and TypeScript (strict)
- SQLite through Node's built-in [`node:sqlite`](https://nodejs.org/api/sqlite.html) in the main process (no native modules)
- Optional sync through [Supabase](https://supabase.com) (Postgres with row level security, email and password auth)
- Charts are hand-written SVG, with no chart library
- [Vitest](https://vitest.dev), [Testing Library](https://testing-library.com), ESLint, Prettier and GitHub Actions

## Roadmap

- [x] MVP: Today, Month grid, Habit detail, Manage habits, backups, demo mode ([milestone](https://github.com/deynerhiguera/tally/milestone/1))
- [x] Menu bar icon with today's progress
- [x] Daily reminder notification
- [x] Final app icon ([Post-MVP](https://github.com/deynerhiguera/tally/milestone/2))
- [x] Minimum versions, "never miss twice" and the weekly review
- [x] Focus habit of the month and yearly goal cards
- [x] Cloud sync through your own Supabase project
- [x] Android app (APK) with a phone layout and pull to sync
- [ ] Reminders and backups on Android
- [x] Recovery mode: pause habits or keep them at their minimum while injured or sick

## License

[MIT](LICENSE) © Deyner Higuera
