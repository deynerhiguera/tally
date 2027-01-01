// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Habit } from '@shared/domain/habit'
import { openDatabase } from '../main/db/database'
import { HabitStore } from '@shared/store/habit-store'
import { createStoreAccess } from './store-access'
import { createTallyTools, resolveHabit, toToolResult, type TallyTool } from './tally-tools'

// Friday 2026-11-27, 10:00.
const now = () => new Date(2026, 10, 27, 10, 0)
let dir: string
let tools: Map<string, TallyTool>

/** Runs a tool and returns its result as Claude would read it. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const tool = tools.get(name)
  if (!tool) throw new Error(`No tool ${name}`)
  const result = await toToolResult(tool, args)
  const text = result.content[0]?.text ?? ''
  return 'isError' in result ? { error: text } : JSON.parse(text)
}

async function seed(file: string) {
  const db = await openDatabase(join(dir, file))
  const store = new HabitStore(db, now)
  const anki = await store.createHabit({
    name: 'Anki review',
    kind: 'BUILD',
    target: { type: 'DAILY_CHECK' },
    startDate: '2026-11-01',
  })
  await store.createHabit({
    name: 'Basketball',
    kind: 'BUILD',
    target: { type: 'WEEKLY_GOAL', min: 3 },
    startDate: '2026-11-01',
    area: 'ATHLETE',
  })
  await store.createHabit({
    name: 'YouTube video',
    kind: 'BUILD',
    target: { type: 'MONTHLY_GOAL', min: 1 },
    startDate: '2026-11-01',
  })
  await store.createHabit({
    name: 'Sweets',
    kind: 'BREAK',
    target: { type: 'WEEKLY_LIMIT', max: 2 },
    startDate: '2026-11-01',
  })
  await store.createHabit({
    name: 'Wake up',
    kind: 'BUILD',
    target: { type: 'TARGET_TIME', goal: '05:30' },
    startDate: '2026-11-01',
  })
  await store.createHabit({
    name: 'Stress',
    kind: 'BUILD',
    target: { type: 'DAILY_SCALE' },
    startDate: '2026-11-01',
  })
  await store.setLog({ habitId: anki.id, date: '2026-11-25', value: { type: 'CHECK', done: true } })
  await store.setLog({ habitId: anki.id, date: '2026-11-26', value: { type: 'CHECK', done: true } })
  await db.close()
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tally-mcp-'))
  await seed('tally.db')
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

  it('finds by id, exact name and a unique part of the name', async () => {
    expect(resolveHabit(habits, 'b').name).toBe('Gym stretching')
    expect(resolveHabit(habits, 'gym').id).toBe('a')
    expect(resolveHabit(habits, 'stretch').id).toBe('b')
  })

  it('prefers the habit that is not archived', async () => {
    expect(resolveHabit(habits, 'youtube').id).toBe('d')
  })

  it('still finds an archived habit when it is the only match', async () => {
    expect(resolveHabit(habits, 'old').id).toBe('e')
  })

  it('explains missing and ambiguous matches', async () => {
    expect(() => resolveHabit(habits, 'swim')).toThrow('No habit matches "swim"')
    expect(() => resolveHabit([habit('x', 'Read a book'), habit('y', 'Read news')], 'read')).toThrow(
      'matches several habits',
    )
  })
})

describe('read tools', () => {
  it('lists the habits of today with status and progress', async () => {
    const day = await call('tally_get_day')
    expect(day).toMatchObject({ date: '2026-11-27', isToday: true, dataSource: 'real' })
    const byName = Object.fromEntries(day.habits.map((h: { name: string }) => [h.name, h]))
    expect(byName['Anki review']).toMatchObject({ status: 'pending (still open)' })
    expect(byName['Basketball']).toMatchObject({ progress: '0 of 3 this week', area: 'ATHLETE' })
    expect(byName['YouTube video']).toMatchObject({ progress: '0 of 1 this month' })
    expect(byName['Sweets']).toMatchObject({ progress: '0 of 2 this week' })
  })

  it('shows a past day', async () => {
    const day = await call('tally_get_day', { date: '2026-11-26' })
    expect(day.isToday).toBe(false)
    expect(day.habits[0]).toMatchObject({
      name: 'Anki review',
      status: 'success',
      logged: { type: 'CHECK', done: true },
    })
  })

  it('lists habits, with archived ones only when asked', async () => {
    await call('tally_archive_habit', { habit: 'Stress' })
    expect((await call('tally_list_habits')).habits).toHaveLength(5)
    expect((await call('tally_list_habits', { includeArchived: true })).habits).toHaveLength(6)
  })

  it('gives streaks and success rates', async () => {
    const stats = await call('tally_get_habit_stats', { habit: 'anki' })
    expect(stats).toMatchObject({ unit: 'day', currentStreak: 2, bestStreak: 2 })
    expect(stats.recentLogs).toHaveLength(2)
    expect((await call('tally_get_habit_stats', { habit: 'youtube' })).unit).toBe('month')
  })

  it('lists logs in a range, optionally for one habit', async () => {
    expect((await call('tally_get_logs', { from: '2026-11-01', to: '2026-11-30' })).logs).toHaveLength(2)
    expect(
      (await call('tally_get_logs', { from: '2026-11-26', to: '2026-11-30', habit: 'Anki' })).logs,
    ).toEqual([expect.objectContaining({ date: '2026-11-26', habit: 'Anki review' })])
    expect((await call('tally_get_logs', { from: '2026-11-30', to: '2026-11-01' })).error).toMatch(
      'from must be',
    )
    expect((await call('tally_get_logs', { from: '2025-01-01', to: '2026-11-01' })).error).toMatch(
      'at most 366',
    )
  })
})

describe('logging', () => {
  it('logs each kind of value from the friendly fields', async () => {
    expect(await call('tally_log', { habit: 'Anki' })).toMatchObject({
      status: 'success',
      logged: { done: true },
    })
    expect(await call('tally_log', { habit: 'Basketball', count: 1, note: 'Pickup game' })).toMatchObject({
      progress: '1 of 3 this week',
      logged: { type: 'COUNT', count: 1, note: 'Pickup game' },
    })
    expect(await call('tally_log', { habit: 'YouTube', count: 1 })).toMatchObject({ status: 'success' })
    expect(await call('tally_log', { habit: 'Wake up', time: '05:42' })).toMatchObject({
      status: 'fail',
      progress: '12 min late',
    })
    expect(await call('tally_log', { habit: 'Stress', level: 2 })).toMatchObject({
      status: 'logged (trend only)',
    })
  })

  it('asks for the right field and rejects bad values', async () => {
    expect((await call('tally_log', { habit: 'Wake up' })).error).toMatch('pass "time"')
    expect((await call('tally_log', { habit: 'Stress', level: 7 })).error).toMatch('level must be 1 to 5')
  })

  it('refuses future days and days the habit is not active', async () => {
    expect((await call('tally_log', { habit: 'Anki', date: '2026-11-28' })).error).toMatch(
      'today or past days',
    )
    expect((await call('tally_log', { habit: 'Anki', date: '2026-10-15' })).error).toMatch('not active')
  })

  it('clears a log', async () => {
    expect(await call('tally_clear_log', { habit: 'Anki', date: '2026-11-26' })).toMatchObject({
      cleared: true,
    })
    expect((await call('tally_get_habit_stats', { habit: 'Anki' })).recentLogs).toHaveLength(1)
  })
})

describe('never miss twice', () => {
  it('lists runs of misses, comebacks and what needs attention today', async () => {
    const result = await call('tally_get_missed_twice')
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

  it('counts comebacks in the range', async () => {
    await call('tally_log', { habit: 'Wake up', date: '2026-11-24', time: '05:00' })
    await call('tally_log', { habit: 'Wake up', date: '2026-11-26', time: '05:00' })
    const result = await call('tally_get_missed_twice', { from: '2026-11-25', to: '2026-11-27' })
    expect(result.comebacks).toContainEqual({ habit: 'Wake up', unit: 'day', count: 1 })
    expect(result.needsAttentionToday).not.toContainEqual(expect.objectContaining({ habit: 'Wake up' }))
  })

  it('judges weekly limits per week', async () => {
    await call('tally_log', { habit: 'Sweets', date: '2026-11-11', count: 3 })
    await call('tally_log', { habit: 'Sweets', date: '2026-11-17', count: 3 })
    const result = await call('tally_get_missed_twice')
    expect(result.missedTwice).toContainEqual(
      expect.objectContaining({
        habit: 'Sweets',
        unit: 'week',
        runs: [{ start: '2026-11-09', end: '2026-11-22', misses: 2 }],
      }),
    )
    expect(result.comebacks).toContainEqual({ habit: 'Sweets', unit: 'week', count: 0 })
  })

  it('leaves archived habits out', async () => {
    await call('tally_archive_habit', { habit: 'Wake up', date: '2026-11-27' })
    await call('tally_archive_habit', { habit: 'Anki', date: '2026-11-26' })
    const result = await call('tally_get_missed_twice')
    const names = (list: { habit: string }[]) => list.map((entry) => entry.habit)
    expect(names(result.missedTwice)).not.toContain('Anki review')
    expect(names(result.comebacks)).not.toContain('Anki review')
    expect(names(result.needsAttentionToday)).not.toContain('Wake up')
    expect(names(result.missedTwice)).toContain('Basketball')
  })

  it('validates the range', async () => {
    expect((await call('tally_get_missed_twice', { from: '2026-11-27', to: '2026-11-01' })).error).toMatch(
      'from must be',
    )
    expect((await call('tally_get_missed_twice', { from: '2025-01-01', to: '2026-11-01' })).error).toMatch(
      '366',
    )
  })
})

describe('weekly reviews', () => {
  it('saves a review for the week of any date, merging answers', async () => {
    expect(await call('tally_save_review', { committed: 'Anki every day' })).toMatchObject({
      saved: { weekStart: '2026-11-23', committed: 'Anki every day', missedTwice: '', needsChange: '' },
    })
    expect(
      (await call('tally_save_review', { week: '2026-11-25', needsChange: ' Earlier nights ' })).saved,
    ).toEqual({
      weekStart: '2026-11-23',
      committed: 'Anki every day',
      missedTwice: '',
      needsChange: 'Earlier nights',
    })
    await call('tally_save_review', { week: '2026-11-16', missedTwice: 'Basketball' })
    expect((await call('tally_save_review', { week: '2026-11-30', committed: 'x' })).error).toMatch(
      'this week or past',
    )
  })

  it('lists reviews newest first with the stats of each week', async () => {
    await call('tally_save_review', { week: '2026-11-16', committed: 'Start' })
    await call('tally_save_review', { committed: 'Anki every day' })
    const { reviews } = await call('tally_get_reviews')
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
    expect((await call('tally_get_reviews', { limit: 1 })).reviews).toHaveLength(1)
    expect((await call('tally_get_reviews', { from: '2026-11-23' })).reviews).toHaveLength(1)
    expect((await call('tally_get_reviews', { to: '2026-11-22' })).reviews).toHaveLength(1)
  })

  it('deletes a review when every answer is cleared', async () => {
    await call('tally_save_review', { committed: 'Anki' })
    expect(await call('tally_save_review', { committed: '' })).toMatchObject({
      weekStart: '2026-11-23',
      deleted: true,
    })
    expect((await call('tally_get_reviews')).reviews).toEqual([])
  })
})

describe('minimum version', () => {
  it('sets a minimum version and returns it from the habit tools', async () => {
    const updated = await call('tally_update_habit', { habit: 'Anki', minimumVersion: '10 cards' })
    expect(updated.updated.minimumVersion).toBe('10 cards')
    expect((await call('tally_list_habits')).habits[0]).toMatchObject({
      name: 'Anki review',
      minimumVersion: '10 cards',
    })
    expect((await call('tally_get_day')).habits[0]).toMatchObject({ minimumVersion: '10 cards' })
    const created = await call('tally_create_habit', {
      name: 'Read',
      target: { type: 'DAILY_CHECK' },
      minimumVersion: '1 page',
    })
    expect(created.created.minimumVersion).toBe('1 page')
    expect(
      (await call('tally_update_habit', { habit: 'Anki', minimumVersion: null })).updated.minimumVersion,
    ).toBeUndefined()
    expect((await call('tally_update_habit', { habit: 'Sweets', minimumVersion: '1' })).error).toMatch(
      'minimum version',
    )
  })

  it('logs full or minimum, and splits them in the stats', async () => {
    expect(await call('tally_log', { habit: 'Anki', effort: 'minimum' })).toMatchObject({
      status: 'success',
      logged: { type: 'CHECK', done: true, effort: 'MINIMUM' },
    })
    expect((await call('tally_log', { habit: 'Basketball', count: 1, effort: 'full' })).logged).toEqual({
      type: 'COUNT',
      count: 1,
    })
    expect((await call('tally_get_habit_stats', { habit: 'Anki' })).fullVsMinimumLast30Days).toEqual({
      full: 2,
      minimum: 1,
    })
    expect(await call('tally_get_habit_stats', { habit: 'Sweets' })).not.toHaveProperty(
      'fullVsMinimumLast30Days',
    )
  })

  it('refuses minimum on habits that cannot have one, and on an undone check', async () => {
    expect((await call('tally_log', { habit: 'Sweets', count: 1, effort: 'minimum' })).error).toMatch(
      'minimum',
    )
    expect((await call('tally_log', { habit: 'Anki', done: false, effort: 'minimum' })).error).toMatch(
      'Minimum',
    )
  })
})

describe('focus habit', () => {
  it('sets the focus habit and reports its progress and reward', async () => {
    await call('tally_update_habit', { habit: 'Anki', reward: 'New headphones' })
    expect(await call('tally_set_focus', { habit: 'Anki', startDate: '2026-11-25' })).toMatchObject({
      focus: { habit: 'Anki review', startDate: '2026-11-25' },
    })
    expect(await call('tally_get_focus')).toMatchObject({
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
    expect((await call('tally_list_habits')).habits[0].reward).toBe('New headphones')
    expect((await call('tally_set_focus', { habit: 'Anki', startDate: '2026-11-28' })).error).toMatch(
      'today at the latest',
    )
  })

  it('decides on the focus habit, defaulting to the month that is due', async () => {
    await call('tally_set_focus', { habit: 'Anki', startDate: '2026-11-01' })
    expect((await call('tally_decide_focus', { decision: 'keep' })).error).toMatch('No focus decision is due')
    expect((await call('tally_decide_focus', { decision: 'adjust', month: '2026-11' })).error).toMatch(
      'Say what changes',
    )
    expect(
      await call('tally_decide_focus', { decision: 'adjust', month: '2026-11', note: 'Mornings' }),
    ).toMatchObject({
      decided: { month: '2026-11', decision: 'ADJUST', note: 'Mornings' },
      focusHabit: 'Anki review',
    })
    expect(
      await call('tally_decide_focus', { decision: 'replace', month: '2026-11', newHabit: 'Basketball' }),
    ).toMatchObject({ decided: { decision: 'REPLACE' }, focusHabit: 'Basketball' })
    const focus = await call('tally_get_focus')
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
  const create = async (title: string, extra: Record<string, unknown> = {}) =>
    await call('tally_create_goal', { title, difficulty: 'hard', funded: true, ...extra })

  it('creates goals, links habits and lists them with streaks and rules', async () => {
    expect((await create('C1 English', { why: 'Abroad' })).created).toMatchObject({
      title: 'C1 English',
      difficulty: 'HARD',
      why: 'Abroad',
      feeling: '',
      year: 2026,
      funded: true,
    })
    await create('Dunk', { year: 2027, difficulty: 'impossible', funded: false })
    expect(await call('tally_link_habit', { habit: 'Anki', goal: 'English' })).toMatchObject({
      habit: 'Anki review',
      goal: 'C1 English',
    })
    expect(
      (await call('tally_add_goal_rule', { goal: 'C1', if: 'If I travel', then: 'then 5 cards' })).added,
    ).toMatchObject({
      if: 'If I travel',
      then: 'then 5 cards',
      quarter: 4,
    })
    await call('tally_add_goal_rule', { goal: 'C1', if: 'If sick', then: 'then 1 card', quarter: null })

    // Updating the habit keeps its goal link.
    await call('tally_update_habit', { habit: 'Anki', description: 'Every morning' })
    const list = await call('tally_list_goals')
    expect(list).toMatchObject({ year: 2026, funded: '1 of 5' })
    expect(list.goals).toHaveLength(1)
    expect(list.goals[0].habits).toEqual([{ name: 'Anki review', currentStreak: 2, unit: 'day' }])
    expect(list.goals[0].rules[1]).toEqual({ id: expect.any(String), if: 'If sick', then: 'then 1 card' })
    expect((await call('tally_list_goals', { year: 2027 })).goals[0]).toMatchObject({
      title: 'Dunk',
      difficulty: 'IMPOSSIBLE',
    })

    await call('tally_archive_habit', { habit: 'Anki' })
    expect((await call('tally_list_goals')).goals[0].habits).toEqual([
      { name: 'Anki review', archived: true },
    ])
  })

  it('updates, unlinks and deletes goals and rules', async () => {
    await create('C1 English')
    await call('tally_link_habit', { habit: 'Anki', goal: 'C1 English' })
    expect(
      (await call('tally_update_goal', { goal: 'C1', difficulty: 'easy', feeling: 'Free' })).updated,
    ).toMatchObject({
      title: 'C1 English',
      difficulty: 'EASY',
      feeling: 'Free',
    })
    expect((await call('tally_update_goal', { goal: 'C1', title: 'C2 English' })).updated.difficulty).toBe(
      'EASY',
    )
    const rule = (await call('tally_add_goal_rule', { goal: 'C2', if: 'a', then: 'b' })).added
    expect(await call('tally_remove_goal_rule', { rule: rule.id })).toMatchObject({ removed: rule.id })
    expect((await call('tally_remove_goal_rule', { rule: rule.id })).error).toMatch('does not exist')

    expect(await call('tally_link_habit', { habit: 'Anki', goal: null })).toMatchObject({ goal: null })
    await call('tally_link_habit', { habit: 'Anki', goal: 'C2' })
    expect(await call('tally_delete_goal', { goal: 'C2' })).toMatchObject({
      deleted: { title: 'C2 English' },
    })
    expect((await call('tally_list_goals')).goals).toEqual([])
    expect((await call('tally_list_habits')).habits[0]).not.toHaveProperty('goalId')
  })

  it('refuses a 6th funded goal and unclear goal names', async () => {
    for (const title of ['Goal A', 'Goal B', 'Goal C', 'Goal D', 'Goal E']) await create(title)
    expect((await create('Goal F')).error).toBe(
      'You already have 5 funded goals for 2026. Unfund one before funding another.',
    )
    expect((await create('Goal F', { funded: false })).created.funded).toBe(false)
    expect((await call('tally_update_goal', { goal: 'Goal F', funded: true })).error).toMatch(
      'already have 5',
    )
    expect((await call('tally_update_goal', { goal: 'Goal', funded: false })).error).toMatch(
      'matches several goals',
    )
    expect((await call('tally_delete_goal', { goal: 'Marathon' })).error).toMatch('No goal matches')
    expect(await call('tally_delete_goal', { goal: 'goal a' })).toMatchObject({
      deleted: { title: 'Goal A' },
    })
  })
})

describe('managing habits', () => {
  it('creates a habit with a sensible kind and start date', async () => {
    const limit = await call('tally_create_habit', { name: 'TV', target: { type: 'DAILY_LIMIT', max: 1 } })
    expect(limit.created).toMatchObject({
      kind: 'BREAK',
      startDate: '2026-11-27',
      targetText: 'at most 1 per day',
    })
    const goal = await call('tally_create_habit', {
      name: 'Short-form post',
      target: { type: 'MONTHLY_GOAL', min: 1 },
      area: 'BRAND',
      startDate: '2026-12-01',
    })
    expect(goal.created).toMatchObject({ kind: 'BUILD', area: 'BRAND', startDate: '2026-12-01' })
  })

  it('validates new habits with the app rules', async () => {
    expect(
      (await call('tally_create_habit', { name: 'Bad', target: { type: 'WEEKLY_GOAL', min: 0 } })).error,
    ).toMatch('Weekly goal')
  })

  it('edits only the given fields and keeps the target type', async () => {
    const updated = await call('tally_update_habit', {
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
    expect((await call('tally_update_habit', { habit: 'Sweets', area: null })).updated.area).toBeUndefined()
    expect(
      (await call('tally_update_habit', { habit: 'Sweets', target: { type: 'DAILY_CHECK' } })).error,
    ).toMatch("target type can't change")
  })

  it('archives and unarchives', async () => {
    expect(
      (await call('tally_archive_habit', { habit: 'Stress', date: '2026-11-20' })).archived.archivedDate,
    ).toBe('2026-11-20')
    expect((await call('tally_unarchive_habit', { habit: 'Stress' })).unarchived.archivedDate).toBeUndefined()
  })
})

describe('demo mode', () => {
  it('uses the demo data while demo mode is on and never the real data', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ demoMode: true }))
    expect((await call('tally_get_day')).error).toMatch('demo data is missing')

    const db = await openDatabase(join(dir, 'demo.db'))
    await new HabitStore(db, now).createHabit({
      name: 'Demo habit',
      kind: 'BUILD',
      target: { type: 'DAILY_CHECK' },
      startDate: '2026-11-01',
    })
    await db.close()
    expect(await call('tally_log', { habit: 'Demo habit' })).toMatchObject({ dataSource: 'demo' })
    expect((await call('tally_log', { habit: 'Anki' })).error).toMatch('No habit matches')

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ demoMode: false }))
    expect((await call('tally_get_day')).dataSource).toBe('real')
    expect((await call('tally_get_logs', { from: '2026-11-27', to: '2026-11-27' })).logs).toEqual([])
  })
})

describe('recovery', () => {
  it('starts a period, shows it in stats, lists it and brings habits back', async () => {
    const started = await call('tally_start_recovery', {
      startDate: '2026-11-25',
      note: 'Flu',
      habits: [{ habit: 'anki' }, { habit: 'basketball' }],
    })
    expect(started.started).toMatchObject({
      startDate: '2026-11-25',
      open: true,
      note: 'Flu',
      habits: [
        { habit: 'Anki review', mode: 'PAUSED' },
        { habit: 'Basketball', mode: 'PAUSED' },
      ],
    })
    expect((await call('tally_list_habits')).habits[0]).toMatchObject({ recoveryToday: 'PAUSED' })
    const day = await call('tally_get_day')
    expect(day.habits.find((h: { name: string }) => h.name === 'Anki review').status).toMatch(/paused/i)
    expect(
      (await call('tally_start_recovery', { startDate: '2026-11-26', habits: [{ habit: 'sweets' }] })).error,
    ).toContain('already open')

    const ended = await call('tally_end_recovery', { habits: ['anki'], resumeDate: '2026-11-27' })
    expect(ended.recovery.habits).toEqual([
      expect.objectContaining({ habit: 'Anki review', endDate: '2026-11-26' }),
      expect.not.objectContaining({ endDate: expect.anything() }),
    ])
    expect((await call('tally_list_recoveries')).recoveries).toHaveLength(1)
    expect((await call('tally_end_recovery', { habits: ['anki'], periodId: 'nope' })).error).toContain(
      'no open recovery period',
    )
  })

  it('asks for a minimum version before Minimum', async () => {
    expect(
      (await call('tally_start_recovery', { habits: [{ habit: 'anki', mode: 'MINIMUM' }] })).error,
    ).toContain('no minimum version')
  })

  it('saves a recovery review', async () => {
    const saved = await call('tally_save_review', { committed: 'Tired', mode: 'RECOVERY' })
    expect(saved.saved).toMatchObject({ committed: 'Tired', mode: 'RECOVERY' })
  })
})
