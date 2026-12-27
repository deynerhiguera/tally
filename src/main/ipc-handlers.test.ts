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
import { SyncService } from './sync/sync-service'

let handlers: Record<IpcChannelName, IpcHandler>
const call = (channel: IpcChannelName, ...args: unknown[]) => handlers[channel](...args)

let dir: string
let sources: DataSources
let prefs: Preferences
let testReminder: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tally-ipc-'))
  prefs = { showInMenuBar: true, reminderEnabled: false, reminderTime: '21:00', missAlertEnabled: true }
  const settings = new SettingsStore(dir)
  sources = new DataSources(dir, settings)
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
      clearSession: () => (remote.signedIn = null),
      writeBackup: () => backup.writeSafetyCopy('before-first-sync'),
      onChanged: () => undefined,
    }),
  })
})
afterEach(() => {
  sources.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('IPC handlers', () => {
  it('has a handler for every channel', () => {
    expect(Object.keys(handlers).sort()).toEqual(Object.values(IpcChannel).sort())
  })

  it('runs a full habit and log round-trip', () => {
    const habit = call(IpcChannel.habitsCreate, {
      name: 'Rick and Morty',
      kind: 'BREAK',
      target: { type: 'DAILY_LIMIT', max: 1 },
      startDate: '2026-11-01',
    }) as { id: string }

    call(IpcChannel.logsSet, { habitId: habit.id, date: '2026-11-27', value: { type: 'COUNT', count: 1 } })
    expect(call(IpcChannel.logsListRange, '2026-11-01', '2026-11-30')).toHaveLength(1)

    call(IpcChannel.logsClear, habit.id, '2026-11-27')
    expect(call(IpcChannel.logsListForHabit, habit.id)).toEqual([])

    call(IpcChannel.habitsArchive, habit.id, '2026-11-27')
    call(IpcChannel.habitsUnarchive, habit.id)
    call(IpcChannel.habitsReorder, [habit.id])
    call(IpcChannel.habitsUpdate, habit.id, {
      name: 'Series',
      kind: 'BREAK',
      target: { type: 'DAILY_LIMIT', max: 2 },
      startDate: '2026-11-01',
    })
    expect(call(IpcChannel.habitsList)).toMatchObject([{ name: 'Series', target: { max: 2 } }])
  })

  it('sets and decides on the focus habit', () => {
    const habit = call(IpcChannel.habitsCreate, {
      name: 'Read',
      kind: 'BUILD',
      target: { type: 'DAILY_CHECK' },
      startDate: '2026-11-01',
    }) as { id: string }
    call(IpcChannel.focusSet, habit.id, '2026-11-02')
    call(IpcChannel.focusDecide, { month: '2026-11', decision: 'KEEP', date: '2026-11-30' })
    expect(call(IpcChannel.focusGet)).toMatchObject({
      current: { habitId: habit.id },
      decisions: [{ decision: 'KEEP' }],
    })
    expect(() => call(IpcChannel.focusSet, habit.id, 'soon')).toThrow(InvalidInputError)
    expect(() => call(IpcChannel.focusDecide, { decision: 'KEEP' })).toThrow(InvalidInputError)
  })

  it('creates, links and deletes goals and rules', () => {
    const goal = call(IpcChannel.goalsCreate, {
      title: 'C1 English',
      difficulty: 'HARD',
      year: 2027,
      funded: true,
    }) as { id: string }
    call(IpcChannel.goalsUpdate, goal.id, { title: 'C1', difficulty: 'IMPOSSIBLE', year: 2027 })
    const rule = call(IpcChannel.goalsAddRule, goal.id, { ifText: 'If tired', thenText: 'then 5 cards' }) as {
      id: string
    }
    expect(call(IpcChannel.goalsList)).toMatchObject({
      goals: [{ title: 'C1', difficulty: 'IMPOSSIBLE', funded: false }],
      rules: [{ ifText: 'If tired' }],
    })
    call(IpcChannel.goalsDeleteRule, rule.id)
    call(IpcChannel.goalsDelete, goal.id)
    expect(call(IpcChannel.goalsList)).toEqual({ goals: [], rules: [] })
    expect(() => call(IpcChannel.goalsCreate, { title: 'x' })).toThrow(InvalidInputError)
    expect(() => call(IpcChannel.goalsAddRule, goal.id, { ifText: 'a' })).toThrow(InvalidInputError)
  })

  it('saves and lists weekly reviews', () => {
    const review = { weekStart: '2026-11-23', committed: 'Anki', missedTwice: '', needsChange: '' }
    call(IpcChannel.reviewsSave, review)
    expect(call(IpcChannel.reviewsList)).toEqual([review])
    expect(() => call(IpcChannel.reviewsSave, { ...review, weekStart: '2026-11-24' })).toThrow(
      InvalidInputError,
    )
  })

  it('rejects malformed input before it reaches the database', () => {
    expect(() => call(IpcChannel.habitsCreate, { name: '' })).toThrow(InvalidInputError)
    expect(() => call(IpcChannel.logsListRange, 'yesterday', '2026-11-30')).toThrow(InvalidInputError)
    expect(() => call(IpcChannel.habitsArchive, 42, '2026-11-27')).toThrow(InvalidInputError)
  })

  it('wires the backup channels', async () => {
    expect(await call(IpcChannel.backupExport)).toEqual({ saved: false })
    expect(await call(IpcChannel.backupPickImport)).toBeNull()
    expect(() => call(IpcChannel.backupConfirmImport, 'stale-token')).toThrow('expired')
    expect(() => call(IpcChannel.backupConfirmImport, 42)).toThrow(InvalidInputError)
    expect(call(IpcChannel.backupCancelImport)).toBeUndefined()
  })

  it('switches demo mode and keeps backups away from demo data', async () => {
    expect(call(IpcChannel.demoIsEnabled)).toBe(false)
    call(IpcChannel.demoSetEnabled, true)
    expect(call(IpcChannel.demoIsEnabled)).toBe(true)
    expect((call(IpcChannel.habitsList) as unknown[]).length).toBeGreaterThan(0)
    expect(() => call(IpcChannel.backupExport)).toThrow('Turn off demo mode')
    expect(() => call(IpcChannel.backupPickImport)).toThrow('Turn off demo mode')
    expect(() => call(IpcChannel.backupConfirmImport, 'x')).toThrow('Turn off demo mode')
    expect(() => call(IpcChannel.demoSetEnabled, 'yes')).toThrow(InvalidInputError)

    call(IpcChannel.demoSetEnabled, false)
    expect(call(IpcChannel.habitsList)).toEqual([])
  })

  it('reads and updates preferences', () => {
    expect(call(IpcChannel.preferencesGet)).toMatchObject({ showInMenuBar: true })
    expect(call(IpcChannel.preferencesUpdate, { showInMenuBar: false })).toMatchObject({
      showInMenuBar: false,
    })
    expect(() => call(IpcChannel.preferencesUpdate, { volume: 11 })).toThrow(InvalidInputError)
  })

  it('marks every write channel as data-changing', () => {
    const writes = Object.values(IpcChannel).filter((c) =>
      /:(create|update|archive|unarchive|reorder|set|clear|decide|delete|add-rule|delete-rule|set-enabled|confirm-import|now)$/.test(
        c,
      ),
    )
    const expected = writes.filter((c) => c !== IpcChannel.preferencesUpdate)
    expect([...DATA_CHANGING_CHANNELS].sort()).toEqual(expected.sort())
  })

  it('parses sync input before it reaches the sync service', async () => {
    expect(() => call(IpcChannel.syncConfigure, { url: 'http://x', anonKey: 'k' })).toThrow(InvalidInputError)
    await expect(
      call(IpcChannel.syncConfigure, {
        url: 'https://abc.supabase.co/',
        anonKey: 'anon-key-for-tests-0123456789',
      }),
    ).resolves.toMatchObject({ url: 'https://abc.supabase.co', email: null })
    expect(() => call(IpcChannel.syncSignIn, 'not-an-email', 'secret1')).toThrow(InvalidInputError)
    await expect(call(IpcChannel.syncSignIn, 'me@example.com', 'secret1')).resolves.toMatchObject({
      email: 'me@example.com',
    })
    expect(() => call(IpcChannel.syncNow, 42)).toThrow(InvalidInputError)
    await expect(call(IpcChannel.syncNow)).resolves.toMatchObject({ error: null })
    await expect(call(IpcChannel.syncPreview)).resolves.toMatchObject({ counts: [] })
    await expect(call(IpcChannel.syncStatus)).resolves.toMatchObject({ available: true })
    await expect(call(IpcChannel.syncSignOut)).resolves.toMatchObject({ email: null })
  })

  it('sends a test reminder', () => {
    call(IpcChannel.reminderTest)
    expect(testReminder).toHaveBeenCalledOnce()
  })

  it('returns app info', () => {
    expect(call(IpcChannel.appGetInfo)).toEqual({ name: 'Tally', version: '0.0.0', platform: 'mac' })
  })
})
