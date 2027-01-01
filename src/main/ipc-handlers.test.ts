// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DATA_CHANGING_CHANNELS,
  IpcChannel,
  type IpcChannelName,
  type Preferences,
} from '@shared/api/tally-api'
import { InvalidInputError } from '@shared/api/parse'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, vi } from 'vitest'
import { BackupService } from './backup-service'
import { DataSources } from './data-sources'
import { SettingsStore } from './settings-store'
import { createIpcHandlers, type IpcHandler } from './ipc-handlers'
import { MemoryCloud } from './sync/memory-cloud'
import { SyncService } from '@shared/cloud/sync-service'

let handlers: Record<IpcChannelName, IpcHandler>
/** Async like `ipcMain.handle`: a handler that throws while parsing rejects. */
const call = async (channel: IpcChannelName, ...args: unknown[]) => handlers[channel](...args)

let dir: string
let sources: DataSources
let prefs: Preferences
let testReminder: ReturnType<typeof vi.fn<() => void>>

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tally-ipc-'))
  prefs = { showInMenuBar: true, reminderEnabled: false, reminderTime: '21:00', missAlertEnabled: true }
  const settings = new SettingsStore(dir)
  sources = await DataSources.open(dir, settings)
  const noDialogs = { chooseSavePath: async () => null, chooseOpenPath: async () => null }
  const backup = new BackupService(() => sources.real, noDialogs, join(dir, 'backups'))
  const remote = new MemoryCloud().remote()
  testReminder = vi.fn<() => void>()
  handlers = createIpcHandlers({
    sources,
    appInfo: () => ({ name: 'Tally', version: '0.0.0', platform: 'mac' }),
    backup,
    preferences: {
      get: () => ({ ...prefs }),
      update: (change) => Object.assign(prefs, change),
    },
    testReminder,
    sync: new SyncService({
      store: sources.realSync,
      isDemo: () => sources.isDemo(),
      settings,
      createRemote: () => remote,
      clearSession: () => {
        remote.signedIn = null
      },
      writeBackup: () => backup.writeSafetyCopy('before-first-sync'),
      onChanged: () => undefined,
    }),
  })
})
afterEach(async () => {
  await sources.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('IPC handlers', () => {
  it('has a handler for every channel', async () => {
    expect(Object.keys(handlers).sort()).toEqual(Object.values(IpcChannel).sort())
  })

  it('runs a full habit and log round-trip', async () => {
    const habit = (await call(IpcChannel.habitsCreate, {
      name: 'Rick and Morty',
      kind: 'BREAK',
      target: { type: 'DAILY_LIMIT', max: 1 },
      startDate: '2026-11-01',
    })) as { id: string }

    await call(IpcChannel.logsSet, {
      habitId: habit.id,
      date: '2026-11-27',
      value: { type: 'COUNT', count: 1 },
    })
    expect(await call(IpcChannel.logsListRange, '2026-11-01', '2026-11-30')).toHaveLength(1)

    await call(IpcChannel.logsClear, habit.id, '2026-11-27')
    expect(await call(IpcChannel.logsListForHabit, habit.id)).toEqual([])

    await call(IpcChannel.habitsArchive, habit.id, '2026-11-27')
    await call(IpcChannel.habitsUnarchive, habit.id)
    await call(IpcChannel.habitsReorder, [habit.id])
    await call(IpcChannel.habitsUpdate, habit.id, {
      name: 'Series',
      kind: 'BREAK',
      target: { type: 'DAILY_LIMIT', max: 2 },
      startDate: '2026-11-01',
    })
    expect(await call(IpcChannel.habitsList)).toMatchObject([{ name: 'Series', target: { max: 2 } }])
  })

  it('sets and decides on the focus habit', async () => {
    const habit = (await call(IpcChannel.habitsCreate, {
      name: 'Read',
      kind: 'BUILD',
      target: { type: 'DAILY_CHECK' },
      startDate: '2026-11-01',
    })) as { id: string }
    await call(IpcChannel.focusSet, habit.id, '2026-11-02')
    await call(IpcChannel.focusDecide, { month: '2026-11', decision: 'KEEP', date: '2026-11-30' })
    expect(await call(IpcChannel.focusGet)).toMatchObject({
      current: { habitId: habit.id },
      decisions: [{ decision: 'KEEP' }],
    })
    await expect(call(IpcChannel.focusSet, habit.id, 'soon')).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.focusDecide, { decision: 'KEEP' })).rejects.toThrow(InvalidInputError)
  })

  it('creates, links and deletes goals and rules', async () => {
    const goal = (await call(IpcChannel.goalsCreate, {
      title: 'C1 English',
      difficulty: 'HARD',
      year: 2027,
      funded: true,
    })) as { id: string }
    await call(IpcChannel.goalsUpdate, goal.id, { title: 'C1', difficulty: 'IMPOSSIBLE', year: 2027 })
    const rule = (await call(IpcChannel.goalsAddRule, goal.id, {
      ifText: 'If tired',
      thenText: 'then 5 cards',
    })) as {
      id: string
    }
    expect(await call(IpcChannel.goalsList)).toMatchObject({
      goals: [{ title: 'C1', difficulty: 'IMPOSSIBLE', funded: false }],
      rules: [{ ifText: 'If tired' }],
    })
    await call(IpcChannel.goalsDeleteRule, rule.id)
    await call(IpcChannel.goalsDelete, goal.id)
    expect(await call(IpcChannel.goalsList)).toEqual({ goals: [], rules: [] })
    await expect(call(IpcChannel.goalsCreate, { title: 'x' })).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.goalsAddRule, goal.id, { ifText: 'a' })).rejects.toThrow(InvalidInputError)
  })

  it('saves and lists weekly reviews', async () => {
    const review = { weekStart: '2026-11-23', committed: 'Anki', missedTwice: '', needsChange: '' }
    await call(IpcChannel.reviewsSave, review)
    expect(await call(IpcChannel.reviewsList)).toEqual([review])
    await expect(call(IpcChannel.reviewsSave, { ...review, weekStart: '2026-11-24' })).rejects.toThrow(
      InvalidInputError,
    )
  })

  it('rejects malformed input before it reaches the database', async () => {
    await expect(call(IpcChannel.habitsCreate, { name: '' })).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.logsListRange, 'yesterday', '2026-11-30')).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.habitsArchive, 42, '2026-11-27')).rejects.toThrow(InvalidInputError)
  })

  it('wires the backup channels', async () => {
    expect(await call(IpcChannel.backupExport)).toEqual({ saved: false })
    expect(await call(IpcChannel.backupPickImport)).toBeNull()
    await expect(call(IpcChannel.backupConfirmImport, 'stale-token')).rejects.toThrow('expired')
    await expect(call(IpcChannel.backupConfirmImport, 42)).rejects.toThrow(InvalidInputError)
    expect(await call(IpcChannel.backupCancelImport)).toBeUndefined()
  })

  it('switches demo mode and keeps backups away from demo data', async () => {
    expect(await call(IpcChannel.demoIsEnabled)).toBe(false)
    await call(IpcChannel.demoSetEnabled, true)
    expect(await call(IpcChannel.demoIsEnabled)).toBe(true)
    expect(((await call(IpcChannel.habitsList)) as unknown[]).length).toBeGreaterThan(0)
    await expect(call(IpcChannel.backupExport)).rejects.toThrow('Turn off demo mode')
    await expect(call(IpcChannel.backupPickImport)).rejects.toThrow('Turn off demo mode')
    await expect(call(IpcChannel.backupConfirmImport, 'x')).rejects.toThrow('Turn off demo mode')
    await expect(call(IpcChannel.demoSetEnabled, 'yes')).rejects.toThrow(InvalidInputError)

    await call(IpcChannel.demoSetEnabled, false)
    expect(await call(IpcChannel.habitsList)).toEqual([])
  })

  it('reads and updates preferences', async () => {
    expect(await call(IpcChannel.preferencesGet)).toMatchObject({ showInMenuBar: true })
    expect(await call(IpcChannel.preferencesUpdate, { showInMenuBar: false })).toMatchObject({
      showInMenuBar: false,
    })
    await expect(call(IpcChannel.preferencesUpdate, { volume: 11 })).rejects.toThrow(InvalidInputError)
  })

  it('marks every write channel as data-changing', async () => {
    const writes = Object.values(IpcChannel).filter((c) =>
      /:(create|update|archive|unarchive|reorder|set|clear|decide|delete|add-rule|delete-rule|set-enabled|confirm-import|now|start|end|change-mode)$/.test(
        c,
      ),
    )
    const expected = writes.filter((c) => c !== IpcChannel.preferencesUpdate)
    expect([...DATA_CHANGING_CHANNELS].sort()).toEqual(expected.sort())
  })

  it('parses recovery input before it reaches the store', async () => {
    await expect(call(IpcChannel.recoveryStart, { startDate: 'soon', habits: [] })).rejects.toThrow(
      InvalidInputError,
    )
    await expect(call(IpcChannel.recoveryEnd, { periodId: 'p', resumeDate: '2026-11-27' })).rejects.toThrow(
      InvalidInputError,
    )
    await expect(call(IpcChannel.recoveryChangeMode, 'p', 'h', 'OFF', '2026-11-27')).rejects.toThrow(
      InvalidInputError,
    )
    await expect(call(IpcChannel.recoveryUpdateNote, 'p', 5)).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.recoveryDelete, '')).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.recoveryList)).resolves.toEqual([])
  })

  it('parses sync input before it reaches the sync service', async () => {
    await expect(call(IpcChannel.syncConfigure, { url: 'http://x', anonKey: 'k' })).rejects.toThrow(
      InvalidInputError,
    )
    await expect(
      call(IpcChannel.syncConfigure, {
        url: 'https://abc.supabase.co/',
        anonKey: 'anon-key-for-tests-0123456789',
      }),
    ).resolves.toMatchObject({ url: 'https://abc.supabase.co', email: null })
    await expect(call(IpcChannel.syncSignIn, 'not-an-email', 'secret1')).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.syncSignIn, 'me@example.com', 'secret1')).resolves.toMatchObject({
      email: 'me@example.com',
    })
    await expect(call(IpcChannel.syncNow, 42)).rejects.toThrow(InvalidInputError)
    await expect(call(IpcChannel.syncNow)).resolves.toMatchObject({ error: null })
    await expect(call(IpcChannel.syncPreview)).resolves.toMatchObject({ counts: [] })
    await expect(call(IpcChannel.syncStatus)).resolves.toMatchObject({ available: true })
    await expect(call(IpcChannel.syncSignOut)).resolves.toMatchObject({ email: null })
  })

  it('sends a test reminder', async () => {
    await call(IpcChannel.reminderTest)
    expect(testReminder).toHaveBeenCalledOnce()
  })

  it('returns app info', async () => {
    expect(await call(IpcChannel.appGetInfo)).toEqual({ name: 'Tally', version: '0.0.0', platform: 'mac' })
  })
})
