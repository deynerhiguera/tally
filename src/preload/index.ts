import { contextBridge, ipcRenderer } from 'electron'
import { IpcChannel, RendererEvent, type TallyApi } from '@shared/api/tally-api'

// A thin mapping from the TallyApi contract to IPC calls. No logic lives here.
const api: TallyApi = {
  app: {
    getInfo: () => ipcRenderer.invoke(IpcChannel.appGetInfo),
    onNavigate(listener) {
      const handler = (_event: unknown, path: unknown) => {
        if (typeof path === 'string') listener(path)
      }
      ipcRenderer.on(RendererEvent.navigate, handler)
      return () => ipcRenderer.removeListener(RendererEvent.navigate, handler)
    },
  },
  reminder: {
    test: () => ipcRenderer.invoke(IpcChannel.reminderTest),
  },
  habits: {
    list: () => ipcRenderer.invoke(IpcChannel.habitsList),
    create: (input) => ipcRenderer.invoke(IpcChannel.habitsCreate, input),
    update: (id, input) => ipcRenderer.invoke(IpcChannel.habitsUpdate, id, input),
    archive: (id, date) => ipcRenderer.invoke(IpcChannel.habitsArchive, id, date),
    unarchive: (id) => ipcRenderer.invoke(IpcChannel.habitsUnarchive, id),
    reorder: (ids) => ipcRenderer.invoke(IpcChannel.habitsReorder, ids),
  },
  preferences: {
    get: () => ipcRenderer.invoke(IpcChannel.preferencesGet),
    update: (change) => ipcRenderer.invoke(IpcChannel.preferencesUpdate, change),
  },
  demo: {
    isEnabled: () => ipcRenderer.invoke(IpcChannel.demoIsEnabled),
    setEnabled: (enabled) => ipcRenderer.invoke(IpcChannel.demoSetEnabled, enabled),
  },
  backup: {
    export: () => ipcRenderer.invoke(IpcChannel.backupExport),
    pickImport: () => ipcRenderer.invoke(IpcChannel.backupPickImport),
    confirmImport: (token) => ipcRenderer.invoke(IpcChannel.backupConfirmImport, token),
    cancelImport: () => ipcRenderer.invoke(IpcChannel.backupCancelImport),
  },
  sync: {
    status: () => ipcRenderer.invoke(IpcChannel.syncStatus),
    configure: (config) => ipcRenderer.invoke(IpcChannel.syncConfigure, config),
    signIn: (email, password) => ipcRenderer.invoke(IpcChannel.syncSignIn, email, password),
    signOut: () => ipcRenderer.invoke(IpcChannel.syncSignOut),
    previewFirstUpload: () => ipcRenderer.invoke(IpcChannel.syncPreview),
    syncNow: (confirmation) => ipcRenderer.invoke(IpcChannel.syncNow, confirmation),
    onChanged(listener) {
      const handler = (_event: unknown, dataChanged: unknown) => listener(dataChanged === true)
      ipcRenderer.on(RendererEvent.syncChanged, handler)
      return () => ipcRenderer.removeListener(RendererEvent.syncChanged, handler)
    },
  },
  logs: {
    listRange: (from, to) => ipcRenderer.invoke(IpcChannel.logsListRange, from, to),
    listForHabit: (habitId) => ipcRenderer.invoke(IpcChannel.logsListForHabit, habitId),
    set: (log) => ipcRenderer.invoke(IpcChannel.logsSet, log),
    clear: (habitId, date) => ipcRenderer.invoke(IpcChannel.logsClear, habitId, date),
  },
  focus: {
    get: () => ipcRenderer.invoke(IpcChannel.focusGet),
    set: (habitId, startDate) => ipcRenderer.invoke(IpcChannel.focusSet, habitId, startDate),
    decide: (input) => ipcRenderer.invoke(IpcChannel.focusDecide, input),
  },
  goals: {
    list: () => ipcRenderer.invoke(IpcChannel.goalsList),
    create: (input) => ipcRenderer.invoke(IpcChannel.goalsCreate, input),
    update: (id, input) => ipcRenderer.invoke(IpcChannel.goalsUpdate, id, input),
    delete: (id) => ipcRenderer.invoke(IpcChannel.goalsDelete, id),
    addRule: (goalId, input) => ipcRenderer.invoke(IpcChannel.goalsAddRule, goalId, input),
    deleteRule: (ruleId) => ipcRenderer.invoke(IpcChannel.goalsDeleteRule, ruleId),
  },
  reviews: {
    list: () => ipcRenderer.invoke(IpcChannel.reviewsList),
    save: (review) => ipcRenderer.invoke(IpcChannel.reviewsSave, review),
  },
  recovery: {
    list: () => ipcRenderer.invoke(IpcChannel.recoveryList),
    start: (input) => ipcRenderer.invoke(IpcChannel.recoveryStart, input),
    end: (input) => ipcRenderer.invoke(IpcChannel.recoveryEnd, input),
    changeMode: (periodId, habitId, mode, fromDate) =>
      ipcRenderer.invoke(IpcChannel.recoveryChangeMode, periodId, habitId, mode, fromDate),
    updateNote: (periodId, note) => ipcRenderer.invoke(IpcChannel.recoveryUpdateNote, periodId, note),
    delete: (periodId) => ipcRenderer.invoke(IpcChannel.recoveryDelete, periodId),
  },
}

contextBridge.exposeInMainWorld('tally', api)
