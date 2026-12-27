// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import type { HabitInput } from '@shared/api/habit-repository'
import { InvalidInputError } from '@shared/api/parse'
import { openDatabase } from './database'
import { HabitStore } from '@shared/store/habit-store'

const anki: HabitInput = {
  name: 'Anki',
  kind: 'BUILD',
  target: { type: 'DAILY_CHECK' },
  startDate: '2026-11-01',
}
const bread: HabitInput = {
  name: 'Bread',
  kind: 'BREAK',
  target: { type: 'WEEKLY_LIMIT', max: 1 },
  startDate: '2026-11-01',
}

let store: HabitStore

beforeEach(async () => {
  store = new HabitStore(await openDatabase(':memory:'), () => new Date('2026-11-27T10:00:00Z'))
})

describe('habits', () => {
  it('creates habits with ids, in creation order', async () => {
    const a = await store.createHabit(anki)
    const b = await store.createHabit(bread)
    expect(a).toEqual({ id: expect.any(String), ...anki })
    expect((await store.listHabits()).map((habit) => habit.id)).toEqual([a.id, b.id])
  })

  it('updates editable fields', async () => {
    const habit = await store.createHabit(bread)
    const updated = await store.updateHabit(habit.id, {
      ...bread,
      name: 'White bread',
      target: { type: 'WEEKLY_LIMIT', max: 2 },
    })
    expect(updated).toMatchObject({ name: 'White bread', target: { max: 2 } })
  })

  it('refuses to change the target type', async () => {
    const habit = await store.createHabit(anki)
    await expect(
      store.updateHabit(habit.id, { ...anki, target: { type: 'DAILY_LIMIT', max: 1 } }),
    ).rejects.toThrow(InvalidInputError)
  })

  it('archives and unarchives without losing logs', async () => {
    const habit = await store.createHabit(anki)
    await store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })

    expect((await store.archiveHabit(habit.id, '2026-11-27')).archivedDate).toBe('2026-11-27')
    expect(await store.unarchiveHabit(habit.id)).not.toHaveProperty('archivedDate')
    expect(await store.listLogsForHabit(habit.id)).toHaveLength(1)
  })

  it('reorders habits', async () => {
    const a = await store.createHabit(anki)
    const b = await store.createHabit(bread)
    await store.reorderHabits([b.id, a.id])
    expect((await store.listHabits()).map((habit) => habit.name)).toEqual(['Bread', 'Anki'])
  })

  it('refuses a reorder that misses or invents habits', async () => {
    const a = await store.createHabit(anki)
    await store.createHabit(bread)
    await expect(store.reorderHabits([a.id])).rejects.toThrow(InvalidInputError)
    await expect(store.reorderHabits([a.id, 'ghost'])).rejects.toThrow(InvalidInputError)
  })

  it('reports unknown ids clearly', async () => {
    await expect(store.getHabit('ghost')).rejects.toThrow('does not exist')
    await expect(store.archiveHabit('ghost', '2026-11-27')).rejects.toThrow(InvalidInputError)
  })
})

describe('logs', () => {
  it('creates, replaces and clears the log for one habit and day', async () => {
    const habit = await store.createHabit(bread)
    await store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 1 } })
    await store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 2 } })
    expect(await store.listLogsForHabit(habit.id)).toEqual([
      { habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 2 } },
    ])

    await store.clearLog(habit.id, '2026-11-20')
    expect(await store.listLogsForHabit(habit.id)).toEqual([])
  })

  it('rejects a value that does not match the habit target', async () => {
    const habit = await store.createHabit(anki)
    await expect(
      store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 1 } }),
    ).rejects.toThrow(InvalidInputError)
  })

  it('rejects logs for unknown habits', async () => {
    await expect(
      store.setLog({ habitId: 'ghost', date: '2026-11-20', value: { type: 'CHECK', done: true } }),
    ).rejects.toThrow(InvalidInputError)
  })

  it('lists logs of every habit in an inclusive date range', async () => {
    const a = await store.createHabit(anki)
    const b = await store.createHabit(bread)
    await store.setLog({ habitId: a.id, date: '2026-10-31', value: { type: 'CHECK', done: true } })
    await store.setLog({ habitId: a.id, date: '2026-11-01', value: { type: 'CHECK', done: true } })
    await store.setLog({ habitId: b.id, date: '2026-11-30', value: { type: 'COUNT', count: 1 } })
    await store.setLog({ habitId: b.id, date: '2026-12-01', value: { type: 'COUNT', count: 1 } })

    const november = await store.listLogsInRange('2026-11-01', '2026-11-30')
    expect(november.map((log) => log.date)).toEqual(['2026-11-01', '2026-11-30'])
  })

  it('keeps notes on scale logs', async () => {
    const habit = await store.createHabit({ ...anki, name: 'Stress', target: { type: 'DAILY_SCALE' } })
    const value = { type: 'SCALE' as const, level: 2 as const, note: 'Calm day' }
    await store.setLog({ habitId: habit.id, date: '2026-11-27', value })
    expect((await store.listLogsForHabit(habit.id))[0]?.value).toEqual(value)
  })
})

describe('exportAll and replaceAll', () => {
  it('round-trips all data, keeping ids, order and archive dates', async () => {
    const a = await store.createHabit(anki)
    const b = await store.createHabit(bread)
    await store.reorderHabits([b.id, a.id])
    await store.archiveHabit(b.id, '2026-11-25')
    await store.setLog({ habitId: a.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    await store.setLog({ habitId: b.id, date: '2026-11-21', value: { type: 'COUNT', count: 2 } })
    const exported = await store.exportAll()

    const other = new HabitStore(await openDatabase(':memory:'))
    await other.createHabit({ ...anki, name: 'Will be replaced' })
    await other.replaceAll(exported.habits, exported.logs)

    expect(await other.exportAll()).toEqual(exported)
    expect((await other.listHabits()).map((h) => h.name)).toEqual(['Bread', 'Anki'])
  })

  it('keeps the previous data when the replacement fails', async () => {
    const a = await store.createHabit(anki)
    await store.setLog({ habitId: a.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    const before = await store.exportAll()

    // A log pointing at a missing habit violates the foreign key and aborts the transaction.
    await expect(
      store.replaceAll([], [{ habitId: 'ghost', date: '2026-11-20', value: { type: 'CHECK', done: true } }]),
    ).rejects.toThrow()
    expect(await store.exportAll()).toEqual(before)
  })
})

describe('schedules', () => {
  const ritual: HabitInput = {
    name: 'Morning ritual',
    kind: 'BUILD',
    target: { type: 'TARGET_TIME', goal: '05:00' },
    startDate: '2026-11-30',
    activeDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'],
  }

  it('stores active days and per-weekday goals', async () => {
    const habit = await store.createHabit(ritual)
    expect(habit.activeDays).toEqual(['MON', 'TUE', 'WED', 'THU', 'FRI'])

    const bed = await store.createHabit({
      ...anki,
      name: 'In bed',
      target: { type: 'TARGET_TIME', goal: '22:00', goalByDay: { FRI: '23:30', SAT: '23:30' } },
    })
    expect((await store.getHabit(bed.id)).target).toEqual({
      type: 'TARGET_TIME',
      goal: '22:00',
      goalByDay: { FRI: '23:30', SAT: '23:30' },
    })
  })

  it('removes the schedule when an edit drops it', async () => {
    const habit = await store.createHabit(ritual)
    const rest: HabitInput = { ...ritual }
    delete rest.activeDays
    expect(await store.updateHabit(habit.id, rest)).not.toHaveProperty('activeDays')
  })

  it('keeps schedules through export and replace', async () => {
    await store.createHabit(ritual)
    const exported = await store.exportAll()
    const other = new HabitStore(await openDatabase(':memory:'))
    await other.replaceAll(exported.habits, exported.logs)
    expect(await other.exportAll()).toEqual(exported)
  })
})

describe('descriptions', () => {
  it('stores, edits, removes and exports a description', async () => {
    const habit = await store.createHabit({ ...anki, description: '1. Rule one\n2. Rule two' })
    expect((await store.getHabit(habit.id)).description).toBe('1. Rule one\n2. Rule two')

    expect(
      (await store.updateHabit(habit.id, { ...anki, description: 'Focus on rule #5' })).description,
    ).toBe('Focus on rule #5')
    expect(await store.updateHabit(habit.id, anki)).not.toHaveProperty('description')

    await store.updateHabit(habit.id, { ...anki, description: 'Kept' })
    const exported = await store.exportAll()
    const other = new HabitStore(await openDatabase(':memory:'))
    await other.replaceAll(exported.habits, exported.logs)
    expect((await other.getHabit(habit.id)).description).toBe('Kept')
  })
})

describe('areas', () => {
  it('stores, changes, removes and exports an area', async () => {
    const habit = await store.createHabit({ ...anki, area: 'ENGLISH' })
    expect((await store.getHabit(habit.id)).area).toBe('ENGLISH')
    expect((await store.updateHabit(habit.id, { ...anki, area: 'CAREER' })).area).toBe('CAREER')
    expect(await store.updateHabit(habit.id, anki)).not.toHaveProperty('area')

    await store.updateHabit(habit.id, { ...anki, area: 'SPIRIT' })
    const exported = await store.exportAll()
    const other = new HabitStore(await openDatabase(':memory:'))
    await other.replaceAll(exported.habits, exported.logs)
    expect((await other.getHabit(habit.id)).area).toBe('SPIRIT')
  })
})

describe('minimum version', () => {
  it('stores, changes, removes and exports a minimum version and Minimum logs', async () => {
    const habit = await store.createHabit({ ...anki, minimumVersion: '10 cards' })
    expect((await store.getHabit(habit.id)).minimumVersion).toBe('10 cards')
    expect((await store.updateHabit(habit.id, { ...anki, minimumVersion: '5 cards' })).minimumVersion).toBe(
      '5 cards',
    )
    expect(await store.updateHabit(habit.id, anki)).not.toHaveProperty('minimumVersion')

    await store.updateHabit(habit.id, { ...anki, minimumVersion: '1 card' })
    await store.setLog({
      habitId: habit.id,
      date: '2026-11-20',
      value: { type: 'CHECK', done: true, effort: 'MINIMUM' },
    })
    const exported = await store.exportAll()
    const other = new HabitStore(await openDatabase(':memory:'))
    await other.replaceAll(exported.habits, exported.logs)
    expect((await other.getHabit(habit.id)).minimumVersion).toBe('1 card')
    expect((await other.listLogsForHabit(habit.id))[0]?.value).toEqual({
      type: 'CHECK',
      done: true,
      effort: 'MINIMUM',
    })
  })

  it('refuses a Minimum log on a habit that cannot have one', async () => {
    const habit = await store.createHabit(bread)
    await expect(
      store.setLog({
        habitId: habit.id,
        date: '2026-11-20',
        value: { type: 'COUNT', count: 1, effort: 'MINIMUM' },
      }),
    ).rejects.toThrow(InvalidInputError)
  })
})

describe('weekly reviews', () => {
  const review = {
    weekStart: '2026-11-23',
    committed: 'Anki',
    missedTwice: '',
    needsChange: 'Sleep',
  } as const

  it('saves, replaces and lists reviews newest first', async () => {
    await store.saveReview({ ...review, weekStart: '2026-11-16' })
    await store.saveReview(review)
    await store.saveReview({ ...review, committed: 'Anki and gym' })
    expect((await store.listReviews()).map((r) => [r.weekStart, r.committed])).toEqual([
      ['2026-11-23', 'Anki and gym'],
      ['2026-11-16', 'Anki'],
    ])
  })

  it('removes a review saved with no answers', async () => {
    await store.saveReview(review)
    await store.saveReview({ ...review, committed: '', needsChange: ' ' })
    expect(await store.listReviews()).toEqual([])
  })

  it('exports reviews, and keeps them when replacing data without reviews', async () => {
    await store.saveReview(review)
    const exported = await store.exportAll()
    expect(exported.reviews).toEqual([review])
    await store.replaceAll([], [])
    expect(await store.listReviews()).toEqual([review])
    await store.replaceAll([], [], { reviews: [] })
    expect(await store.listReviews()).toEqual([])
  })
})

describe('reward', () => {
  it('stores, removes and exports a reward', async () => {
    const habit = await store.createHabit({ ...anki, reward: 'New book' })
    expect((await store.getHabit(habit.id)).reward).toBe('New book')
    expect(await store.updateHabit(habit.id, anki)).not.toHaveProperty('reward')
    await store.updateHabit(habit.id, { ...anki, reward: 'Concert' })
    const other = new HabitStore(await openDatabase(':memory:'))
    await other.replaceAll((await store.exportAll()).habits, [])
    expect((await other.getHabit(habit.id)).reward).toBe('Concert')
  })
})

describe('focus habit', () => {
  it('sets, replaces and decides on the focus habit', async () => {
    const a = await store.createHabit(anki)
    const b = await store.createHabit({ ...anki, name: 'Run' })
    expect(await store.getFocus()).toEqual({ current: null, periods: [], decisions: [] })

    await store.setFocus(a.id, '2026-11-03')
    expect((await store.getFocus()).current).toMatchObject({ habitId: a.id, startDate: '2026-11-03' })
    await store.decideFocus({ month: '2026-11', decision: 'ADJUST', note: 'Mornings', date: '2026-11-30' })
    await store.decideFocus({ month: '2026-12', decision: 'REPLACE', newHabitId: b.id, date: '2026-12-31' })

    const focus = await store.getFocus()
    expect(focus.current).toMatchObject({ habitId: b.id, startDate: '2026-12-31' })
    expect(focus.periods[1]).toMatchObject({ habitId: a.id, endDate: '2026-12-31' })
    expect(focus.decisions).toEqual([
      expect.objectContaining({ month: '2026-12', decision: 'REPLACE' }),
      {
        focusId: focus.periods[1]?.id,
        month: '2026-11',
        decision: 'ADJUST',
        note: 'Mornings',
        decidedOn: '2026-11-30',
      },
    ])
  })

  it('rejects focus changes that break the rules, leaving the data as it was', async () => {
    const a = await store.createHabit(anki)
    await expect(store.setFocus('ghost', '2026-11-03')).rejects.toThrow(InvalidInputError)
    await expect(
      store.decideFocus({ month: '2026-11', decision: 'KEEP', date: '2026-11-30' }),
    ).rejects.toThrow('no focus habit')
    await store.setFocus(a.id, '2026-11-03')
    await expect(
      store.decideFocus({
        month: '2026-11',
        decision: 'REPLACE',
        newHabitId: 'ghost',
        date: '2026-11-30',
      }),
    ).rejects.toThrow(InvalidInputError)
    expect((await store.getFocus()).decisions).toEqual([])
  })

  it('exports focus data and restores it with a backup that has it', async () => {
    const a = await store.createHabit(anki)
    await store.setFocus(a.id, '2026-11-03')
    await store.decideFocus({ month: '2026-11', decision: 'KEEP', date: '2026-11-30' })
    const { habits, logs, ...extras } = await store.exportAll()
    const other = new HabitStore(await openDatabase(':memory:'))
    await other.replaceAll(habits, logs, extras)
    expect(await other.getFocus()).toEqual(await store.getFocus())
  })

  it('keeps saved focus data on an import without it, while its habit is still there', async () => {
    const a = await store.createHabit(anki)
    await store.setFocus(a.id, '2026-11-03')
    await store.decideFocus({ month: '2026-11', decision: 'KEEP', date: '2026-11-30' })
    const before = await store.getFocus()

    await store.replaceAll((await store.exportAll()).habits, [])
    expect(await store.getFocus()).toEqual(before)

    await store.replaceAll([], [])
    expect(await store.getFocus()).toEqual({ current: null, periods: [], decisions: [] })
  })
})

describe('goals', () => {
  const english = {
    title: 'C1 English',
    difficulty: 'HARD',
    why: 'Work abroad',
    feeling: 'Free',
    year: 2027,
    funded: true,
  } as const

  it('creates, updates, lists and deletes goals with rules, unlinking their habits', async () => {
    const goal = await store.createGoal(english)
    const older = await store.createGoal({ ...english, title: 'Old', year: 2026, funded: false })
    const habit = await store.createHabit({ ...anki, goalId: goal.id })
    expect((await store.getHabit(habit.id)).goalId).toBe(goal.id)

    expect(await store.updateGoal(goal.id, { ...english, feeling: 'Proud' })).toEqual({
      id: goal.id,
      ...english,
      feeling: 'Proud',
    })
    const rule = await store.addGoalRule(goal.id, {
      ifText: 'If tired',
      thenText: 'then 5 cards',
      quarter: 4,
    })
    await store.addGoalRule(goal.id, { ifText: 'If travelling', thenText: 'then podcasts' })
    expect(await store.listGoals()).toEqual({
      goals: [{ ...goal, feeling: 'Proud' }, older],
      rules: [rule, expect.objectContaining({ ifText: 'If travelling' })],
    })
    expect((await store.listGoals()).rules[1]).not.toHaveProperty('quarter')

    await store.deleteGoalRule(rule.id)
    expect((await store.listGoals()).rules).toHaveLength(1)
    await store.deleteGoal(goal.id)
    expect(await store.listGoals()).toEqual({ goals: [older], rules: [] })
    expect(await store.getHabit(habit.id)).not.toHaveProperty('goalId')
  })

  it('refuses a 6th funded goal in a year, missing goals and missing rules', async () => {
    for (let i = 0; i < 5; i++) await store.createGoal({ ...english, title: `Goal ${i}` })
    await expect(store.createGoal(english)).rejects.toThrow('You already have 5 funded goals for 2027')
    const extra = await store.createGoal({ ...english, funded: false })
    await expect(store.updateGoal(extra.id, english)).rejects.toThrow(InvalidInputError)
    expect((await store.updateGoal(extra.id, { ...english, year: 2028 })).funded).toBe(true)
    await expect(store.updateGoal('ghost', english)).rejects.toThrow('does not exist')
    await expect(store.deleteGoal('ghost')).rejects.toThrow('does not exist')
    await expect(store.addGoalRule('ghost', { ifText: 'a', thenText: 'b' })).rejects.toThrow('does not exist')
    await expect(store.deleteGoalRule('ghost')).rejects.toThrow('does not exist')
    await expect(store.createHabit({ ...anki, goalId: 'ghost' })).rejects.toThrow('does not exist')
    const habit = await store.createHabit(anki)
    await expect(store.updateHabit(habit.id, { ...anki, goalId: 'ghost' })).rejects.toThrow('does not exist')
  })

  it('exports goals and restores them with a backup that has them', async () => {
    const goal = await store.createGoal(english)
    await store.createHabit({ ...anki, goalId: goal.id })
    await store.addGoalRule(goal.id, { ifText: 'If tired', thenText: 'then 5 cards', quarter: 1 })
    const { habits, logs, ...extras } = await store.exportAll()
    const other = new HabitStore(await openDatabase(':memory:'))
    await other.createGoal({ ...english, title: 'Replaced' })
    await other.replaceAll(habits, logs, extras)
    expect(await other.listGoals()).toEqual(await store.listGoals())
    expect((await other.listHabits())[0]?.goalId).toBe(goal.id)
  })

  it('keeps saved goals and habit links on an import without goals', async () => {
    const goal = await store.createGoal(english)
    const habit = await store.createHabit({ ...anki, goalId: goal.id })
    const before = await store.listGoals()
    const withoutLinks = (await store.exportAll()).habits.map((h) => {
      const copy = { ...h }
      delete copy.goalId
      return copy
    })
    await store.replaceAll(withoutLinks, [])
    expect(await store.listGoals()).toEqual(before)
    expect((await store.getHabit(habit.id)).goalId).toBe(goal.id)
  })
})

describe('tombstones for sync', () => {
  let db: Awaited<ReturnType<typeof openDatabase>>
  beforeEach(async () => {
    db = await openDatabase(':memory:')
    store = new HabitStore(db, () => new Date('2026-11-27T10:00:00Z'))
  })
  const deletedAt = Date.parse('2026-11-27T10:00:00Z')
  const rows = (sql: string) => db.all(sql)

  it('keeps a cleared log as a tombstone and brings it back when logged again', async () => {
    const habit = await store.createHabit(anki)
    await store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    await store.clearLog(habit.id, '2026-11-20')
    expect(await store.listLogsForHabit(habit.id)).toEqual([])
    expect(await store.listLogsInRange('2026-11-01', '2026-11-30')).toEqual([])
    expect(await rows('SELECT deleted_at FROM logs')).toEqual([{ deleted_at: deletedAt }])

    await store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    expect(await store.listLogsForHabit(habit.id)).toHaveLength(1)
    expect(await rows('SELECT deleted_at, dirty FROM logs')).toEqual([{ deleted_at: null, dirty: 1 }])
  })

  it('keeps an emptied review as a tombstone', async () => {
    const review = { weekStart: '2026-11-23', committed: 'Anki', missedTwice: '', needsChange: '' } as const
    await store.saveReview(review)
    await store.saveReview({ ...review, committed: '' })
    expect(await store.listReviews()).toEqual([])
    await store.saveReview(review)
    expect(await store.listReviews()).toEqual([review])
  })

  it('deletes a goal with its rules as tombstones and unlinks its habits', async () => {
    const goal = await store.createGoal({
      title: 'C1',
      difficulty: 'HARD',
      why: 'w',
      feeling: 'f',
      year: 2027,
      funded: false,
    })
    const rule = await store.addGoalRule(goal.id, { ifText: 'If tired', thenText: '5 cards' })
    const habit = await store.createHabit({ ...anki, goalId: goal.id })
    await store.deleteGoal(goal.id)
    expect(await store.listGoals()).toEqual({ goals: [], rules: [] })
    expect((await store.getHabit(habit.id)).goalId).toBeUndefined()
    expect(await rows('SELECT deleted_at FROM goals')).toEqual([{ deleted_at: deletedAt }])
    expect(await rows('SELECT id, deleted_at FROM goal_rules')).toEqual([
      { id: rule.id, deleted_at: deletedAt },
    ])
    await expect(store.deleteGoalRule(rule.id)).rejects.toThrow(InvalidInputError)
  })

  it('writes only the focus rows that change', async () => {
    const habit = await store.createHabit(anki)
    await store.setFocus(habit.id, '2026-11-01')
    await db.exec('UPDATE focus_periods SET dirty = 0')
    await store.decideFocus({ decision: 'KEEP', month: '2026-11', date: '2026-11-30' })
    // The decision is new; the period itself is untouched.
    expect(await rows('SELECT dirty FROM focus_periods')).toEqual([{ dirty: 0 }])
    expect(await rows('SELECT dirty FROM focus_decisions')).toEqual([{ dirty: 1 }])
    // A correction (same start day) removes the period and its decision as tombstones.
    const other = await store.createHabit(bread)
    await store.setFocus(other.id, '2026-11-01')
    expect((await store.getFocus()).periods).toEqual([expect.objectContaining({ habitId: other.id })])
    expect((await store.getFocus()).decisions).toEqual([])
    expect(await rows('SELECT COUNT(*) AS n FROM focus_periods WHERE deleted_at IS NOT NULL')).toEqual([
      { n: 1 },
    ])
    expect(await rows('SELECT COUNT(*) AS n FROM focus_decisions WHERE deleted_at IS NOT NULL')).toEqual([
      { n: 1 },
    ])
  })

  it('imports by upserting, keeping row identity, and tombstones what the file leaves out', async () => {
    const kept = await store.createHabit(anki)
    const dropped = await store.createHabit(bread)
    await store.setLog({ habitId: dropped.id, date: '2026-11-20', value: { type: 'COUNT', count: 1 } })
    await store.replaceAll([await store.getHabit(kept.id)], [], { reviews: [] })
    expect((await store.listHabits()).map((habit) => habit.id)).toEqual([kept.id])
    expect(await rows('SELECT id, deleted_at FROM habits ORDER BY position')).toEqual([
      { id: kept.id, deleted_at: null },
      { id: dropped.id, deleted_at: deletedAt },
    ])
    expect(await rows('SELECT deleted_at FROM logs')).toEqual([{ deleted_at: deletedAt }])
    expect((await store.exportAll()).logs).toEqual([])
  })
})
