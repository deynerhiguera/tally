import { describe, expect, it } from 'vitest'
import type { HabitLog } from './habit'
import { missState, openMissedTwiceRun } from './miss-twice'
import { indexLogs } from './evaluate'
import { isEmptyReview, summarizeWeek, validateReview, type WeeklyReview } from './review'
import { makeHabit } from './test-helpers'

const review: WeeklyReview = {
  weekStart: '2026-11-23',
  committed: 'Anki every day',
  missedTwice: '',
  needsChange: 'Earlier bedtime',
}

describe('validateReview', () => {
  it('accepts a review of a week starting Monday', () => {
    expect(validateReview(review)).toEqual([])
  })

  it('rejects a week that does not start on Monday and answers that are too long', () => {
    expect(validateReview({ ...review, weekStart: '2026-11-24', committed: 'x'.repeat(2001) })).toEqual([
      'weekStart must be a Monday.',
      'committed must be at most 2000 characters.',
    ])
  })
})

describe('isEmptyReview', () => {
  it('is empty when every answer is blank', () => {
    expect(isEmptyReview({ ...review, committed: ' ', needsChange: '\n' })).toBe(true)
    expect(isEmptyReview(review)).toBe(false)
  })
})

describe('summarizeWeek', () => {
  // Week of Mon Nov 23; today Fri Nov 27.
  const TODAY = '2026-11-27'
  const anki = makeHabit({ type: 'DAILY_CHECK' }, { id: 'anki', startDate: '2026-11-16' })
  const gym = makeHabit({ type: 'WEEKLY_GOAL', min: 3 }, { id: 'gym', startDate: '2026-11-02' })
  const sweets = makeHabit(
    { type: 'DAILY_LIMIT', max: 1 },
    { id: 'sweets', kind: 'BREAK', startDate: '2026-11-02' },
  )
  const later = makeHabit({ type: 'DAILY_CHECK' }, { id: 'later', startDate: '2026-12-01' })
  const gone = makeHabit(
    { type: 'DAILY_CHECK' },
    { id: 'gone', startDate: '2026-11-01', archivedDate: '2026-11-20' },
  )
  const logs: HabitLog[] = [
    { habitId: 'anki', date: '2026-11-21', value: { type: 'CHECK', done: true } },
    // 22 missed, 23 done (comeback), 24 done (minimum), 25 and 26 missed.
    { habitId: 'anki', date: '2026-11-23', value: { type: 'CHECK', done: true } },
    { habitId: 'anki', date: '2026-11-24', value: { type: 'CHECK', done: true, effort: 'MINIMUM' } },
    { habitId: 'gym', date: '2026-11-24', value: { type: 'COUNT', count: 2 } },
  ]

  it('summarizes each habit active that week', () => {
    const weeks = summarizeWeek([anki, gym, sweets, later, gone], logs, '2026-11-23', TODAY)
    expect(weeks.map((week) => week.habit.id)).toEqual(['anki', 'gym', 'sweets'])
    expect(weeks[0]).toMatchObject({
      unit: 'day',
      successes: 2,
      scored: 4,
      efforts: { full: 1, minimum: 1 },
      missedTwice: 'this-week',
      comebacks: 1,
    })
    expect(weeks[0]).not.toHaveProperty('weekTotal')
    expect(weeks[1]).toMatchObject({
      unit: 'week',
      successes: 0,
      scored: 0,
      weekTotal: 2,
      // Missed the three weeks before, but 2 of 3 on Friday is on pace: the old run doesn't count.
      missedTwice: null,
    })
    expect(weeks[2]).toMatchObject({ successes: 4, scored: 4, comebacks: 0, missedTwice: null })
    expect(weeks[2]).not.toHaveProperty('efforts')
  })

  it('is empty for a week in the future', () => {
    expect(summarizeWeek([anki], logs, '2026-11-30', TODAY)).toEqual([])
  })
})

describe('missed twice runs still open from last week', () => {
  // Monday Dec 7: Anki done Thursday Dec 3, missed Friday to Sunday.
  const MONDAY = '2026-12-07'
  const anki = makeHabit({ type: 'DAILY_CHECK' }, { id: 'anki', startDate: '2026-11-30' })
  const done = (date: string): HabitLog => ({
    habitId: 'anki',
    date: date as HabitLog['date'],
    value: { type: 'CHECK', done: true },
  })
  const logs = ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03'].map(done)

  it('shows the run as still open, agreeing with Today', () => {
    const [week] = summarizeWeek([anki], logs, MONDAY, MONDAY)
    expect(week?.missedTwice).toBe('still-open')
    expect(missState(anki, indexLogs(logs), MONDAY)).toBe('missed-twice')
    expect(openMissedTwiceRun(anki, indexLogs(logs), MONDAY, MONDAY)).toEqual({
      start: '2026-12-04',
      end: '2026-12-06',
      misses: 3,
      unit: 'day',
    })
    // Last week's review shows the same run as a run of that week.
    expect(summarizeWeek([anki], logs, '2026-11-30', MONDAY)[0]?.missedTwice).toBe('this-week')
  })

  it('clears it once the habit is done in the new week, and grows it on a new miss', () => {
    const withMonday = [...logs, done(MONDAY)]
    expect(summarizeWeek([anki], withMonday, MONDAY, MONDAY)[0]?.missedTwice).toBeNull()
    expect(summarizeWeek([anki], logs, MONDAY, '2026-12-08')[0]?.missedTwice).toBe('this-week')
  })

  it('needs two misses in a row', () => {
    const oneMiss = [...logs, done('2026-12-04'), done('2026-12-05')]
    expect(summarizeWeek([anki], oneMiss, MONDAY, MONDAY)[0]?.missedTwice).toBeNull()
    expect(openMissedTwiceRun(anki, indexLogs(oneMiss), MONDAY, MONDAY)).toBeNull()
  })
})
