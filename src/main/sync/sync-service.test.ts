// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { FIRST_UPLOAD_CONFIRMATION } from '@shared/api/tally-api'
import type { Habit } from '@shared/domain/habit'
import { BackupService } from '../backup-service'
import { DataSources } from '../data-sources'
import { SettingsStore } from '../settings-store'
import { MemoryCloud } from './memory-cloud'
import { SyncService } from '@shared/cloud/sync-service'

const dirs: string[] = []
const opened: DataSources[] = []
afterEach(async () => {
  for (const sources of opened.splice(0)) await sources.close()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** One device (the Mac or the phone) with its own database, synced through `cloud`. */
async function device(cloud: MemoryCloud, now: () => Date = () => new Date()) {
  const dir = mkdtempSync(join(tmpdir(), 'tally-sync-'))
  dirs.push(dir)
  const settings = new SettingsStore(dir)
  settings.update({ syncUrl: 'https://test.supabase.co', syncAnonKey: 'anon-key-for-tests-0123456789' })
  const sources = await DataSources.open(dir, settings, now)
  opened.push(sources)
  const backup = new BackupService(
    () => sources.real,
    { chooseSavePath: async () => null, chooseOpenPath: async () => null },
    join(dir, 'backups'),
  )
  const remote = cloud.remote()
  const onChanged = vi.fn()
  const sync = new SyncService({
    store: sources.realSync,
    isDemo: () => sources.isDemo(),
    settings,
    createRemote: () => remote,
    clearSession: () => {
      remote.signedIn = null
    },
    writeBackup: () => backup.writeSafetyCopy('before-first-sync'),
    onChanged,
    now,
  })
  return { dir, sources, store: sources.real, sync, remote, onChanged, settings }
}

const ballHabit = {
  name: 'Basketball',
  kind: 'BUILD',
  target: { type: 'WEEKLY_GOAL', min: 3 },
  startDate: '2026-11-27',
} as const

type Device = Awaited<ReturnType<typeof device>>

async function firstUpload(mac: Device) {
  await mac.sync.signIn('me@example.com', 'secret1')
  await mac.sync.previewFirstUpload()
  return mac.sync.syncNow(FIRST_UPLOAD_CONFIRMATION)
}

describe('first upload', () => {
  it('needs a dry run with a backup and the confirmation before uploading anything', async () => {
    const cloud = new MemoryCloud()
    const mac = await device(cloud)
    const ball = await mac.store.createHabit(ballHabit)
    await mac.store.setLog({ habitId: ball.id, date: '2026-12-10', value: { type: 'COUNT', count: 1 } })
    await mac.sync.signIn('me@example.com', 'secret1')

    expect(await mac.sync.status()).toMatchObject({
      email: 'me@example.com',
      needsFirstUpload: true,
      pending: 2,
    })
    await expect(mac.sync.syncNow()).rejects.toThrow(/dry run/)
    await expect(mac.sync.syncNow(FIRST_UPLOAD_CONFIRMATION)).rejects.toThrow(/dry run/)
    expect(cloud.rows.size).toBe(0)

    const preview = await mac.sync.previewFirstUpload()
    expect(preview.counts).toEqual([
      { kind: 'habit', label: 'Habits', rows: 1, deleted: 0 },
      { kind: 'log', label: 'Logs', rows: 1, deleted: 0 },
    ])
    expect(preview.backupPath).toMatch(/before-first-sync-.*\.json$/)
    expect(JSON.parse(readFileSync(preview.backupPath, 'utf8'))).toMatchObject({
      app: 'tally',
      habits: [{ name: 'Basketball' }],
    })
    await expect(mac.sync.syncNow('yes')).rejects.toThrow(/run it/)
    expect(cloud.rows.size).toBe(0)

    const status = await mac.sync.syncNow(FIRST_UPLOAD_CONFIRMATION)
    expect(status).toMatchObject({ needsFirstUpload: false, pending: 0, error: null })
    expect(status.lastSyncAt).not.toBeNull()
    expect(cloud.rows.size).toBe(2)
    // Later syncs need no confirmation.
    await mac.store.setLog({ habitId: ball.id, date: '2026-12-11', value: { type: 'COUNT', count: 1 } })
    await mac.sync.syncNow()
    expect(cloud.rows.size).toBe(3)
  })

  it('lets a device with nothing to upload just pull', async () => {
    const cloud = new MemoryCloud()
    const phone = await device(cloud)
    await phone.sync.signIn('me@example.com', 'secret1')
    expect(await phone.sync.status()).toMatchObject({ needsFirstUpload: false, pending: 0 })
    await expect(phone.sync.syncNow()).resolves.toMatchObject({ error: null })
  })
})

describe('two devices', () => {
  async function pair() {
    const cloud = new MemoryCloud()
    const mac = await device(cloud)
    const ball = await mac.store.createHabit(ballHabit)
    await firstUpload(mac)
    const phone = await device(cloud)
    await phone.sync.signIn('me@example.com', 'secret1')
    await phone.sync.syncNow()
    return { cloud, mac, phone, ball }
  }

  it('brings the Mac habits to a new phone', async () => {
    const { phone, ball } = await pair()
    expect(await phone.store.listHabits()).toEqual([
      expect.objectContaining({ id: ball.id, name: 'Basketball' }),
    ])
    expect(phone.onChanged).toHaveBeenLastCalledWith(true)
  })

  it('brings a recovery period started on the Mac to the phone, and a return back to the Mac', async () => {
    const { mac, phone, ball } = await pair()
    const period = await mac.store.startRecovery({
      startDate: '2026-12-29',
      note: 'Hospital',
      habits: [{ habitId: ball.id, mode: 'PAUSED' }],
    })
    await mac.sync.syncNow()
    await phone.sync.syncNow()
    expect(await phone.store.listRecoveries()).toEqual([period])
    expect((await phone.store.getHabit(ball.id)).recovery).toEqual([
      { periodId: period.id, mode: 'PAUSED', startDate: '2026-12-29' },
    ])

    await phone.store.endRecovery({
      periodId: period.id,
      resumeDate: '2027-01-10',
      habitIds: [ball.id],
      minimumFirstWeek: false,
    })
    await phone.sync.syncNow()
    await mac.sync.syncNow()
    expect((await mac.store.getHabit(ball.id)).recovery).toEqual([
      { periodId: period.id, mode: 'PAUSED', startDate: '2026-12-29', endDate: '2027-01-09' },
    ])
  })

  it('moves a phone log to the Mac, and a Mac log to the phone', async () => {
    const { mac, phone, ball } = await pair()
    await phone.store.setLog({ habitId: ball.id, date: '2026-12-10', value: { type: 'COUNT', count: 1 } })
    await phone.sync.syncNow()
    await mac.sync.syncNow()
    expect(await mac.store.listLogsForHabit(ball.id)).toEqual([
      { habitId: ball.id, date: '2026-12-10', value: { type: 'COUNT', count: 1 } },
    ])

    await mac.store.setLog({ habitId: ball.id, date: '2026-12-11', value: { type: 'COUNT', count: 2 } })
    await mac.sync.syncNow()
    await phone.sync.syncNow()
    expect((await phone.store.listLogsForHabit(ball.id)).map((log) => log.date)).toEqual([
      '2026-12-10',
      '2026-12-11',
    ])
  })

  it('keeps the newest edit when both devices change the same log offline', async () => {
    const { mac, phone, ball } = await pair()
    const date = '2026-12-12'
    await mac.store.setLog({ habitId: ball.id, date, value: { type: 'COUNT', count: 1 } })
    await sleep(5)
    await phone.store.setLog({
      habitId: ball.id,
      date,
      value: { type: 'COUNT', count: 3, note: 'Phone, later' },
    })
    // The later edit syncs first, the older one after: the newest still wins on both.
    await phone.sync.syncNow()
    await mac.sync.syncNow()
    await phone.sync.syncNow()
    for (const side of [mac, phone]) {
      expect(await side.store.listLogsForHabit(ball.id)).toEqual([
        { habitId: ball.id, date, value: { type: 'COUNT', count: 3, note: 'Phone, later' } },
      ])
    }
  })

  it('keeps deleted rows deleted on every device', async () => {
    const { mac, phone, ball } = await pair()
    const goal = await mac.store.createGoal({
      title: 'Dunk',
      difficulty: 'HARD',
      why: 'Fun',
      feeling: 'Free',
      year: 2027,
      funded: true,
    })
    await mac.store.setLog({ habitId: ball.id, date: '2026-12-13', value: { type: 'COUNT', count: 1 } })
    await mac.sync.syncNow()
    await phone.sync.syncNow()
    expect((await phone.store.listGoals()).goals).toHaveLength(1)

    await phone.store.deleteGoal(goal.id)
    await phone.store.clearLog(ball.id, '2026-12-13')
    await phone.sync.syncNow()
    await mac.sync.syncNow()
    expect((await mac.store.listGoals()).goals).toEqual([])
    expect(await mac.store.listLogsForHabit(ball.id)).toEqual([])
    // Syncing again doesn't bring them back.
    await mac.sync.syncNow()
    await phone.sync.syncNow()
    expect((await phone.store.listGoals()).goals).toEqual([])
  })

  it('keeps a habit removed by an import removed on the other device', async () => {
    const { mac, phone, ball } = await pair()
    const keep = await phone.store.createHabit({ ...ballHabit, name: 'Gym' })
    await phone.sync.syncNow()
    await mac.sync.syncNow()
    expect(await mac.store.listHabits()).toHaveLength(2)

    // Importing a backup without Basketball removes it on the Mac (a tombstone).
    await mac.store.replaceAll([await mac.store.getHabit(keep.id)], [])
    await mac.sync.syncNow()
    await phone.sync.syncNow()
    expect((await phone.store.listHabits()).map((habit: Habit) => habit.id)).toEqual([keep.id])
    await expect(phone.store.getHabit(ball.id)).rejects.toThrow(/does not exist/)
  })

  it('keeps a single focus habit when both devices pick one offline', async () => {
    const { mac, phone, ball } = await pair()
    const gym = await mac.store.createHabit({ ...ballHabit, name: 'Gym' })
    await mac.sync.syncNow()
    await phone.sync.syncNow()

    await mac.store.setFocus(ball.id, '2026-12-01')
    await sleep(5)
    await phone.store.setFocus(gym.id, '2026-12-15')
    await mac.sync.syncNow()
    await phone.sync.syncNow()
    await mac.sync.syncNow()
    for (const side of [mac, phone]) {
      const focus = await side.store.getFocus()
      expect(focus.current).toMatchObject({ habitId: gym.id, startDate: '2026-12-15' })
      expect(focus.periods).toEqual([
        expect.objectContaining({ habitId: gym.id }),
        expect.objectContaining({ habitId: ball.id, endDate: '2026-12-15' }),
      ])
    }
  })
})

describe('safety', () => {
  it('never syncs demo data', async () => {
    const cloud = new MemoryCloud()
    const mac = await device(cloud)
    await mac.store.createHabit(ballHabit)
    await firstUpload(mac)
    const uploaded = cloud.rows.size

    await mac.sources.setDemo(true)
    expect(await mac.sync.status()).toMatchObject({ available: false, pending: 0, email: null })
    await expect(mac.sync.syncNow()).rejects.toThrow(/demo mode/)
    await expect(mac.sync.previewFirstUpload()).rejects.toThrow(/demo mode/)
    await expect(mac.sync.syncNow(undefined, { auto: true })).resolves.toMatchObject({ available: false })
    expect(cloud.rows.size).toBe(uploaded)
    expect(existsSync(join(mac.dir, 'demo.db'))).toBe(true)
  })

  it('skips an automatic sync quietly when signed out or not set up', async () => {
    const mac = await device(new MemoryCloud())
    await expect(mac.sync.syncNow(undefined, { auto: true })).resolves.toMatchObject({ email: null })
    await expect(mac.sync.syncNow()).rejects.toThrow(/Sign in/)
    mac.settings.update({ syncUrl: '', syncAnonKey: '' })
    await expect(mac.sync.syncNow()).rejects.toThrow(/Supabase project/)
    await expect(mac.sync.previewFirstUpload()).rejects.toThrow(/Sign in/)
  })

  it('reports errors in plain words and keeps local data', async () => {
    const cloud = new MemoryCloud()
    const mac = await device(cloud)
    await mac.store.createHabit(ballHabit)
    await expect(mac.sync.signIn('me@example.com', 'wrong-password')).rejects.toThrow(
      'Wrong email or password.',
    )
    await firstUpload(mac)
    await mac.store.createHabit({ ...ballHabit, name: 'Gym' })

    cloud.failNext = new Error('TypeError: fetch failed')
    await expect(mac.sync.syncNow()).rejects.toThrow(/internet connection/)
    expect(await mac.sync.status()).toMatchObject({ pending: 1, error: expect.stringMatching(/internet/) })

    cloud.failNext = new Error('fetch failed')
    await expect(mac.sync.syncNow(undefined, { auto: true })).resolves.toMatchObject({
      error: expect.any(String),
    })
    await expect(mac.sync.syncNow()).resolves.toMatchObject({ pending: 0, error: null })
  })

  it('warns when the device clock is off', async () => {
    const mac = await device(new MemoryCloud(), () => new Date('2026-12-26T12:20:00.000Z'))
    await mac.sync.signIn('me@example.com', 'secret1')
    expect((await mac.sync.syncNow()).warning).toMatch(/minutes ahead of the server/)
  })

  it('runs one sync at a time', async () => {
    const mac = await device(new MemoryCloud())
    await mac.sync.signIn('me@example.com', 'secret1')
    const [a, b] = [mac.sync.syncNow(), mac.sync.syncNow()]
    expect(await a).toEqual(await b)
  })

  it('starts over with another project or account', async () => {
    const cloud = new MemoryCloud()
    const mac = await device(cloud)
    await mac.store.createHabit(ballHabit)
    await firstUpload(mac)
    await mac.sync.configure({ url: 'https://test.supabase.co', anonKey: 'anon-key-for-tests-0123456789' })
    expect(await mac.sync.status()).toMatchObject({ email: 'me@example.com' })

    await mac.sync.configure({ url: 'https://other.supabase.co', anonKey: 'anon-key-for-tests-0123456789' })
    expect(await mac.sync.status()).toMatchObject({
      url: 'https://other.supabase.co',
      email: null,
      lastSyncAt: null,
    })
    await mac.sync.signOut()
    expect(await mac.sync.status()).toMatchObject({ email: null })
  })
})
