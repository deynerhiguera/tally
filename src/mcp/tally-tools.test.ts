// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Habit } from '@shared/domain/habit'
import { openDatabase } from '../main/db/database'
import { HabitStore } from '../main/db/habit-store'
import { createStoreAccess } from './store-access'
import { createTallyTools, resolveHabit, toToolResult, type TallyTool } from './tally-tools'

// Friday 2026-11-27, 10:00.
const now = () => new Date(2026, 10, 27, 10, 0)
let dir: string
let tools: Map<string, TallyTool>

/** Runs a tool and returns its result as Claude would read it. */
function call(name: string, args: Record<string, unknown> = {}) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`No tool ${name}`)
  const result = toToolResult(tool, args)
  const text = result.content[0]?.text ?? ''
  return 'isError' in result ? { error: text } : JSON.parse(text)
}

function seed(file: string) {
  const db = openDatabase(join(dir, file))
  const store = new HabitStore(db, now)
  const anki = store.createHabit({
    name: 'Anki review',
    kind: 'BUILD',
    target: { type: 'DAILY_CHECK' },
    startDate: '2026-11-01',
  })
  store.createHabit({
    name: 'Basketball',
    kind: 'BUILD',
    target: { type: 'WEEKLY_GOAL', min: 3 },
    startDate: '2026-11-01',
    area: 'ATHLETE',
  })
  store.createHabit({
    name: 'YouTube video',
    kind: 'BUILD',
    target: { type: 'MONTHLY_GOAL', min: 1 },
    startDate: '2026-11-01',
  })
  store.createHabit({
    name: 'Sweets',
    kind: 'BREAK',
    target: { type: 'WEEKLY_LIMIT', max: 2 },
    startDate: '2026-11-01',
  })
  store.createHabit({
    name: 'Wake up',
    kind: 'BUILD',
    target: { type: 'TARGET_TIME', goal: '05:30' },
    startDate: '2026-11-01',
  })
  store.createHabit({
    name: 'Stress',
    kind: 'BUILD',
    target: { type: 'DAILY_SCALE' },
    startDate: '2026-11-01',
  })
  store.setLog({ habitId: anki.id, date: '2026-11-25', value: { type: 'CHECK', done: true } })
  store.setLog({ habitId: anki.id, date: '2026-11-26', value: { type: 'CHECK', done: true } })
  db.close()
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'tally-mcp-'))
  seed('tally.db')
  tools = new Map(createTallyTools(createStoreAccess(dir, now), now).map((tool) => [tool.name, tool]))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('resolveHabit', () => {
  const habit = (id: string, name: string, archivedDate?: string): Habit => ({
    id,
    name,
    kind: 'BUILD',
    target: { type: 'DAILY_CHECK' },
    startDate: '2026-11-01',
    ...(archivedDate && { archivedDate: archivedDate as Habit['startDate'] }),
  })
  const habits = [
    habit('a', 'Gym'),
    habit('b', 'Gym stretching'),
    habit('c', 'YouTube video', '2026-12-01'),
    habit('d', 'YouTube video'),
    habit('e', 'Old thing', '2026-10-01'),
  ]

  it('finds by id, exact name and a unique part of the name', () => {
    expect(resolveHabit(habits, 'b').name).toBe('Gym stretching')
    expect(resolveHabit(habits, 'gym').id).toBe('a')
    expect(resolveHabit(habits, 'stretch').id).toBe('b')
  })

  it('prefers the habit that is not archived', () => {
    expect(resolveHabit(habits, 'youtube').id).toBe('d')
  })

  it('still finds an archived habit when it is the only match', () => {
    expect(resolveHabit(habits, 'old').id).toBe('e')
  })

  it('explains missing and ambiguous matches', () => {
    expect(() => resolveHabit(habits, 'swim')).toThrow('No habit matches "swim"')
    expect(() => resolveHabit([habit('x', 'Read a book'), habit('y', 'Read news')], 'read')).toThrow(
      'matches several habits',
    )
  })
})

describe('read tools', () => {
  it('lists the habits of today with status and progress', () => {
    const day = call('tally_get_day')
    expect(day).toMatchObject({ date: '2026-11-27', isToday: true, dataSource: 'real' })
    const byName = Object.fromEntries(day.habits.map((h: { name: string }) => [h.name, h]))
    expect(byName['Anki review']).toMatchObject({ status: 'pending (still open)' })
    expect(byName['Basketball']).toMatchObject({ progress: '0 of 3 this week', area: 'ATHLETE' })
    expect(byName['YouTube video']).toMatchObject({ progress: '0 of 1 this month' })
    expect(byName['Sweets']).toMatchObject({ progress: '0 of 2 this week' })
  })

  it('shows a past day', () => {
    const day = call('tally_get_day', { date: '2026-11-26' })
    expect(day.isToday).toBe(false)
    expect(day.habits[0]).toMatchObject({
      name: 'Anki review',
      status: 'success',
      logged: { type: 'CHECK', done: true },
    })
  })

  it('lists habits, with archived ones only when asked', () => {
    call('tally_archive_habit', { habit: 'Stress' })
    expect(call('tally_list_habits').habits).toHaveLength(5)
    expect(call('tally_list_habits', { includeArchived: true }).habits).toHaveLength(6)
  })

  it('gives streaks and success rates', () => {
    const stats = call('tally_get_habit_stats', { habit: 'anki' })
    expect(stats).toMatchObject({ unit: 'day', currentStreak: 2, bestStreak: 2 })
    expect(stats.recentLogs).toHaveLength(2)
    expect(call('tally_get_habit_stats', { habit: 'youtube' }).unit).toBe('month')
  })

  it('lists logs in a range, optionally for one habit', () => {
    expect(call('tally_get_logs', { from: '2026-11-01', to: '2026-11-30' }).logs).toHaveLength(2)
    expect(call('tally_get_logs', { from: '2026-11-26', to: '2026-11-30', habit: 'Anki' }).logs).toEqual([
      expect.objectContaining({ date: '2026-11-26', habit: 'Anki review' }),
    ])
    expect(call('tally_get_logs', { from: '2026-11-30', to: '2026-11-01' }).error).toMatch('from must be')
    expect(call('tally_get_logs', { from: '2025-01-01', to: '2026-11-01' }).error).toMatch('at most 366')
  })
})

describe('logging', () => {
  it('logs each kind of value from the friendly fields', () => {
    expect(call('tally_log', { habit: 'Anki' })).toMatchObject({ status: 'success', logged: { done: true } })
    expect(call('tally_log', { habit: 'Basketball', count: 1, note: 'Pickup game' })).toMatchObject({
      progress: '1 of 3 this week',
      logged: { type: 'COUNT', count: 1, note: 'Pickup game' },
    })
    expect(call('tally_log', { habit: 'YouTube', count: 1 })).toMatchObject({ status: 'success' })
    expect(call('tally_log', { habit: 'Wake up', time: '05:42' })).toMatchObject({
      status: 'fail',
      progress: '12 min late',
    })
    expect(call('tally_log', { habit: 'Stress', level: 2 })).toMatchObject({ status: 'logged (trend only)' })
  })

  it('asks for the right field and rejects bad values', () => {
    expect(call('tally_log', { habit: 'Wake up' }).error).toMatch('pass "time"')
    expect(call('tally_log', { habit: 'Stress', level: 7 }).error).toMatch('level must be 1 to 5')
  })

  it('refuses future days and days the habit is not active', () => {
    expect(call('tally_log', { habit: 'Anki', date: '2026-11-28' }).error).toMatch('today or past days')
    expect(call('tally_log', { habit: 'Anki', date: '2026-10-15' }).error).toMatch('not active')
  })

  it('clears a log', () => {
    expect(call('tally_clear_log', { habit: 'Anki', date: '2026-11-26' })).toMatchObject({ cleared: true })
    expect(call('tally_get_habit_stats', { habit: 'Anki' }).recentLogs).toHaveLength(1)
  })
})

describe('never miss twice', () => {
  it('lists runs of misses, comebacks and what needs attention today', () => {
    const result = call('tally_get_missed_twice')
    expect(result).toMatchObject({ from: '2026-10-29', to: '2026-11-27' })
    expect(result.missedTwice).toEqual(
      expect.arrayContaining([
        {
          habit: 'Anki review',
          id: expect.any(String),
          unit: 'day',
          runs: [{ start: '2026-11-01', end: '2026-11-24', misses: 24 }],
          comebacks: 0,
        },
        expect.objectContaining({
          habit: 'Basketball',
          unit: 'week',
          // Started on Sunday Nov 1: that partial week isn't a miss.
          runs: [{ start: '2026-11-02', end: '2026-11-22', misses: 3 }],
        }),
      ]),
    )
    expect(result.missedTwice.map((entry: { habit: string }) => entry.habit)).not.toContain('Sweets')
    expect(result.comebacks.map((entry: { habit: string }) => entry.habit)).not.toContain('Stress')
    expect(result.needsAttentionToday).toEqual(
      expect.arrayContaining([
        { habit: 'Basketball', state: 'behind' },
        { habit: 'Wake up', state: 'missed-twice' },
      ]),
    )
    expect(result.needsAttentionToday.map((entry: { habit: string }) => entry.habit)).not.toContain(
      'Anki review',
    )
  })

  it('counts comebacks in the range', () => {
    call('tally_log', { habit: 'Wake up', date: '2026-11-24', time: '05:00' })
    call('tally_log', { habit: 'Wake up', date: '2026-11-26', time: '05:00' })
    const result = call('tally_get_missed_twice', { from: '2026-11-25', to: '2026-11-27' })
    expect(result.comebacks).toContainEqual({ habit: 'Wake up', unit: 'day', count: 1 })
    expect(result.needsAttentionToday).not.toContainEqual(expect.objectContaining({ habit: 'Wake up' }))
  })

  it('judges weekly limits per week', () => {
    call('tally_log', { habit: 'Sweets', date: '2026-11-11', count: 3 })
    call('tally_log', { habit: 'Sweets', date: '2026-11-17', count: 3 })
    const result = call('tally_get_missed_twice')
    expect(result.missedTwice).toContainEqual(
      expect.objectContaining({
        habit: 'Sweets',
        unit: 'week',
        runs: [{ start: '2026-11-09', end: '2026-11-22', misses: 2 }],
      }),
    )
    expect(result.comebacks).toContainEqual({ habit: 'Sweets', unit: 'week', count: 0 })
  })

  it('leaves archived habits out', () => {
    call('tally_archive_habit', { habit: 'Wake up', date: '2026-11-27' })
    call('tally_archive_habit', { habit: 'Anki', date: '2026-11-26' })
    const result = call('tally_get_missed_twice')
    const names = (list: { habit: string }[]) => list.map((entry) => entry.habit)
    expect(names(result.missedTwice)).not.toContain('Anki review')
    expect(names(result.comebacks)).not.toContain('Anki review')
    expect(names(result.needsAttentionToday)).not.toContain('Wake up')
    expect(names(result.missedTwice)).toContain('Basketball')
  })

  it('validates the range', () => {
    expect(call('tally_get_missed_twice', { from: '2026-11-27', to: '2026-11-01' }).error).toMatch(
      'from must be',
    )
    expect(call('tally_get_missed_twice', { from: '2025-01-01', to: '2026-11-01' }).error).toMatch('366')
  })
})

describe('weekly reviews', () => {
  it('saves a review for the week of any date, merging answers', () => {
    expect(call('tally_save_review', { committed: 'Anki every day' })).toMatchObject({
      saved: { weekStart: '2026-11-23', committed: 'Anki every day', missedTwice: '', needsChange: '' },
    })
    expect(call('tally_save_review', { week: '2026-11-25', needsChange: ' Earlier nights ' }).saved).toEqual({
      weekStart: '2026-11-23',
      committed: 'Anki every day',
      missedTwice: '',
      needsChange: 'Earlier nights',
    })
    call('tally_save_review', { week: '2026-11-16', missedTwice: 'Basketball' })
    expect(call('tally_save_review', { week: '2026-11-30', committed: 'x' }).error).toMatch(
      'this week or past',
    )
  })

  it('lists reviews newest first with the stats of each week', () => {
    call('tally_save_review', { week: '2026-11-16', committed: 'Start' })
    call('tally_save_review', { committed: 'Anki every day' })
    const { reviews } = call('tally_get_reviews')
    expect(reviews.map((review: { weekStart: string }) => review.weekStart)).toEqual([
      '2026-11-23',
      '2026-11-16',
    ])
    expect(reviews[0]).toMatchObject({ weekEnd: '2026-11-29', committed: 'Anki every day' })
    expect(reviews[0].stats).toContainEqual(
      expect.objectContaining({
        habit: 'Anki review',
        unit: 'day',
        successes: 2,
        missedTwice: 'this-week',
        fullVsMinimum: { full: 2, minimum: 0 },
      }),
    )
    expect(reviews[0].stats).toContainEqual(expect.objectContaining({ habit: 'Basketball', weekTotal: 0 }))
    expect(call('tally_get_reviews', { limit: 1 }).reviews).toHaveLength(1)
    expect(call('tally_get_reviews', { from: '2026-11-23' }).reviews).toHaveLength(1)
    expect(call('tally_get_reviews', { to: '2026-11-22' }).reviews).toHaveLength(1)
  })

  it('deletes a review when every answer is cleared', () => {
    call('tally_save_review', { committed: 'Anki' })
    expect(call('tally_save_review', { committed: '' })).toMatchObject({
      weekStart: '2026-11-23',
      deleted: true,
    })
    expect(call('tally_get_reviews').reviews).toEqual([])
  })
})

describe('minimum version', () => {
  it('sets a minimum version and returns it from the habit tools', () => {
    const updated = call('tally_update_habit', { habit: 'Anki', minimumVersion: '10 cards' })
    expect(updated.updated.minimumVersion).toBe('10 cards')
    expect(call('tally_list_habits').habits[0]).toMatchObject({
      name: 'Anki review',
      minimumVersion: '10 cards',
    })
    expect(call('tally_get_day').habits[0]).toMatchObject({ minimumVersion: '10 cards' })
    const created = call('tally_create_habit', {
      name: 'Read',
      target: { type: 'DAILY_CHECK' },
      minimumVersion: '1 page',
    })
    expect(created.created.minimumVersion).toBe('1 page')
    expect(
      call('tally_update_habit', { habit: 'Anki', minimumVersion: null }).updated.minimumVersion,
    ).toBeUndefined()
    expect(call('tally_update_habit', { habit: 'Sweets', minimumVersion: '1' }).error).toMatch(
      'minimum version',
    )
  })

  it('logs full or minimum, and splits them in the stats', () => {
    expect(call('tally_log', { habit: 'Anki', effort: 'minimum' })).toMatchObject({
      status: 'success',
      logged: { type: 'CHECK', done: true, effort: 'MINIMUM' },
    })
    expect(call('tally_log', { habit: 'Basketball', count: 1, effort: 'full' }).logged).toEqual({
      type: 'COUNT',
      count: 1,
    })
    expect(call('tally_get_habit_stats', { habit: 'Anki' }).fullVsMinimumLast30Days).toEqual({
      full: 2,
      minimum: 1,
    })
    expect(call('tally_get_habit_stats', { habit: 'Sweets' })).not.toHaveProperty('fullVsMinimumLast30Days')
  })

  it('refuses minimum on habits that cannot have one, and on an undone check', () => {
    expect(call('tally_log', { habit: 'Sweets', count: 1, effort: 'minimum' }).error).toMatch('minimum')
    expect(call('tally_log', { habit: 'Anki', done: false, effort: 'minimum' }).error).toMatch('Minimum')
  })
})

describe('focus habit', () => {
  it('sets the focus habit and reports its progress and reward', () => {
    call('tally_update_habit', { habit: 'Anki', reward: 'New headphones' })
    expect(call('tally_set_focus', { habit: 'Anki', startDate: '2026-11-25' })).toMatchObject({
      focus: { habit: 'Anki review', startDate: '2026-11-25' },
    })
    expect(call('tally_get_focus')).toMatchObject({
      current: {
        habit: 'Anki review',
        day: 3,
        doneInFirst30Days: 2,
        firstDays: 30,
        doneDays: 2,
        goalDays: 66,
        reward: 'New headphones',
      },
      decisionDueFor: null,
      history: [{ habit: 'Anki review', startDate: '2026-11-25' }],
      decisions: [],
    })
    expect(call('tally_list_habits').habits[0].reward).toBe('New headphones')
    expect(call('tally_set_focus', { habit: 'Anki', startDate: '2026-11-28' }).error).toMatch(
      'today at the latest',
    )
  })

  it('decides on the focus habit, defaulting to the month that is due', () => {
    call('tally_set_focus', { habit: 'Anki', startDate: '2026-11-01' })
    expect(call('tally_decide_focus', { decision: 'keep' }).error).toMatch('No focus decision is due')
    expect(call('tally_decide_focus', { decision: 'adjust', month: '2026-11' }).error).toMatch(
      'Say what changes',
    )
    expect(
      call('tally_decide_focus', { decision: 'adjust', month: '2026-11', note: 'Mornings' }),
    ).toMatchObject({
      decided: { month: '2026-11', decision: 'ADJUST', note: 'Mornings' },
      focusHabit: 'Anki review',
    })
    expect(
      call('tally_decide_focus', { decision: 'replace', month: '2026-11', newHabit: 'Basketball' }),
    ).toMatchObject({ decided: { decision: 'REPLACE' }, focusHabit: 'Basketball' })
    const focus = call('tally_get_focus')
    expect(focus.history).toEqual([
      { habit: 'Basketball', startDate: '2026-11-27' },
      { habit: 'Anki review', startDate: '2026-11-01', endedOn: '2026-11-27' },
    ])
    expect(focus.decisions).toEqual([
      { habit: 'Anki review', month: '2026-11', decision: 'REPLACE', decidedOn: '2026-11-27' },
    ])
  })
})

describe('goals', () => {
  const create = (title: string, extra: Record<string, unknown> = {}) =>
    call('tally_create_goal', { title, difficulty: 'hard', funded: true, ...extra })

  it('creates goals, links habits and lists them with streaks and rules', () => {
    expect(create('C1 English', { why: 'Abroad' }).created).toMatchObject({
      title: 'C1 English',
      difficulty: 'HARD',
      why: 'Abroad',
      feeling: '',
      year: 2026,
      funded: true,
    })
    create('Dunk', { year: 2027, difficulty: 'impossible', funded: false })
    expect(call('tally_link_habit', { habit: 'Anki', goal: 'English' })).toMatchObject({
      habit: 'Anki review',
      goal: 'C1 English',
    })
    expect(
      call('tally_add_goal_rule', { goal: 'C1', if: 'If I travel', then: 'then 5 cards' }).added,
    ).toMatchObject({
      if: 'If I travel',
      then: 'then 5 cards',
      quarter: 4,
    })
    call('tally_add_goal_rule', { goal: 'C1', if: 'If sick', then: 'then 1 card', quarter: null })

    // Updating the habit keeps its goal link.
    call('tally_update_habit', { habit: 'Anki', description: 'Every morning' })
    const list = call('tally_list_goals')
    expect(list).toMatchObject({ year: 2026, funded: '1 of 5' })
    expect(list.goals).toHaveLength(1)
    expect(list.goals[0].habits).toEqual([{ name: 'Anki review', currentStreak: 2, unit: 'day' }])
    expect(list.goals[0].rules[1]).toEqual({ id: expect.any(String), if: 'If sick', then: 'then 1 card' })
    expect(call('tally_list_goals', { year: 2027 }).goals[0]).toMatchObject({
      title: 'Dunk',
      difficulty: 'IMPOSSIBLE',
    })

    call('tally_archive_habit', { habit: 'Anki' })
    expect(call('tally_list_goals').goals[0].habits).toEqual([{ name: 'Anki review', archived: true }])
  })

  it('updates, unlinks and deletes goals and rules', () => {
    create('C1 English')
    call('tally_link_habit', { habit: 'Anki', goal: 'C1 English' })
    expect(
      call('tally_update_goal', { goal: 'C1', difficulty: 'easy', feeling: 'Free' }).updated,
    ).toMatchObject({
      title: 'C1 English',
      difficulty: 'EASY',
      feeling: 'Free',
    })
    expect(call('tally_update_goal', { goal: 'C1', title: 'C2 English' }).updated.difficulty).toBe('EASY')
    const rule = call('tally_add_goal_rule', { goal: 'C2', if: 'a', then: 'b' }).added
    expect(call('tally_remove_goal_rule', { rule: rule.id })).toMatchObject({ removed: rule.id })
    expect(call('tally_remove_goal_rule', { rule: rule.id }).error).toMatch('does not exist')

    expect(call('tally_link_habit', { habit: 'Anki', goal: null })).toMatchObject({ goal: null })
    call('tally_link_habit', { habit: 'Anki', goal: 'C2' })
    expect(call('tally_delete_goal', { goal: 'C2' })).toMatchObject({ deleted: { title: 'C2 English' } })
    expect(call('tally_list_goals').goals).toEqual([])
    expect(call('tally_list_habits').habits[0]).not.toHaveProperty('goalId')
  })

  it('refuses a 6th funded goal and unclear goal names', () => {
    for (const title of ['Goal A', 'Goal B', 'Goal C', 'Goal D', 'Goal E']) create(title)
    expect(create('Goal F').error).toBe(
      'You already have 5 funded goals for 2026. Unfund one before funding another.',
    )
    expect(create('Goal F', { funded: false }).created.funded).toBe(false)
    expect(call('tally_update_goal', { goal: 'Goal F', funded: true }).error).toMatch('already have 5')
    expect(call('tally_update_goal', { goal: 'Goal', funded: false }).error).toMatch('matches several goals')
    expect(call('tally_delete_goal', { goal: 'Marathon' }).error).toMatch('No goal matches')
    expect(call('tally_delete_goal', { goal: 'goal a' })).toMatchObject({ deleted: { title: 'Goal A' } })
  })
})

describe('managing habits', () => {
  it('creates a habit with a sensible kind and start date', () => {
    const limit = call('tally_create_habit', { name: 'TV', target: { type: 'DAILY_LIMIT', max: 1 } })
    expect(limit.created).toMatchObject({
      kind: 'BREAK',
      startDate: '2026-11-27',
      targetText: 'at most 1 per day',
    })
    const goal = call('tally_create_habit', {
      name: 'Short-form post',
      target: { type: 'MONTHLY_GOAL', min: 1 },
      area: 'BRAND',
      startDate: '2026-12-01',
    })
    expect(goal.created).toMatchObject({ kind: 'BUILD', area: 'BRAND', startDate: '2026-12-01' })
  })

  it('validates new habits with the app rules', () => {
    expect(
      call('tally_create_habit', { name: 'Bad', target: { type: 'WEEKLY_GOAL', min: 0 } }).error,
    ).toMatch('Weekly goal')
  })

  it('edits only the given fields and keeps the target type', () => {
    const updated = call('tally_update_habit', {
      habit: 'Sweets',
      target: { type: 'WEEKLY_LIMIT', max: 1 },
      area: 'LIFE',
    })
    expect(updated.updated).toMatchObject({
      name: 'Sweets',
      kind: 'BREAK',
      targetText: 'at most 1 per week',
      area: 'LIFE',
    })
    expect(call('tally_update_habit', { habit: 'Sweets', area: null }).updated.area).toBeUndefined()
    expect(call('tally_update_habit', { habit: 'Sweets', target: { type: 'DAILY_CHECK' } }).error).toMatch(
      "target type can't change",
    )
  })

  it('archives and unarchives', () => {
    expect(call('tally_archive_habit', { habit: 'Stress', date: '2026-11-20' }).archived.archivedDate).toBe(
      '2026-11-20',
    )
    expect(call('tally_unarchive_habit', { habit: 'Stress' }).unarchived.archivedDate).toBeUndefined()
  })
})

describe('demo mode', () => {
  it('uses the demo data while demo mode is on and never the real data', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ demoMode: true }))
    expect(call('tally_get_day').error).toMatch('demo data is missing')

    const db = openDatabase(join(dir, 'demo.db'))
    new HabitStore(db, now).createHabit({
      name: 'Demo habit',
      kind: 'BUILD',
      target: { type: 'DAILY_CHECK' },
      startDate: '2026-11-01',
    })
    db.close()
    expect(call('tally_log', { habit: 'Demo habit' })).toMatchObject({ dataSource: 'demo' })
    expect(call('tally_log', { habit: 'Anki' }).error).toMatch('No habit matches')

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ demoMode: false }))
    expect(call('tally_get_day').dataSource).toBe('real')
    expect(call('tally_get_logs', { from: '2026-11-27', to: '2026-11-27' }).logs).toEqual([])
  })
})
