// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import type { HabitInput } from '@shared/api/habit-repository'
import { parseRecoveryEnd, parseRecoveryStart, parseWeeklyReview } from '@shared/api/parse'
import { createBackup, parseBackup } from '@shared/api/backup'
import { HabitStore } from '@shared/store/habit-store'
import { openDatabase } from './database'

const anki: HabitInput = {
  name: 'Anki',
  kind: 'BUILD',
  target: { type: 'DAILY_CHECK' },
  startDate: '2026-11-01',
  minimumVersion: '5 cards',
}
const gym: HabitInput = {
  name: 'Gym',
  kind: 'BUILD',
  target: { type: 'WEEKLY_GOAL', min: 3 },
  startDate: '2026-11-01',
}
const sweets: HabitInput = {
  name: 'Sweets',
  kind: 'BREAK',
  target: { type: 'DAILY_LIMIT', max: 1 },
  startDate: '2026-11-01',
}

let store: HabitStore

beforeEach(async () => {
  store = new HabitStore(await openDatabase(':memory:'), () => new Date('2026-12-29T10:00:00Z'))
})

const start = (value: unknown) => store.startRecovery(parseRecoveryStart(value))

describe('starting a recovery period', () => {
  it('pauses or keeps each habit at its minimum, and the habits carry their spans', async () => {
    const a = await store.createHabit(anki)
    const g = await store.createHabit(gym)
    const s = await store.createHabit(sweets)
    const period = await start({
      startDate: '2026-12-29',
      note: 'Hospital',
      habits: [{ habitId: a.id, mode: 'MINIMUM' }, { habitId: g.id }],
    })
    expect(period).toMatchObject({ startDate: '2026-12-29', note: 'Hospital' })
    expect(period.spans.map((span) => [span.habitId, span.mode, span.endDate])).toEqual([
      [a.id, 'MINIMUM', undefined],
      [g.id, 'PAUSED', undefined],
    ])
    const habits = await store.listHabits()
    expect(habits.find((habit) => habit.id === a.id)?.recovery).toEqual([
      { periodId: period.id, mode: 'MINIMUM', startDate: '2026-12-29' },
    ])
    expect(habits.find((habit) => habit.id === s.id)?.recovery).toBeUndefined()
    expect((await store.getHabit(g.id)).recovery).toHaveLength(1)
    expect(await store.listRecoveries()).toEqual([period])
  })

  it('can start in the past and end on a chosen day', async () => {
    const a = await store.createHabit(anki)
    const period = await start({
      startDate: '2026-12-01',
      endDate: '2026-12-05',
      habits: [{ habitId: a.id }],
    })
    expect(period.spans[0]).toMatchObject({ startDate: '2026-12-01', endDate: '2026-12-05' })
  })

  it('refuses Minimum without a minimum version, archived habits and overlapping periods', async () => {
    const a = await store.createHabit(anki)
    const g = await store.createHabit(gym)
    const s = await store.createHabit(sweets)
    await expect(
      start({ startDate: '2026-12-29', habits: [{ habitId: g.id, mode: 'MINIMUM' }] }),
    ).rejects.toThrow('Gym has no minimum version yet. Write one, or keep it paused.')
    await expect(
      start({ startDate: '2026-12-29', habits: [{ habitId: s.id, mode: 'MINIMUM' }] }),
    ).rejects.toThrow("Sweets can't have a minimum version. Keep it paused.")
    await store.archiveHabit(s.id, '2026-12-20')
    await expect(start({ startDate: '2026-12-29', habits: [{ habitId: s.id }] })).rejects.toThrow(
      'Sweets is archived. Bring it back first, or leave it out.',
    )
    await start({ startDate: '2026-12-01', endDate: '2026-12-05', habits: [{ habitId: a.id }] })
    await expect(start({ startDate: '2026-12-04', habits: [{ habitId: g.id }] })).rejects.toThrow(
      'This overlaps the recovery period from 2026-12-01 to 2026-12-05.',
    )
    await start({ startDate: '2026-12-29', habits: [{ habitId: a.id }] })
    await expect(start({ startDate: '2027-01-10', habits: [{ habitId: g.id }] })).rejects.toThrow(
      'A recovery period is already open since 2026-12-29.',
    )
    expect(await store.listRecoveries()).toHaveLength(2)
  })

  it('accepts a habit that starts after the period, or that was archived later', async () => {
    const later = await store.createHabit({ ...gym, startDate: '2027-01-05' })
    const s = await store.createHabit(sweets)
    await store.archiveHabit(s.id, '2027-01-02')
    const period = await start({
      startDate: '2026-12-29',
      habits: [{ habitId: later.id }, { habitId: s.id }],
    })
    expect(period.spans).toHaveLength(2)
  })
})

describe('bringing habits back', () => {
  it('returns only the chosen habits; the others stay in recovery', async () => {
    const a = await store.createHabit(anki)
    const g = await store.createHabit(gym)
    const period = await start({ startDate: '2026-12-29', habits: [{ habitId: a.id }, { habitId: g.id }] })
    const after = await store.endRecovery(
      parseRecoveryEnd({ periodId: period.id, resumeDate: '2027-01-10', habitIds: [g.id] }),
    )
    expect(after.spans.map((span) => [span.habitId, span.endDate])).toEqual([
      [a.id, undefined],
      [g.id, '2027-01-09'],
    ])
  })

  it('can bring habits back at their minimum version for a first week', async () => {
    const a = await store.createHabit(anki)
    const g = await store.createHabit(gym)
    const period = await start({ startDate: '2026-12-29', habits: [{ habitId: a.id }, { habitId: g.id }] })
    const after = await store.endRecovery(
      parseRecoveryEnd({
        periodId: period.id,
        resumeDate: '2027-01-10',
        habitIds: [a.id, g.id],
        minimumFirstWeek: true,
      }),
    )
    // Gym has no minimum version: it simply returns in full.
    expect(after.spans.map((span) => [span.habitId, span.mode, span.startDate, span.endDate])).toEqual([
      [a.id, 'PAUSED', '2026-12-29', '2027-01-09'],
      [g.id, 'PAUSED', '2026-12-29', '2027-01-09'],
      [a.id, 'MINIMUM', '2027-01-10', '2027-01-16'],
    ])
  })

  it('refuses habits that are not in the period or already back, and a return before the start', async () => {
    const a = await store.createHabit(anki)
    const g = await store.createHabit(gym)
    const period = await start({ startDate: '2026-12-29', habits: [{ habitId: a.id }] })
    const end = (habitIds: string[], resumeDate = '2027-01-10') =>
      store.endRecovery(parseRecoveryEnd({ periodId: period.id, resumeDate, habitIds }))
    await expect(end([g.id])).rejects.toThrow("Gym isn't in this recovery period, or is already back.")
    await expect(end([a.id], '2026-12-29')).rejects.toThrow('Anki can come back from 2026-12-30 on.')
    await end([a.id])
    await expect(end([a.id], '2027-01-12')).rejects.toThrow('already back')
    await expect(
      store.endRecovery(parseRecoveryEnd({ periodId: 'nope', resumeDate: '2027-01-10', habitIds: [a.id] })),
    ).rejects.toThrow('Recovery period nope does not exist.')
  })
})

describe('changing a period', () => {
  it('switches a habit to another mode from a day on', async () => {
    const a = await store.createHabit(anki)
    const g = await store.createHabit(gym)
    const period = await start({ startDate: '2026-12-29', habits: [{ habitId: a.id }, { habitId: g.id }] })
    const switched = await store.changeRecoveryMode(period.id, a.id, 'MINIMUM', '2027-01-03')
    expect(
      switched.spans
        .filter((span) => span.habitId === a.id)
        .map((span) => [span.mode, span.startDate, span.endDate]),
    ).toEqual([
      ['PAUSED', '2026-12-29', '2027-01-02'],
      ['MINIMUM', '2027-01-03', undefined],
    ])
    // From the span's own first day: the mode changes in place.
    const same = await store.changeRecoveryMode(period.id, a.id, 'PAUSED', '2027-01-03')
    expect(same.spans.filter((span) => span.habitId === a.id).at(-1)).toMatchObject({ mode: 'PAUSED' })
    // Already in that mode: nothing changes.
    expect(await store.changeRecoveryMode(period.id, a.id, 'PAUSED', '2027-01-05')).toEqual(same)
    await expect(store.changeRecoveryMode(period.id, g.id, 'MINIMUM', '2027-01-03')).rejects.toThrow(
      'no minimum version',
    )
    await expect(store.changeRecoveryMode(period.id, a.id, 'MINIMUM', '2026-12-01')).rejects.toThrow(
      "Anki isn't in this recovery period on 2026-12-01.",
    )
  })

  it('edits the note and deletes a period made by mistake', async () => {
    const a = await store.createHabit(anki)
    const period = await start({ startDate: '2026-12-29', note: 'Hospital', habits: [{ habitId: a.id }] })
    expect((await store.updateRecoveryNote(period.id, 'Home now')).note).toBe('Home now')
    expect((await store.updateRecoveryNote(period.id, undefined)).note).toBeUndefined()
    await store.deleteRecovery(period.id)
    expect(await store.listRecoveries()).toEqual([])
    expect((await store.getHabit(a.id)).recovery).toBeUndefined()
    await expect(store.deleteRecovery(period.id)).rejects.toThrow('does not exist')
  })
})

describe('backups', () => {
  it('carry recovery periods and recovery reviews, and restore them', async () => {
    const a = await store.createHabit(anki)
    await start({ startDate: '2026-12-29', note: 'Hospital', habits: [{ habitId: a.id, mode: 'MINIMUM' }] })
    await store.saveReview({
      weekStart: '2026-12-28',
      committed: 'Tired but OK',
      missedTwice: 'Sleep',
      needsChange: 'Rest',
      mode: 'RECOVERY',
    })
    const { habits, logs, ...extras } = await store.exportAll()
    const backup = parseBackup(JSON.parse(JSON.stringify(createBackup(habits, logs, new Date(), extras))))
    expect(backup.habits[0]).not.toHaveProperty('recovery')
    expect(backup.recoveryPeriods).toHaveLength(1)

    const fresh = new HabitStore(await openDatabase(':memory:'))
    const { habits: restoredHabits, logs: restoredLogs, ...restoredExtras } = backup
    await fresh.replaceAll(restoredHabits, restoredLogs, restoredExtras)
    expect(await fresh.listRecoveries()).toEqual(await store.listRecoveries())
    expect((await fresh.listReviews())[0]).toMatchObject({ mode: 'RECOVERY' })
    expect((await fresh.getHabit(a.id)).recovery).toEqual([
      expect.objectContaining({ mode: 'MINIMUM', startDate: '2026-12-29' }),
    ])
  })

  it('keep the saved recovery periods when an older backup has none', async () => {
    const a = await store.createHabit(anki)
    await start({ startDate: '2026-12-29', habits: [{ habitId: a.id }] })
    const { habits, logs } = await store.exportAll()
    await store.replaceAll(habits, logs)
    expect(await store.listRecoveries()).toHaveLength(1)
  })

  it('refuse broken recovery lists', () => {
    const base = { app: 'tally', schemaVersion: 8, exportedAt: '2026-12-29T10:00:00.000Z', logs: [] }
    const habit = { id: 'h1', ...anki }
    const period = (spans: unknown, extra: object = {}) => ({
      ...base,
      habits: [habit],
      recoveryPeriods: [{ id: 'p1', startDate: '2026-12-29', spans, ...extra }],
    })
    const span = { id: 's1', habitId: 'h1', mode: 'PAUSED', startDate: '2026-12-29' }
    expect(() => parseBackup({ ...base, habits: [habit], recoveryPeriods: {} })).toThrow('not a list')
    expect(() => parseBackup({ ...base, habits: [habit], recoveryPeriods: [1] })).toThrow('is not an object')
    expect(() => parseBackup(period('x'))).toThrow('spans must be a list')
    expect(() => parseBackup(period([1]))).toThrow('habit span 1 is not an object')
    expect(() => parseBackup(period([{ ...span, mode: 'OFF' }]))).toThrow('mode must be PAUSED or MINIMUM')
    expect(() => parseBackup(period([{ ...span, endDate: '2026-12-01' }]))).toThrow(
      'endDate must be on or after',
    )
    expect(() => parseBackup(period([{ ...span, habitId: 'h9' }]))).toThrow('not in the backup')
    expect(() => parseBackup(period([span], { note: 5 }))).toThrow('note is too long')
    expect(() => parseBackup(period([span, span]))).toThrow('twice')
    expect(
      parseBackup(period([{ ...span, endDate: '2027-01-02' }], { note: 'ok' })).recoveryPeriods,
    ).toHaveLength(1)
  })
})

describe('recovery inputs', () => {
  it('read the review mode', () => {
    expect(parseWeeklyReview({ weekStart: '2026-12-28', committed: 'OK', mode: 'RECOVERY' })).toMatchObject({
      mode: 'RECOVERY',
    })
    expect(
      parseWeeklyReview({ weekStart: '2026-12-28', committed: 'OK', mode: 'STANDARD' }),
    ).not.toHaveProperty('mode')
    expect(() => parseWeeklyReview({ weekStart: '2026-12-28', mode: 'SICK' })).toThrow(
      'mode must be RECOVERY or STANDARD.',
    )
  })

  it('are parsed strictly', () => {
    expect(() => parseRecoveryStart(null)).toThrow('Recovery must be an object.')
    expect(() => parseRecoveryStart({ startDate: '2026-12-29', endDate: '2026-12-01', habits: [] })).toThrow(
      'The end date must be on or after the start date.',
    )
    expect(() => parseRecoveryStart({ startDate: '2026-12-29', habits: 'all' })).toThrow(
      'habits must be a list.',
    )
    expect(() => parseRecoveryStart({ startDate: '2026-12-29', habits: [] })).toThrow(
      'Choose at least one habit',
    )
    expect(() => parseRecoveryStart({ startDate: '2026-12-29', habits: [1] })).toThrow(
      'Each habit must be an object',
    )
    expect(() =>
      parseRecoveryStart({ startDate: '2026-12-29', habits: [{ habitId: 'a', mode: 'OFF' }] }),
    ).toThrow('mode must be one of PAUSED, MINIMUM.')
    expect(() =>
      parseRecoveryStart({ startDate: '2026-12-29', habits: [{ habitId: 'a' }, { habitId: 'a' }] }),
    ).toThrow('A habit can only be listed once.')
    expect(
      parseRecoveryStart({ startDate: '2026-12-29', endDate: null, note: '  ', habits: [{ habitId: 'a' }] }),
    ).toEqual({ startDate: '2026-12-29', habits: [{ habitId: 'a', mode: 'PAUSED' }] })
    expect(() => parseRecoveryEnd(null)).toThrow('must be an object')
    expect(() => parseRecoveryEnd({ periodId: 'p', resumeDate: '2027-01-10', habitIds: [] })).toThrow(
      'Choose at least one habit to bring back.',
    )
    expect(parseRecoveryEnd({ periodId: 'p', resumeDate: '2027-01-10', habitIds: ['a'] })).toEqual({
      periodId: 'p',
      resumeDate: '2027-01-10',
      habitIds: ['a'],
      minimumFirstWeek: false,
    })
  })
})
