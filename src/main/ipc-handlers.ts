import { IpcChannel, type AppInfo, type IpcChannelName, type Preferences } from '@shared/api/tally-api'
import {
  parseDate,
  parseHabitInput,
  parseHabitLog,
  parseId,
  parseIdList,
  parseFocusDecisionInput,
  parseGoalInput,
  parseGoalRuleInput,
  parseRecoveryEnd,
  parseRecoveryMode,
  parseRecoveryNote,
  parseRecoveryStart,
  parseWeeklyReview,
} from '@shared/api/parse'
import {
  parseBoolean,
  parseCredentials,
  parseOptionalText,
  parsePreferencesChange,
  parseSyncConfig,
} from '@shared/api/parse'
import type { BackupService } from './backup-service'
import type { DataSources } from './data-sources'
import type { SyncService } from '@shared/cloud/sync-service'

export type IpcHandler = (...args: unknown[]) => unknown

export interface PreferencesService {
  get(): Preferences
  update(change: Partial<Preferences>): Preferences
}

/**
 * Every IPC handler, keyed by channel. Arguments from the renderer are untrusted,
 * so each one is parsed before it reaches the store. Kept free of Electron imports
 * so it can be tested directly.
 */
export interface IpcDeps {
  sources: DataSources
  appInfo: () => AppInfo
  backup: BackupService
  preferences: PreferencesService
  /** Shows the reminder notification now. */
  testReminder: () => void | Promise<void>
  sync: SyncService
}

export function createIpcHandlers({
  sources,
  appInfo,
  backup,
  preferences,
  testReminder,
  sync,
}: IpcDeps): Record<IpcChannelName, IpcHandler> {
  // Resolved on every call, so demo mode switches take effect immediately.
  const store = () => sources.active()
  return {
    [IpcChannel.appGetInfo]: () => appInfo(),
    [IpcChannel.habitsList]: () => store().listHabits(),
    [IpcChannel.habitsCreate]: (input) => store().createHabit(parseHabitInput(input)),
    [IpcChannel.habitsUpdate]: (id, input) => store().updateHabit(parseId(id), parseHabitInput(input)),
    [IpcChannel.habitsArchive]: (id, date) => store().archiveHabit(parseId(id), parseDate(date)),
    [IpcChannel.habitsUnarchive]: (id) => store().unarchiveHabit(parseId(id)),
    [IpcChannel.habitsReorder]: (ids) => store().reorderHabits(parseIdList(ids)),
    [IpcChannel.logsListRange]: (from, to) =>
      store().listLogsInRange(parseDate(from, 'from'), parseDate(to, 'to')),
    [IpcChannel.logsListForHabit]: (habitId) => store().listLogsForHabit(parseId(habitId, 'habitId')),
    [IpcChannel.logsSet]: (log) => store().setLog(parseHabitLog(log)),
    [IpcChannel.preferencesGet]: () => preferences.get(),
    [IpcChannel.preferencesUpdate]: (change) => preferences.update(parsePreferencesChange(change)),
    [IpcChannel.reminderTest]: () => testReminder(),
    [IpcChannel.demoIsEnabled]: () => sources.isDemo(),
    [IpcChannel.demoSetEnabled]: (enabled) => sources.setDemo(parseBoolean(enabled, 'enabled')),
    [IpcChannel.backupExport]: () => {
      sources.assertNotDemo('export a backup')
      return backup.exportToFile()
    },
    [IpcChannel.backupPickImport]: () => {
      sources.assertNotDemo('import a backup')
      return backup.pickImport()
    },
    [IpcChannel.backupConfirmImport]: (token) => {
      sources.assertNotDemo('import a backup')
      return backup.confirmImport(parseId(token, 'token'))
    },
    [IpcChannel.backupCancelImport]: () => backup.cancelImport(),
    [IpcChannel.logsClear]: (habitId, date) => store().clearLog(parseId(habitId, 'habitId'), parseDate(date)),
    [IpcChannel.focusGet]: () => store().getFocus(),
    [IpcChannel.focusSet]: (habitId, startDate) =>
      store().setFocus(parseId(habitId, 'habitId'), parseDate(startDate, 'startDate')),
    [IpcChannel.focusDecide]: (input) => store().decideFocus(parseFocusDecisionInput(input)),
    [IpcChannel.goalsList]: () => store().listGoals(),
    [IpcChannel.goalsCreate]: (input) => store().createGoal(parseGoalInput(input)),
    [IpcChannel.goalsUpdate]: (id, input) => store().updateGoal(parseId(id), parseGoalInput(input)),
    [IpcChannel.goalsDelete]: (id) => store().deleteGoal(parseId(id)),
    [IpcChannel.goalsAddRule]: (goalId, input) =>
      store().addGoalRule(parseId(goalId, 'goalId'), parseGoalRuleInput(input)),
    [IpcChannel.goalsDeleteRule]: (ruleId) => store().deleteGoalRule(parseId(ruleId, 'ruleId')),
    [IpcChannel.reviewsList]: () => store().listReviews(),
    [IpcChannel.reviewsSave]: (review) => store().saveReview(parseWeeklyReview(review)),
    [IpcChannel.recoveryList]: () => store().listRecoveries(),
    [IpcChannel.recoveryStart]: (input) => store().startRecovery(parseRecoveryStart(input)),
    [IpcChannel.recoveryEnd]: (input) => store().endRecovery(parseRecoveryEnd(input)),
    [IpcChannel.recoveryChangeMode]: (periodId, habitId, mode, fromDate) =>
      store().changeRecoveryMode(
        parseId(periodId, 'periodId'),
        parseId(habitId, 'habitId'),
        parseRecoveryMode(mode),
        parseDate(fromDate, 'fromDate'),
      ),
    [IpcChannel.recoveryUpdateNote]: (periodId, note) =>
      store().updateRecoveryNote(parseId(periodId, 'periodId'), parseRecoveryNote(note)),
    [IpcChannel.recoveryDelete]: (periodId) => store().deleteRecovery(parseId(periodId, 'periodId')),
    [IpcChannel.syncStatus]: () => sync.status(),
    [IpcChannel.syncConfigure]: (config) => sync.configure(parseSyncConfig(config)),
    [IpcChannel.syncSignIn]: (email, password) => {
      const credentials = parseCredentials(email, password)
      return sync.signIn(credentials.email, credentials.password)
    },
    [IpcChannel.syncSignOut]: () => sync.signOut(),
    [IpcChannel.syncPreview]: () => sync.previewFirstUpload(),
    [IpcChannel.syncNow]: (confirmation) => sync.syncNow(parseOptionalText(confirmation, 'confirmation')),
  }
}
