// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nodeConnection } from '../main/db/database'
import { SyncService } from '@shared/cloud/sync-service'
import { createAndroidApi, SYNC_AFTER_CHANGE_MS } from './android-api'

// The phone's plugins, replaced by in-memory fakes: SQLite through node:sqlite, preferences in a Map.
const saved = vi.hoisted(() => new Map<string, string>())
vi.mock('./sqlite-connection', () => ({
  openSqliteConnection: async () => {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA foreign_keys = ON')
    return nodeConnection(db)
  },
  deleteSqliteDatabase: async () => undefined,
}))
vi.mock('@capacitor/preferences', () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({ value: saved.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => void saved.set(key, value),
    remove: async ({ key }: { key: string }) => void saved.delete(key),
    keys: async () => ({ keys: [...saved.keys()] }),
  },
}))
const appListeners = vi.hoisted(() => new Map<string, () => void>())
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: async (event: string, listener: () => void) => {
      appListeners.set(event, listener)
      return { remove: async () => void appListeners.delete(event) }
    },
  },
}))
vi.mock('@capacitor/filesystem', () => ({
  Directory: { Data: 'DATA' },
  Encoding: { UTF8: 'utf8' },
  Filesystem: { writeFile: async ({ path }: { path: string }) => ({ uri: `file:///data/${path}` }) },
}))

const anki = {
  name: 'Anki',
  kind: 'BUILD',
  target: { type: 'DAILY_CHECK' },
  startDate: '2026-11-01',
} as const

beforeEach(() => {
  saved.clear()
  appListeners.clear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => vi.useRealTimers())

describe('createAndroidApi', () => {
  it('stores habits and logs in the shared store, with the same input rules as the Mac', async () => {
    const api = await createAndroidApi('1.2.3')
    expect(await api.app.getInfo()).toEqual({ name: 'Tally', version: '1.2.3', platform: 'android' })
    const habit = await api.habits.create(anki)
    await api.logs.set({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    expect(await api.logs.listForHabit(habit.id)).toHaveLength(1)
    await expect(api.habits.create({ ...anki, name: '' })).rejects.toThrow()
    await expect(api.logs.listRange('yesterday' as never, '2026-11-30')).rejects.toThrow()
  })

  it('swaps in demo data without touching the real data, and remembers the choice', async () => {
    const api = await createAndroidApi('1.0.0')
    await api.habits.create(anki)
    await api.demo.setEnabled(true)
    expect(await api.demo.isEnabled()).toBe(true)
    expect((await api.habits.list()).map((habit) => habit.name)).not.toContain('Anki')
    expect(await api.sync.status()).toMatchObject({ available: false })
    expect(JSON.parse(saved.get('settings') ?? '{}')).toMatchObject({ demoMode: true })

    await api.demo.setEnabled(false)
    expect((await api.habits.list()).map((habit) => habit.name)).toEqual(['Anki'])
  })

  it('keeps the sync project and preferences in app preferences', async () => {
    const api = await createAndroidApi('1.0.0')
    const status = await api.sync.configure({
      url: 'https://abc.supabase.co',
      anonKey: 'anon-key-for-tests-0123456789',
    })
    expect(status).toMatchObject({ available: true, url: 'https://abc.supabase.co', email: null })
    await api.preferences.update({ reminderTime: '07:30' })
    expect(JSON.parse(saved.get('settings') ?? '{}')).toMatchObject({
      syncUrl: 'https://abc.supabase.co',
      reminderTime: '07:30',
    })
    await expect(api.sync.syncNow()).rejects.toThrow('Sign in to sync.')
  })

  it('syncs on its own when the app comes back and shortly after a burst of changes', async () => {
    const api = await createAndroidApi('1.0.0')
    const syncNow = vi.spyOn(SyncService.prototype, 'syncNow').mockResolvedValue(await api.sync.status())
    vi.advanceTimersByTime(3_000) // the sync on open
    const opened = syncNow.mock.calls.length
    const autoSyncs = () =>
      syncNow.mock.calls.slice(opened).filter(([, options]) => options?.auto === true).length

    appListeners.get('resume')?.()
    expect(autoSyncs()).toBe(1)

    const habit = await api.habits.create(anki)
    await api.logs.set({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    await api.logs.clear(habit.id, '2026-11-20')
    vi.advanceTimersByTime(SYNC_AFTER_CHANGE_MS - 1)
    expect(autoSyncs()).toBe(1)
    vi.advanceTimersByTime(1)
    expect(autoSyncs()).toBe(2)

    await api.habits.list()
    vi.advanceTimersByTime(SYNC_AFTER_CHANGE_MS)
    expect(autoSyncs()).toBe(2)
    syncNow.mockRestore()
  })

  it("says what isn't on Android yet", async () => {
    const api = await createAndroidApi('1.0.0')
    await expect(api.backup.export()).rejects.toThrow("isn't on the Android app yet")
    await expect(api.reminder.test()).rejects.toThrow("isn't on the Android app yet")
  })
})
