// @vitest-environment node
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DataSources } from './data-sources'
import { SettingsStore } from './settings-store'

let dir: string
let sources: DataSources
const now = () => new Date(2026, 10, 27, 10, 0)

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tally-sources-'))
  sources = await DataSources.open(dir, new SettingsStore(dir), now)
})
afterEach(async () => {
  await sources.close()
  rmSync(dir, { recursive: true, force: true })
})

async function seedReal() {
  const habit = await sources.real.createHabit({
    name: 'My real habit',
    kind: 'BUILD',
    target: { type: 'DAILY_CHECK' },
    startDate: '2026-11-01',
  })
  await sources.real.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
}

describe('DataSources', () => {
  it('starts on the real data', async () => {
    await seedReal()
    expect(sources.isDemo()).toBe(false)
    expect(sources.active()).toBe(sources.real)
  })

  it('swaps in demo data that ends today', async () => {
    await seedReal()
    await sources.setDemo(true)
    const habits = await sources.active().listHabits()
    expect(habits.map((h) => h.name)).toContain('Anki review')
    expect(habits.map((h) => h.name)).not.toContain('My real habit')
    expect((await sources.active().listLogsInRange('2026-11-27', '2026-11-27')).length).toBeGreaterThan(0)
  })

  it('never changes the real data, even when demo data is edited', async () => {
    await seedReal()
    const before = await sources.real.exportAll()

    await sources.setDemo(true)
    const demo = sources.active()
    const [first] = await demo.listHabits()
    await demo.archiveHabit(first?.id ?? '', '2026-11-27')
    await demo.createHabit({
      name: 'Demo only',
      kind: 'BUILD',
      target: { type: 'DAILY_CHECK' },
      startDate: '2026-11-27',
    })
    await sources.setDemo(false)

    expect(sources.active()).toBe(sources.real)
    expect(await sources.real.exportAll()).toEqual(before)
  })

  it('starts demo mode fresh each time and removes the demo file when turned off', async () => {
    await sources.setDemo(true)
    const demo = sources.active()
    await demo.createHabit({
      name: 'Leftover',
      kind: 'BUILD',
      target: { type: 'DAILY_CHECK' },
      startDate: '2026-11-27',
    })
    await sources.setDemo(false)
    expect(existsSync(join(dir, 'demo.db'))).toBe(false)

    await sources.setDemo(true)
    const names = (await sources.active().listHabits()).map((h) => h.name)
    expect(names).not.toContain('Leftover')
  })

  it('remembers demo mode across restarts', async () => {
    await sources.setDemo(true)
    await sources.close()
    sources = await DataSources.open(dir, new SettingsStore(dir), now)
    expect(sources.isDemo()).toBe(true)

    await sources.setDemo(false)
    await sources.close()
    sources = await DataSources.open(dir, new SettingsStore(dir), now)
    expect(sources.isDemo()).toBe(false)
  })

  it('ignores a broken settings file', async () => {
    await sources.close()
    writeFileSync(join(dir, 'settings.json'), '{ broken')
    sources = await DataSources.open(dir, new SettingsStore(dir), now)
    expect(sources.isDemo()).toBe(false)
  })

  it('blocks actions that must not run on demo data', async () => {
    expect(() => sources.assertNotDemo('export a backup')).not.toThrow()
    await sources.setDemo(true)
    expect(() => sources.assertNotDemo('export a backup')).toThrow('Turn off demo mode to export a backup.')
  })
})
