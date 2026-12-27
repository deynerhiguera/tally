import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Notification, safeStorage, shell } from 'electron'
import {
  DATA_CHANGING_CHANNELS,
  RendererEvent,
  type IpcChannelName,
  type Preferences,
} from '@shared/api/tally-api'
import {
  addDays,
  logicalDateOf,
  parseIsoDate,
  toIsoDate,
  weekStartOf,
  type IsoDate,
} from '@shared/domain/date'
import { BackupService, type FileDialogs } from './backup-service'
import { DataSources } from './data-sources'
import { SettingsStore, type Settings } from './settings-store'
import { createIpcHandlers, type IpcDeps, type PreferencesService } from './ipc-handlers'
import { isReminderDue, reminderMessage } from './reminder'
import {
  MISS_ALERT_CATCH_UP_MINUTES,
  MISS_ALERT_LOG_DAYS,
  MISS_ALERT_TIME,
  missAlertMessage,
} from './miss-alert'
import { TrayController } from './tray'
import { EncryptedFileStorage } from './sync/session-storage'
import { SyncService } from '@shared/cloud/sync-service'
import { createSupabaseRemote } from '@shared/cloud/supabase-remote'
import { buildTraySummary } from './tray-summary'

let mainWindow: BrowserWindow | null = null
let tray: TrayController | null = null
let minuteTimer: NodeJS.Timeout | null = null
let syncTimer: NodeJS.Timeout | null = null

/** Automatic sync: shortly after start, then every few minutes (manual Sync now any time). */
const SYNC_START_DELAY_MS = 5_000
const SYNC_INTERVAL_MS = 5 * 60_000
// Shown notifications are kept referenced until clicked or closed, or they can be garbage-collected.
const shownNotifications = new Set<Notification>()
let reminderSentOn: IsoDate | null = null
let missAlertSentOn: IsoDate | null = null
let sources: DataSources | null = null

// `npm run dev` gets its own data folder, so development never touches the data of the
// installed app (~/Library/Application Support/Tally). Must run before the single-instance lock.
if (!app.isPackaged) app.setPath('userData', join(app.getPath('appData'), 'Tally Dev'))

// Single instance: a second launch focuses the window that is already open.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // A second launch (Spotlight, Dock, Launchpad) brings the existing window back, reopening it if closed.
  app.on('second-instance', () => openWindow())

  void app.whenReady().then(async () => {
    const userData = app.getPath('userData')
    const settings = new SettingsStore(userData)
    const opened = await DataSources.open(userData, settings)
    sources = opened

    const menuBar = createTray(opened)
    tray = menuBar
    menuBar.setVisible(settings.get().showInMenuBar)
    // Every minute: refresh the menu bar when the habit day rolls over at 04:00, and send the
    // daily reminder and the morning "never miss twice" alert when they are due (this also
    // catches up after the Mac wakes from sleep).
    let lastDay = logicalDateOf(new Date())
    minuteTimer = setInterval(() => {
      const now = new Date()
      const day = logicalDateOf(now)
      if (day !== lastDay) {
        lastDay = day
        menuBar.refresh()
      }
      const { reminderEnabled, reminderTime } = settings.get()
      if (isReminderDue(now, { enabled: reminderEnabled, time: reminderTime, lastSentOn: reminderSentOn })) {
        reminderSentOn = toIsoDate(now)
        void todaySummary(opened).then(({ open }) => {
          const message = reminderMessage(open)
          if (message) showReminder(message)
        })
      }
      const missAlert = {
        enabled: settings.get().missAlertEnabled,
        time: MISS_ALERT_TIME,
        lastSentOn: missAlertSentOn,
      }
      if (isReminderDue(now, missAlert, MISS_ALERT_CATCH_UP_MINUTES)) {
        missAlertSentOn = toIsoDate(now)
        void morningMissAlert(opened).then((message) => {
          if (message) showReminder(message)
        })
      }
    }, 60_000)

    const preferences: PreferencesService = {
      get: () => toPreferences(settings.get()),
      update(change) {
        const next = settings.update(change)
        menuBar.setVisible(next.showInMenuBar)
        return toPreferences(next)
      },
    }
    const backup = new BackupService(() => opened.real, fileDialogs, join(userData, 'backups'))
    // The Supabase session lives in an encrypted file (Keychain key), never in settings.json.
    const session = new EncryptedFileStorage(join(userData, 'sync-session.bin'), {
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (data) => safeStorage.decryptString(data),
    })
    const sync = new SyncService({
      store: opened.realSync,
      isDemo: () => opened.isDemo(),
      settings,
      createRemote: (config) => createSupabaseRemote(config, session),
      clearSession: () => session.clear(),
      writeBackup: () => backup.writeSafetyCopy('before-first-sync'),
      onChanged: (dataChanged) => {
        if (dataChanged) menuBar.refresh()
        for (const window of BrowserWindow.getAllWindows()) {
          window.webContents.send(RendererEvent.syncChanged, dataChanged)
        }
      },
    })
    const autoSync = () => void sync.syncNow(undefined, { auto: true })
    setTimeout(autoSync, SYNC_START_DELAY_MS)
    syncTimer = setInterval(autoSync, SYNC_INTERVAL_MS)

    registerIpcHandlers(
      {
        sources: opened,
        appInfo: () => ({
          name: app.getName(),
          version: app.getVersion(),
          platform: process.platform === 'darwin' ? 'mac' : 'other',
        }),
        backup,
        preferences,
        sync,
        testReminder: async () => {
          const { open } = await todaySummary(opened)
          showReminder(reminderMessage(open) ?? 'Everything is logged today. Nice work!')
        },
      },
      () => menuBar.refresh(),
    )
    mainWindow = createWindow()

    // macOS: clicking the Dock icon with no windows open recreates one.
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
    })
  })

  app.on('will-quit', () => {
    if (minuteTimer) clearInterval(minuteTimer)
    if (syncTimer) clearInterval(syncTimer)
    tray?.setVisible(false)
    void sources?.close()
    sources = null
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}

function createWindow(route = '/'): BrowserWindow {
  const window = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'Tally',
    titleBarStyle: 'hiddenInset',
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })

  window.once('ready-to-show', () => window.show())
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })

  // Links open in the default browser, never inside the app.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => event.preventDefault())

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devServerUrl) {
    void window.loadURL(`${devServerUrl}#${route}`)
  } else {
    void window.loadFile(join(import.meta.dirname, '../renderer/index.html'), { hash: route })
  }

  return window
}

const BACKUP_FILTERS = [{ name: 'Tally backup', extensions: ['json'] }]

const fileDialogs: FileDialogs = {
  async chooseSavePath(defaultName) {
    const options = { defaultPath: join(app.getPath('documents'), defaultName), filters: BACKUP_FILTERS }
    const result = mainWindow
      ? await dialog.showSaveDialog(mainWindow, options)
      : await dialog.showSaveDialog(options)
    return result.canceled || !result.filePath ? null : result.filePath
  },
  async chooseOpenPath() {
    const options = { filters: BACKUP_FILTERS, properties: ['openFile' as const] }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? null : (result.filePaths[0] ?? null)
  },
}

function toPreferences(settings: Settings): Preferences {
  const { showInMenuBar, reminderEnabled, reminderTime, missAlertEnabled } = settings
  return { showInMenuBar, reminderEnabled, reminderTime, missAlertEnabled }
}

/**
 * Shows the main window, creating it again if it was closed (macOS keeps the app running).
 * With a `route`, the window opens on that screen.
 */
function openWindow(route?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = createWindow(route)
  } else if (route) {
    mainWindow.webContents.send(RendererEvent.navigate, route)
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  app.focus({ steal: true })
}

async function todaySummary(dataSources: DataSources) {
  const store = dataSources.active()
  const today = logicalDateOf(new Date())
  const logs = await store.listLogsInRange(weekStartOf(today), today)
  return buildTraySummary(await store.listHabits(), logs, today)
}

async function morningMissAlert(dataSources: DataSources): Promise<string | null> {
  const store = dataSources.active()
  const today = logicalDateOf(new Date())
  const logs = await store.listLogsInRange(addDays(today, -MISS_ALERT_LOG_DAYS), today)
  return missAlertMessage(await store.listHabits(), logs, today)
}

function showReminder(body: string): void {
  if (!Notification.isSupported()) return
  const notification = new Notification({ title: 'Tally', body })
  notification.on('click', () => {
    shownNotifications.delete(notification)
    openWindow('/')
  })
  notification.on('close', () => shownNotifications.delete(notification))
  shownNotifications.add(notification)
  notification.show()
}

function createTray(dataSources: DataSources): TrayController {
  const dayFormat = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' })
  return new TrayController({
    iconPath: join(app.getAppPath(), 'resources', 'trayTemplate.png'),
    summary: () => todaySummary(dataSources),
    dateLabel: () => dayFormat.format(parseIsoDate(logicalDateOf(new Date()))),
    openWindow: () => openWindow(),
    quit: () => app.quit(),
  })
}

function registerIpcHandlers(deps: IpcDeps, onDataChanged: () => void): void {
  const handlers = createIpcHandlers(deps)
  for (const [channel, handler] of Object.entries(handlers)) {
    const changesData = DATA_CHANGING_CHANNELS.has(channel as IpcChannelName)
    ipcMain.handle(channel, async (_event, ...args: unknown[]) => {
      const result = await handler(...args)
      if (changesData) onDataChanged()
      return result
    })
  }
}
