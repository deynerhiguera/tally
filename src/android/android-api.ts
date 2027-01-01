import { App } from '@capacitor/app'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Preferences } from '@capacitor/preferences'
import { createBackup } from '@shared/api/backup'
import {
  InvalidInputError,
  parseBoolean,
  parseCredentials,
  parseDate,
  parseFocusDecisionInput,
  parseGoalInput,
  parseGoalRuleInput,
  parseHabitInput,
  parseHabitLog,
  parseId,
  parseIdList,
  parseOptionalText,
  parsePreferencesChange,
  parseRecoveryEnd,
  parseRecoveryMode,
  parseRecoveryNote,
  parseRecoveryStart,
  parseSyncConfig,
  parseWeeklyReview,
} from '@shared/api/parse'
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '@shared/api/settings'
import type { Preferences as TallyPreferences, TallyApi } from '@shared/api/tally-api'
import { createSupabaseRemote, type SessionStorage } from '@shared/cloud/supabase-remote'
import { SyncService } from '@shared/cloud/sync-service'
import { logicalDateOf } from '@shared/domain/date'
import { createDemoData } from '@shared/demo/demo-data'
import { HabitStore } from '@shared/store/habit-store'
import { migrate } from '@shared/store/migrations'
import { createDriver, type SqlDatabase } from '@shared/store/sql-driver'
import { SyncStore } from '@shared/store/sync-store'
import { deleteSqliteDatabase, openSqliteConnection } from './sqlite-connection'

const REAL_DB = 'tally'
const DEMO_DB = 'tally-demo'
const SETTINGS_KEY = 'settings'
const SESSION_PREFIX = 'sync-session:'
const SYNC_START_DELAY_MS = 3_000
const SYNC_INTERVAL_MS = 5 * 60_000
/** A burst of taps (logging several habits) becomes one sync. */
export const SYNC_AFTER_CHANGE_MS = 2_000

async function openStore(name: string): Promise<SqlDatabase> {
  const db = createDriver(await openSqliteConnection(name))
  await migrate(db)
  return db
}

/** Settings in app preferences, read once at start so `get()` can stay synchronous. */
async function loadSettings() {
  const { value } = await Preferences.get({ key: SETTINGS_KEY })
  let current: Settings
  try {
    current = value === null ? { ...DEFAULT_SETTINGS } : parseSettings(JSON.parse(value))
  } catch {
    current = { ...DEFAULT_SETTINGS }
  }
  return {
    get: (): Settings => ({ ...current }),
    update(change: Partial<Settings>): Settings {
      current = { ...current, ...change }
      void Preferences.set({ key: SETTINGS_KEY, value: JSON.stringify(current) })
      return { ...current }
    },
  }
}

/** The Supabase session, in app preferences (private to the app on the phone). */
const sessionStorage: SessionStorage = {
  getItem: async (key) => (await Preferences.get({ key: SESSION_PREFIX + key })).value,
  setItem: (key, value) => Preferences.set({ key: SESSION_PREFIX + key, value }),
  removeItem: (key) => Preferences.remove({ key: SESSION_PREFIX + key }),
  async clear() {
    const { keys } = await Preferences.keys()
    for (const key of keys) if (key.startsWith(SESSION_PREFIX)) await Preferences.remove({ key })
  },
}

const toPreferences = (settings: Settings): TallyPreferences => ({
  showInMenuBar: settings.showInMenuBar,
  reminderEnabled: settings.reminderEnabled,
  reminderTime: settings.reminderTime,
  missAlertEnabled: settings.missAlertEnabled,
})

const notOnAndroid = (what: string) => async (): Promise<never> => {
  throw new InvalidInputError(`${what} isn't on the Android app yet. Use the Mac app for it.`)
}

/**
 * TallyApi on Android: the same shared stores, migrations, parsers and sync engine as the Mac,
 * over the phone's SQLite. Demo mode swaps in a separate database and never syncs; the real
 * data is never read or written while it's on.
 */
export async function createAndroidApi(version: string): Promise<TallyApi> {
  const settings = await loadSettings()
  const realDb = await openStore(REAL_DB)
  const real = new HabitStore(realDb)
  let demo: { db: SqlDatabase; store: HabitStore } | null = null
  let switching: Promise<void> = Promise.resolve()

  const openDemo = async () => {
    await deleteSqliteDatabase(DEMO_DB)
    const db = await openStore(DEMO_DB)
    const store = new HabitStore(db)
    const { habits, logs, ...extras } = createDemoData(logicalDateOf(new Date()))
    await store.replaceAll(habits, logs, extras)
    demo = { db, store }
  }
  const closeDemo = async () => {
    const open = demo
    demo = null
    await open?.db.close()
    await deleteSqliteDatabase(DEMO_DB)
  }
  if (settings.get().demoMode) await openDemo()
  const store = () => demo?.store ?? real

  const listeners = new Set<(dataChanged: boolean) => void>()
  const sync = new SyncService({
    store: new SyncStore(realDb),
    isDemo: () => demo !== null,
    settings,
    createRemote: (config) => createSupabaseRemote(config, sessionStorage),
    clearSession: () => sessionStorage.clear(),
    writeBackup: async () => {
      const { habits, logs, ...extras } = await real.exportAll()
      const stamp = new Date().toISOString().replace(/[:.]/g, '-')
      const { uri } = await Filesystem.writeFile({
        path: `backups/before-first-sync-${stamp}.json`,
        data: `${JSON.stringify(createBackup(habits, logs, new Date(), extras), null, 2)}\n`,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
        recursive: true,
      })
      return uri
    },
    onChanged: (dataChanged) => listeners.forEach((listener) => listener(dataChanged)),
  })
  // Sync on open, every few minutes, when the app comes back to the screen, and shortly after a
  // change. Automatic syncs skip quietly when sync isn't set up or demo mode is on.
  const autoSync = () => void sync.syncNow(undefined, { auto: true })
  setTimeout(autoSync, SYNC_START_DELAY_MS)
  setInterval(autoSync, SYNC_INTERVAL_MS)
  void App.addListener('resume', autoSync)
  let changeTimer: ReturnType<typeof setTimeout> | undefined
  const changed = async <T>(work: Promise<T>): Promise<T> => {
    const result = await work
    clearTimeout(changeTimer)
    changeTimer = setTimeout(autoSync, SYNC_AFTER_CHANGE_MS)
    return result
  }

  // Same parsing as the Mac's IPC handlers, so the rules match on both.
  return {
    app: {
      getInfo: async () => ({ name: 'Tally', version, platform: 'android' }),
      onNavigate: () => () => undefined,
    },
    reminder: { test: notOnAndroid('Reminders') },
    habits: {
      list: () => store().listHabits(),
      create: async (input) => changed(store().createHabit(parseHabitInput(input))),
      update: async (id, input) => changed(store().updateHabit(parseId(id), parseHabitInput(input))),
      archive: async (id, date) => changed(store().archiveHabit(parseId(id), parseDate(date))),
      unarchive: async (id) => changed(store().unarchiveHabit(parseId(id))),
      reorder: async (ids) => changed(store().reorderHabits(parseIdList(ids))),
    },
    logs: {
      listRange: async (from, to) => store().listLogsInRange(parseDate(from, 'from'), parseDate(to, 'to')),
      listForHabit: async (habitId) => store().listLogsForHabit(parseId(habitId, 'habitId')),
      set: async (log) => changed(store().setLog(parseHabitLog(log))),
      clear: async (habitId, date) => changed(store().clearLog(parseId(habitId, 'habitId'), parseDate(date))),
    },
    focus: {
      get: () => store().getFocus(),
      set: async (habitId, startDate) =>
        changed(store().setFocus(parseId(habitId, 'habitId'), parseDate(startDate, 'startDate'))),
      decide: async (input) => changed(store().decideFocus(parseFocusDecisionInput(input))),
    },
    goals: {
      list: () => store().listGoals(),
      create: async (input) => changed(store().createGoal(parseGoalInput(input))),
      update: async (id, input) => changed(store().updateGoal(parseId(id), parseGoalInput(input))),
      delete: async (id) => changed(store().deleteGoal(parseId(id))),
      addRule: async (goalId, input) =>
        changed(store().addGoalRule(parseId(goalId, 'goalId'), parseGoalRuleInput(input))),
      deleteRule: async (ruleId) => changed(store().deleteGoalRule(parseId(ruleId, 'ruleId'))),
    },
    reviews: {
      list: () => store().listReviews(),
      save: async (review) => changed(store().saveReview(parseWeeklyReview(review))),
    },
    recovery: {
      list: () => store().listRecoveries(),
      start: async (input) => changed(store().startRecovery(parseRecoveryStart(input))),
      end: async (input) => changed(store().endRecovery(parseRecoveryEnd(input))),
      changeMode: async (periodId, habitId, mode, fromDate) =>
        changed(
          store().changeRecoveryMode(
            parseId(periodId, 'periodId'),
            parseId(habitId, 'habitId'),
            parseRecoveryMode(mode),
            parseDate(fromDate, 'fromDate'),
          ),
        ),
      updateNote: async (periodId, note) =>
        changed(store().updateRecoveryNote(parseId(periodId, 'periodId'), parseRecoveryNote(note))),
      delete: async (periodId) => changed(store().deleteRecovery(parseId(periodId, 'periodId'))),
    },
    preferences: {
      get: async () => toPreferences(settings.get()),
      update: async (change) => toPreferences(settings.update(parsePreferencesChange(change))),
    },
    demo: {
      isEnabled: async () => demo !== null,
      setEnabled: (enabled) => {
        const value = parseBoolean(enabled, 'enabled')
        const next = switching.then(async () => {
          if (value === (demo !== null)) return
          if (value) await openDemo()
          else await closeDemo()
          settings.update({ demoMode: value })
        })
        switching = next.catch(() => undefined)
        return next
      },
    },
    backup: {
      export: notOnAndroid('Exporting a backup'),
      pickImport: notOnAndroid('Importing a backup'),
      confirmImport: notOnAndroid('Importing a backup'),
      cancelImport: async () => undefined,
    },
    sync: {
      status: () => sync.status(),
      configure: async (config) => sync.configure(parseSyncConfig(config)),
      signIn: async (email, password) => {
        const credentials = parseCredentials(email, password)
        return sync.signIn(credentials.email, credentials.password)
      },
      signOut: () => sync.signOut(),
      previewFirstUpload: () => sync.previewFirstUpload(),
      syncNow: async (confirmation) => sync.syncNow(parseOptionalText(confirmation, 'confirmation')),
      onChanged(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    },
  }
}
