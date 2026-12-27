// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import type { HabitInput } from '@shared/api/habit-repository'
import { InvalidInputError } from '@shared/api/parse'
import { openDatabase } from './database'
import { HabitStore } from './habit-store'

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

beforeEach(() => {
  store = new HabitStore(openDatabase(':memory:'), () => new Date('2026-11-27T10:00:00Z'))
})

describe('habits', () => {
  it('creates habits with ids, in creation order', () => {
    const a = store.createHabit(anki)
    const b = store.createHabit(bread)
    expect(a).toEqual({ id: expect.any(String), ...anki })
    expect(store.listHabits().map((habit) => habit.id)).toEqual([a.id, b.id])
  })

  it('updates editable fields', () => {
    const habit = store.createHabit(bread)
    const updated = store.updateHabit(habit.id, {
      ...bread,
      name: 'White bread',
      target: { type: 'WEEKLY_LIMIT', max: 2 },
    })
    expect(updated).toMatchObject({ name: 'White bread', target: { max: 2 } })
  })

  it('refuses to change the target type', () => {
    const habit = store.createHabit(anki)
    expect(() => store.updateHabit(habit.id, { ...anki, target: { type: 'DAILY_LIMIT', max: 1 } })).toThrow(
      InvalidInputError,
    )
  })

  it('archives and unarchives without losing logs', () => {
    const habit = store.createHabit(anki)
    store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })

    expect(store.archiveHabit(habit.id, '2026-11-27').archivedDate).toBe('2026-11-27')
    expect(store.unarchiveHabit(habit.id)).not.toHaveProperty('archivedDate')
    expect(store.listLogsForHabit(habit.id)).toHaveLength(1)
  })

  it('reorders habits', () => {
    const a = store.createHabit(anki)
    const b = store.createHabit(bread)
    store.reorderHabits([b.id, a.id])
    expect(store.listHabits().map((habit) => habit.name)).toEqual(['Bread', 'Anki'])
  })

  it('refuses a reorder that misses or invents habits', () => {
    const a = store.createHabit(anki)
    store.createHabit(bread)
    expect(() => store.reorderHabits([a.id])).toThrow(InvalidInputError)
    expect(() => store.reorderHabits([a.id, 'ghost'])).toThrow(InvalidInputError)
  })

  it('reports unknown ids clearly', () => {
    expect(() => store.getHabit('ghost')).toThrow('does not exist')
    expect(() => store.archiveHabit('ghost', '2026-11-27')).toThrow(InvalidInputError)
  })
})

describe('logs', () => {
  it('creates, replaces and clears the log for one habit and day', () => {
    const habit = store.createHabit(bread)
    store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 1 } })
    store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 2 } })
    expect(store.listLogsForHabit(habit.id)).toEqual([
      { habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 2 } },
    ])

    store.clearLog(habit.id, '2026-11-20')
    expect(store.listLogsForHabit(habit.id)).toEqual([])
  })

  it('rejects a value that does not match the habit target', () => {
    const habit = store.createHabit(anki)
    expect(() =>
      store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'COUNT', count: 1 } }),
    ).toThrow(InvalidInputError)
  })

  it('rejects logs for unknown habits', () => {
    expect(() =>
      store.setLog({ habitId: 'ghost', date: '2026-11-20', value: { type: 'CHECK', done: true } }),
    ).toThrow(InvalidInputError)
  })

  it('lists logs of every habit in an inclusive date range', () => {
    const a = store.createHabit(anki)
    const b = store.createHabit(bread)
    store.setLog({ habitId: a.id, date: '2026-10-31', value: { type: 'CHECK', done: true } })
    store.setLog({ habitId: a.id, date: '2026-11-01', value: { type: 'CHECK', done: true } })
    store.setLog({ habitId: b.id, date: '2026-11-30', value: { type: 'COUNT', count: 1 } })
    store.setLog({ habitId: b.id, date: '2026-12-01', value: { type: 'COUNT', count: 1 } })

    const november = store.listLogsInRange('2026-11-01', '2026-11-30')
    expect(november.map((log) => log.date)).toEqual(['2026-11-01', '2026-11-30'])
  })

  it('keeps notes on scale logs', () => {
    const habit = store.createHabit({ ...anki, name: 'Stress', target: { type: 'DAILY_SCALE' } })
    const value = { type: 'SCALE' as const, level: 2 as const, note: 'Calm day' }
    store.setLog({ habitId: habit.id, date: '2026-11-27', value })
    expect(store.listLogsForHabit(habit.id)[0]?.value).toEqual(value)
  })
})

describe('exportAll and replaceAll', () => {
  it('round-trips all data, keeping ids, order and archive dates', () => {
    const a = store.createHabit(anki)
    const b = store.createHabit(bread)
    store.reorderHabits([b.id, a.id])
    store.archiveHabit(b.id, '2026-11-25')
    store.setLog({ habitId: a.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    store.setLog({ habitId: b.id, date: '2026-11-21', value: { type: 'COUNT', count: 2 } })
    const exported = store.exportAll()

    const other = new HabitStore(openDatabase(':memory:'))
    other.createHabit({ ...anki, name: 'Will be replaced' })
    other.replaceAll(exported.habits, exported.logs)

    expect(other.exportAll()).toEqual(exported)
    expect(other.listHabits().map((h) => h.name)).toEqual(['Bread', 'Anki'])
  })

  it('keeps the previous data when the replacement fails', () => {
    const a = store.createHabit(anki)
    store.setLog({ habitId: a.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    const before = store.exportAll()

    // A log pointing at a missing habit violates the foreign key and aborts the transaction.
    expect(() =>
      store.replaceAll([], [{ habitId: 'ghost', date: '2026-11-20', value: { type: 'CHECK', done: true } }]),
    ).toThrow()
    expect(store.exportAll()).toEqual(before)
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

  it('stores active days and per-weekday goals', () => {
    const habit = store.createHabit(ritual)
    expect(habit.activeDays).toEqual(['MON', 'TUE', 'WED', 'THU', 'FRI'])

    const bed = store.createHabit({
      ...anki,
      name: 'In bed',
      target: { type: 'TARGET_TIME', goal: '22:00', goalByDay: { FRI: '23:30', SAT: '23:30' } },
    })
    expect(store.getHabit(bed.id).target).toEqual({
      type: 'TARGET_TIME',
      goal: '22:00',
      goalByDay: { FRI: '23:30', SAT: '23:30' },
    })
  })

  it('removes the schedule when an edit drops it', () => {
    const habit = store.createHabit(ritual)
    const rest: HabitInput = { ...ritual }
    delete rest.activeDays
    expect(store.updateHabit(habit.id, rest)).not.toHaveProperty('activeDays')
  })

  it('keeps schedules through export and replace', () => {
    store.createHabit(ritual)
    const exported = store.exportAll()
    const other = new HabitStore(openDatabase(':memory:'))
    other.replaceAll(exported.habits, exported.logs)
    expect(other.exportAll()).toEqual(exported)
  })
})

describe('descriptions', () => {
  it('stores, edits, removes and exports a description', () => {
    const habit = store.createHabit({ ...anki, description: '1. Rule one\n2. Rule two' })
    expect(store.getHabit(habit.id).description).toBe('1. Rule one\n2. Rule two')

    expect(store.updateHabit(habit.id, { ...anki, description: 'Focus on rule #5' }).description).toBe(
      'Focus on rule #5',
    )
    expect(store.updateHabit(habit.id, anki)).not.toHaveProperty('description')

    store.updateHabit(habit.id, { ...anki, description: 'Kept' })
    const exported = store.exportAll()
    const other = new HabitStore(openDatabase(':memory:'))
    other.replaceAll(exported.habits, exported.logs)
    expect(other.getHabit(habit.id).description).toBe('Kept')
  })
})

describe('areas', () => {
  it('stores, changes, removes and exports an area', () => {
    const habit = store.createHabit({ ...anki, area: 'ENGLISH' })
    expect(store.getHabit(habit.id).area).toBe('ENGLISH')
    expect(store.updateHabit(habit.id, { ...anki, area: 'CAREER' }).area).toBe('CAREER')
    expect(store.updateHabit(habit.id, anki)).not.toHaveProperty('area')

    store.updateHabit(habit.id, { ...anki, area: 'SPIRIT' })
    const exported = store.exportAll()
    const other = new HabitStore(openDatabase(':memory:'))
    other.replaceAll(exported.habits, exported.logs)
    expect(other.getHabit(habit.id).area).toBe('SPIRIT')
  })
})

describe('minimum version', () => {
  it('stores, changes, removes and exports a minimum version and Minimum logs', () => {
    const habit = store.createHabit({ ...anki, minimumVersion: '10 cards' })
    expect(store.getHabit(habit.id).minimumVersion).toBe('10 cards')
    expect(store.updateHabit(habit.id, { ...anki, minimumVersion: '5 cards' }).minimumVersion).toBe('5 cards')
    expect(store.updateHabit(habit.id, anki)).not.toHaveProperty('minimumVersion')

    store.updateHabit(habit.id, { ...anki, minimumVersion: '1 card' })
    store.setLog({
      habitId: habit.id,
      date: '2026-11-20',
      value: { type: 'CHECK', done: true, effort: 'MINIMUM' },
    })
    const exported = store.exportAll()
    const other = new HabitStore(openDatabase(':memory:'))
    other.replaceAll(exported.habits, exported.logs)
    expect(other.getHabit(habit.id).minimumVersion).toBe('1 card')
    expect(other.listLogsForHabit(habit.id)[0]?.value).toEqual({
      type: 'CHECK',
      done: true,
      effort: 'MINIMUM',
    })
  })

  it('refuses a Minimum log on a habit that cannot have one', () => {
    const habit = store.createHabit(bread)
    expect(() =>
      store.setLog({
        habitId: habit.id,
        date: '2026-11-20',
        value: { type: 'COUNT', count: 1, effort: 'MINIMUM' },
      }),
    ).toThrow(InvalidInputError)
  })
})

describe('weekly reviews', () => {
  const review = {
    weekStart: '2026-11-23',
    committed: 'Anki',
    missedTwice: '',
    needsChange: 'Sleep',
  } as const

  it('saves, replaces and lists reviews newest first', () => {
    store.saveReview({ ...review, weekStart: '2026-11-16' })
    store.saveReview(review)
    store.saveReview({ ...review, committed: 'Anki and gym' })
    expect(store.listReviews().map((r) => [r.weekStart, r.committed])).toEqual([
      ['2026-11-23', 'Anki and gym'],
      ['2026-11-16', 'Anki'],
    ])
  })

  it('removes a review saved with no answers', () => {
    store.saveReview(review)
    store.saveReview({ ...review, committed: '', needsChange: ' ' })
    expect(store.listReviews()).toEqual([])
  })

  it('exports reviews, and keeps them when replacing data without reviews', () => {
    store.saveReview(review)
    const exported = store.exportAll()
    expect(exported.reviews).toEqual([review])
    store.replaceAll([], [])
    expect(store.listReviews()).toEqual([review])
    store.replaceAll([], [], { reviews: [] })
    expect(store.listReviews()).toEqual([])
  })
})

describe('reward', () => {
  it('stores, removes and exports a reward', () => {
    const habit = store.createHabit({ ...anki, reward: 'New book' })
    expect(store.getHabit(habit.id).reward).toBe('New book')
    expect(store.updateHabit(habit.id, anki)).not.toHaveProperty('reward')
    store.updateHabit(habit.id, { ...anki, reward: 'Concert' })
    const other = new HabitStore(openDatabase(':memory:'))
    other.replaceAll(store.exportAll().habits, [])
    expect(other.getHabit(habit.id).reward).toBe('Concert')
  })
})

describe('focus habit', () => {
  it('sets, replaces and decides on the focus habit', () => {
    const a = store.createHabit(anki)
    const b = store.createHabit({ ...anki, name: 'Run' })
    expect(store.getFocus()).toEqual({ current: null, periods: [], decisions: [] })

    store.setFocus(a.id, '2026-11-03')
    expect(store.getFocus().current).toMatchObject({ habitId: a.id, startDate: '2026-11-03' })
    store.decideFocus({ month: '2026-11', decision: 'ADJUST', note: 'Mornings', date: '2026-11-30' })
    store.decideFocus({ month: '2026-12', decision: 'REPLACE', newHabitId: b.id, date: '2026-12-31' })

    const focus = store.getFocus()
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

  it('rejects focus changes that break the rules, leaving the data as it was', () => {
    const a = store.createHabit(anki)
    expect(() => store.setFocus('ghost', '2026-11-03')).toThrow(InvalidInputError)
    expect(() => store.decideFocus({ month: '2026-11', decision: 'KEEP', date: '2026-11-30' })).toThrow(
      'no focus habit',
    )
    store.setFocus(a.id, '2026-11-03')
    expect(() =>
      store.decideFocus({ month: '2026-11', decision: 'REPLACE', newHabitId: 'ghost', date: '2026-11-30' }),
    ).toThrow(InvalidInputError)
    expect(store.getFocus().decisions).toEqual([])
  })

  it('exports focus data and restores it with a backup that has it', () => {
    const a = store.createHabit(anki)
    store.setFocus(a.id, '2026-11-03')
    store.decideFocus({ month: '2026-11', decision: 'KEEP', date: '2026-11-30' })
    const { habits, logs, ...extras } = store.exportAll()
    const other = new HabitStore(openDatabase(':memory:'))
    other.replaceAll(habits, logs, extras)
    expect(other.getFocus()).toEqual(store.getFocus())
  })

  it('keeps saved focus data on an import without it, while its habit is still there', () => {
    const a = store.createHabit(anki)
    store.setFocus(a.id, '2026-11-03')
    store.decideFocus({ month: '2026-11', decision: 'KEEP', date: '2026-11-30' })
    const before = store.getFocus()

    store.replaceAll(store.exportAll().habits, [])
    expect(store.getFocus()).toEqual(before)

    store.replaceAll([], [])
    expect(store.getFocus()).toEqual({ current: null, periods: [], decisions: [] })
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

  it('creates, updates, lists and deletes goals with rules, unlinking their habits', () => {
    const goal = store.createGoal(english)
    const older = store.createGoal({ ...english, title: 'Old', year: 2026, funded: false })
    const habit = store.createHabit({ ...anki, goalId: goal.id })
    expect(store.getHabit(habit.id).goalId).toBe(goal.id)

    expect(store.updateGoal(goal.id, { ...english, feeling: 'Proud' })).toEqual({
      id: goal.id,
      ...english,
      feeling: 'Proud',
    })
    const rule = store.addGoalRule(goal.id, { ifText: 'If tired', thenText: 'then 5 cards', quarter: 4 })
    store.addGoalRule(goal.id, { ifText: 'If travelling', thenText: 'then podcasts' })
    expect(store.listGoals()).toEqual({
      goals: [{ ...goal, feeling: 'Proud' }, older],
      rules: [rule, expect.objectContaining({ ifText: 'If travelling' })],
    })
    expect(store.listGoals().rules[1]).not.toHaveProperty('quarter')

    store.deleteGoalRule(rule.id)
    expect(store.listGoals().rules).toHaveLength(1)
    store.deleteGoal(goal.id)
    expect(store.listGoals()).toEqual({ goals: [older], rules: [] })
    expect(store.getHabit(habit.id)).not.toHaveProperty('goalId')
  })

  it('refuses a 6th funded goal in a year, missing goals and missing rules', () => {
    for (let i = 0; i < 5; i++) store.createGoal({ ...english, title: `Goal ${i}` })
    expect(() => store.createGoal(english)).toThrow('You already have 5 funded goals for 2027')
    const extra = store.createGoal({ ...english, funded: false })
    expect(() => store.updateGoal(extra.id, english)).toThrow(InvalidInputError)
    expect(store.updateGoal(extra.id, { ...english, year: 2028 }).funded).toBe(true)
    expect(() => store.updateGoal('ghost', english)).toThrow('does not exist')
    expect(() => store.deleteGoal('ghost')).toThrow('does not exist')
    expect(() => store.addGoalRule('ghost', { ifText: 'a', thenText: 'b' })).toThrow('does not exist')
    expect(() => store.deleteGoalRule('ghost')).toThrow('does not exist')
    expect(() => store.createHabit({ ...anki, goalId: 'ghost' })).toThrow('does not exist')
    const habit = store.createHabit(anki)
    expect(() => store.updateHabit(habit.id, { ...anki, goalId: 'ghost' })).toThrow('does not exist')
  })

  it('exports goals and restores them with a backup that has them', () => {
    const goal = store.createGoal(english)
    store.createHabit({ ...anki, goalId: goal.id })
    store.addGoalRule(goal.id, { ifText: 'If tired', thenText: 'then 5 cards', quarter: 1 })
    const { habits, logs, ...extras } = store.exportAll()
    const other = new HabitStore(openDatabase(':memory:'))
    other.createGoal({ ...english, title: 'Replaced' })
    other.replaceAll(habits, logs, extras)
    expect(other.listGoals()).toEqual(store.listGoals())
    expect(other.listHabits()[0]?.goalId).toBe(goal.id)
  })

  it('keeps saved goals and habit links on an import without goals', () => {
    const goal = store.createGoal(english)
    const habit = store.createHabit({ ...anki, goalId: goal.id })
    const before = store.listGoals()
    const withoutLinks = store.exportAll().habits.map((h) => {
      const copy = { ...h }
      delete copy.goalId
      return copy
    })
    store.replaceAll(withoutLinks, [])
    expect(store.listGoals()).toEqual(before)
    expect(store.getHabit(habit.id).goalId).toBe(goal.id)
  })
})

describe('tombstones for sync', () => {
  let db: ReturnType<typeof openDatabase>
  beforeEach(() => {
    db = openDatabase(':memory:')
    store = new HabitStore(db, () => new Date('2026-11-27T10:00:00Z'))
  })
  const deletedAt = Date.parse('2026-11-27T10:00:00Z')
  const rows = (sql: string) => db.prepare(sql).all()

  it('keeps a cleared log as a tombstone and brings it back when logged again', () => {
    const habit = store.createHabit(anki)
    store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    store.clearLog(habit.id, '2026-11-20')
    expect(store.listLogsForHabit(habit.id)).toEqual([])
    expect(store.listLogsInRange('2026-11-01', '2026-11-30')).toEqual([])
    expect(rows('SELECT deleted_at FROM logs')).toEqual([{ deleted_at: deletedAt }])

    store.setLog({ habitId: habit.id, date: '2026-11-20', value: { type: 'CHECK', done: true } })
    expect(store.listLogsForHabit(habit.id)).toHaveLength(1)
    expect(rows('SELECT deleted_at, dirty FROM logs')).toEqual([{ deleted_at: null, dirty: 1 }])
  })

  it('keeps an emptied review as a tombstone', () => {
    const review = { weekStart: '2026-11-23', committed: 'Anki', missedTwice: '', needsChange: '' } as const
    store.saveReview(review)
    store.saveReview({ ...review, committed: '' })
    expect(store.listReviews()).toEqual([])
    store.saveReview(review)
    expect(store.listReviews()).toEqual([review])
  })

  it('deletes a goal with its rules as tombstones and unlinks its habits', () => {
    const goal = store.createGoal({
      title: 'C1',
      difficulty: 'HARD',
      why: 'w',
      feeling: 'f',
      year: 2027,
      funded: false,
    })
    const rule = store.addGoalRule(goal.id, { ifText: 'If tired', thenText: '5 cards' })
    const habit = store.createHabit({ ...anki, goalId: goal.id })
    store.deleteGoal(goal.id)
    expect(store.listGoals()).toEqual({ goals: [], rules: [] })
    expect(store.getHabit(habit.id).goalId).toBeUndefined()
    expect(rows('SELECT deleted_at FROM goals')).toEqual([{ deleted_at: deletedAt }])
    expect(rows('SELECT id, deleted_at FROM goal_rules')).toEqual([{ id: rule.id, deleted_at: deletedAt }])
    expect(() => store.deleteGoalRule(rule.id)).toThrow(InvalidInputError)
  })

  it('writes only the focus rows that change', () => {
    const habit = store.createHabit(anki)
    store.setFocus(habit.id, '2026-11-01')
    db.exec('UPDATE focus_periods SET dirty = 0')
    store.decideFocus({ decision: 'KEEP', month: '2026-11', date: '2026-11-30' })
    // The decision is new; the period itself is untouched.
    expect(rows('SELECT dirty FROM focus_periods')).toEqual([{ dirty: 0 }])
    expect(rows('SELECT dirty FROM focus_decisions')).toEqual([{ dirty: 1 }])
    // A correction (same start day) removes the period and its decision as tombstones.
    const other = store.createHabit(bread)
    store.setFocus(other.id, '2026-11-01')
    expect(store.getFocus().periods).toEqual([expect.objectContaining({ habitId: other.id })])
    expect(store.getFocus().decisions).toEqual([])
    expect(rows('SELECT COUNT(*) AS n FROM focus_periods WHERE deleted_at IS NOT NULL')).toEqual([{ n: 1 }])
    expect(rows('SELECT COUNT(*) AS n FROM focus_decisions WHERE deleted_at IS NOT NULL')).toEqual([{ n: 1 }])
  })

  it('imports by upserting, keeping row identity, and tombstones what the file leaves out', () => {
    const kept = store.createHabit(anki)
    const dropped = store.createHabit(bread)
    store.setLog({ habitId: dropped.id, date: '2026-11-20', value: { type: 'COUNT', count: 1 } })
    store.replaceAll([store.getHabit(kept.id)], [], { reviews: [] })
    expect(store.listHabits().map((habit) => habit.id)).toEqual([kept.id])
    expect(rows('SELECT id, deleted_at FROM habits ORDER BY position')).toEqual([
      { id: kept.id, deleted_at: null },
      { id: dropped.id, deleted_at: deletedAt },
    ])
    expect(rows('SELECT deleted_at FROM logs')).toEqual([{ deleted_at: deletedAt }])
    expect(store.exportAll().logs).toEqual([])
  })
})
