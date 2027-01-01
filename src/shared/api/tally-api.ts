import type { BackupSummary } from './backup'
import type { UploadCount } from '../sync/status'
import type { TimeOfDay } from '../domain/time'
import type { HabitRepository } from './habit-repository'

/**
 * The contract between the React UI and the platform it runs on.
 *
 * The Electron preload script implements it and exposes it as `window.tally`.
 * A future web or mobile build only needs another implementation of this interface.
 */
export interface TallyApi extends HabitRepository {
  app: {
    getInfo(): Promise<AppInfo>
    /** Called when the platform asks the UI to show a screen (e.g. a reminder was clicked). Returns an unsubscribe function. */
    onNavigate(listener: (path: string) => void): () => void
  }
  reminder: {
    /** Shows the reminder notification right away, so the user can check it (and grant permission). */
    test(): Promise<void>
  }
  preferences: {
    get(): Promise<Preferences>
    update(change: Partial<Preferences>): Promise<Preferences>
  }
  demo: {
    isEnabled(): Promise<boolean>
    /** Turning it on swaps in fresh example data; the real data is never read or written meanwhile. */
    setEnabled(enabled: boolean): Promise<void>
  }
  backup: {
    /** Asks where to save, then writes a JSON backup of all data. */
    export(): Promise<ExportResult>
    /** Asks for a file and validates it. Nothing changes until `confirmImport`. Null if cancelled. */
    pickImport(): Promise<ImportPreview | null>
    /** Replaces all data with the picked backup, after saving a safety copy of the current data. */
    confirmImport(token: string): Promise<ImportResult>
    cancelImport(): Promise<void>
  }
  /** Cloud sync with Supabase. Local data stays the source of truth; demo data never syncs. */
  sync: {
    status(): Promise<SyncStatus>
    /** Saves the Supabase project URL and anon key (kept in settings, never in the database). */
    configure(config: SyncConfig): Promise<SyncStatus>
    signIn(email: string, password: string): Promise<SyncStatus>
    signOut(): Promise<SyncStatus>
    /** Before the first upload: writes a backup of the local data and counts what will be uploaded. */
    previewFirstUpload(): Promise<FirstUploadPreview>
    /** Pulls, merges and pushes. The first upload needs `confirmation` = FIRST_UPLOAD_CONFIRMATION. */
    syncNow(confirmation?: string): Promise<SyncStatus>
    /**
     * Called after a sync (manual or automatic) changed the status; `dataChanged` is true when it
     * also wrote pulled rows, so screens reload. Returns an unsubscribe function.
     */
    onChanged(listener: (dataChanged: boolean) => void): () => void
  }
}

/** What the first upload asks the user to type, after seeing the dry run. */
export const FIRST_UPLOAD_CONFIRMATION = 'run it'

export interface SyncConfig {
  /** https://<project>.supabase.co */
  url: string
  anonKey: string
}

export interface SyncStatus {
  /** False in demo mode: demo data never syncs. */
  available: boolean
  /** The configured project URL, or null. */
  url: string | null
  /** Signed-in account, or null. */
  email: string | null
  /** ISO time of the last successful sync. */
  lastSyncAt: string | null
  /** Local changes not uploaded yet. */
  pending: number
  /** The first upload of this device's data still needs a dry run and confirmation. */
  needsFirstUpload: boolean
  syncing: boolean
  /** The last sync's error, ready to show. */
  error: string | null
  /** E.g. this device's clock is off. */
  warning: string | null
}

export interface FirstUploadPreview {
  /** Where the backup made before uploading was saved. */
  backupPath: string
  counts: UploadCount[]
}

/** User preferences that are not habit data (kept outside the database). */
export interface Preferences {
  /** Show the Tally icon with today's progress in the macOS menu bar. */
  showInMenuBar: boolean
  /** Send a notification at `reminderTime` when habits are still open that day. */
  reminderEnabled: boolean
  reminderTime: TimeOfDay
  /** Send a "never miss twice" notification at 06:00 for good habits missed yesterday. */
  missAlertEnabled: boolean
}

export type ExportResult = { saved: false } | { saved: true; path: string }

export interface ImportPreview {
  token: string
  fileName: string
  summary: BackupSummary
  /** What will be replaced. */
  current: { habits: number; logs: number; reviews: number; goals: number }
}

export interface ImportResult {
  safetyBackupPath: string
}

export interface AppInfo {
  name: string
  version: string
  platform: 'mac' | 'android' | 'web' | 'other'
}

/** IPC channel names, shared by main and preload so they never drift apart. */
export const IpcChannel = {
  appGetInfo: 'app:get-info',
  habitsList: 'habits:list',
  habitsCreate: 'habits:create',
  habitsUpdate: 'habits:update',
  habitsArchive: 'habits:archive',
  habitsUnarchive: 'habits:unarchive',
  habitsReorder: 'habits:reorder',
  logsListRange: 'logs:list-range',
  logsListForHabit: 'logs:list-for-habit',
  logsSet: 'logs:set',
  logsClear: 'logs:clear',
  focusGet: 'focus:get',
  focusSet: 'focus:set',
  focusDecide: 'focus:decide',
  goalsList: 'goals:list',
  goalsCreate: 'goals:create',
  goalsUpdate: 'goals:update',
  goalsDelete: 'goals:delete',
  goalsAddRule: 'goals:add-rule',
  goalsDeleteRule: 'goals:delete-rule',
  reviewsList: 'reviews:list',
  reviewsSave: 'reviews:save',
  recoveryList: 'recovery:list',
  recoveryStart: 'recovery:start',
  recoveryEnd: 'recovery:end',
  recoveryChangeMode: 'recovery:change-mode',
  recoveryUpdateNote: 'recovery:update-note',
  recoveryDelete: 'recovery:delete',
  preferencesGet: 'preferences:get',
  preferencesUpdate: 'preferences:update',
  demoIsEnabled: 'demo:is-enabled',
  demoSetEnabled: 'demo:set-enabled',
  reminderTest: 'reminder:test',
  backupExport: 'backup:export',
  backupPickImport: 'backup:pick-import',
  backupConfirmImport: 'backup:confirm-import',
  backupCancelImport: 'backup:cancel-import',
  syncStatus: 'sync:status',
  syncConfigure: 'sync:configure',
  syncSignIn: 'sync:sign-in',
  syncSignOut: 'sync:sign-out',
  syncPreview: 'sync:preview',
  syncNow: 'sync:now',
} as const

/** Events sent from the main process to the UI. */
export const RendererEvent = {
  navigate: 'app:navigate',
  /** A sync changed local data or its status: screens reload. */
  syncChanged: 'sync:changed',
} as const

export type IpcChannelName = (typeof IpcChannel)[keyof typeof IpcChannel]

/** Channels that change habit data. The app refreshes anything that shows today's progress after them. */
export const DATA_CHANGING_CHANNELS: ReadonlySet<IpcChannelName> = new Set<IpcChannelName>([
  IpcChannel.habitsCreate,
  IpcChannel.habitsUpdate,
  IpcChannel.habitsArchive,
  IpcChannel.habitsUnarchive,
  IpcChannel.habitsReorder,
  IpcChannel.logsSet,
  IpcChannel.logsClear,
  IpcChannel.focusSet,
  IpcChannel.focusDecide,
  IpcChannel.goalsCreate,
  IpcChannel.goalsUpdate,
  IpcChannel.goalsDelete,
  IpcChannel.goalsAddRule,
  IpcChannel.goalsDeleteRule,
  IpcChannel.recoveryStart,
  IpcChannel.recoveryEnd,
  IpcChannel.recoveryChangeMode,
  IpcChannel.recoveryDelete,
  IpcChannel.demoSetEnabled,
  IpcChannel.backupConfirmImport,
  IpcChannel.syncNow,
])
