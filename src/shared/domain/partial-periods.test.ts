import { describe, expect, it } from 'vitest'
import { evaluateDay, isPartialPeriod } from './evaluate'
import type { HabitLog } from './habit'
import {
  comebacks,
  isBehindThisWeek,
  isOnPace,
  missedTwiceRuns,
  missState,
  openMissedTwiceRun,
} from './miss-twice'
import { summarizeWeek } from './review'
import { bestStreak, currentStreak, successRate } from './stats'
import { count, makeHabit, makeLogs } from './test-helpers'

const counts = (entries: Record<string, number>) =>
  makeLogs(Object.fromEntries(Object.entries(entries).map(([date, n]) => [date, count(n)])))

describe('the Basketball case: a weekly goal that starts on a Friday', () => {
  // At least 3 per week, from Fri Nov 27. Today is Thu Dec 10.
  const basketball = makeHabit({ type: 'WEEKLY_GOAL', min: 3 }, { startDate: '2026-11-27' })
  const TODAY = '2026-12-10'
  // Week of Nov 23 (3 tracked days): 1. Week of Nov 30: 1. This week: Tue 8, and maybe Thu 10.
  const beforeToday = counts({ '2026-11-29': 1, '2026-12-06': 1, '2026-12-08': 1 })
  const withToday = counts({ '2026-11-29': 1, '2026-12-06': 1, '2026-12-08': 1, '2026-12-10': 1 })

  it('does not score the partial first week as a miss', () => {
    expect(isPartialPeriod(basketball, '2026-11-23', '2026-11-29')).toBe(true)
    expect(evaluateDay(basketball, beforeToday, '2026-11-29', TODAY)).toBe('partial')
    expect(evaluateDay(basketball, beforeToday, '2026-12-06', TODAY)).toBe('fail')
  })

  it('leaves the partial week out of streaks, success rates and runs of misses', () => {
    expect(successRate(basketball, withToday, '2026-11-27', TODAY, TODAY)).toMatchObject({
      successes: 0,
      scored: 1,
    })
    expect(currentStreak(basketball, withToday, TODAY)).toBe(0)
    expect(missedTwiceRuns(basketball, withToday, '2026-11-01', TODAY, TODAY)).toEqual([])
    expect(openMissedTwiceRun(basketball, withToday, TODAY, TODAY)).toBeNull()
  })

  it('is behind on Thursday with 1 of 3', () => {
    expect(isBehindThisWeek(basketball, beforeToday, TODAY)).toBe(true)
    expect(missState(basketball, beforeToday, TODAY)).toBe('behind')
  })

  it('is on track on Thursday with 2 of 3, not missed', () => {
    expect(isOnPace(basketball, withToday, TODAY)).toBe(true)
    expect(missState(basketball, withToday, TODAY)).toBe('ok')
  })

  it('reaching the goal in a partial week still counts as a success', () => {
    const logs = counts({ '2026-11-27': 1, '2026-11-28': 1, '2026-11-29': 1 })
    expect(evaluateDay(basketball, logs, '2026-11-29', TODAY)).toBe('success')
    expect(bestStreak(basketball, logs, TODAY)).toBe(1)
  })

  it('is never behind during its partial first week', () => {
    // Sat Nov 28, nothing logged yet: the week can't be missed, so it can't be behind.
    expect(isBehindThisWeek(basketball, counts({}), '2026-11-28')).toBe(false)
  })
})

describe('a weekly goal that starts on a Monday', () => {
  const gym = makeHabit({ type: 'WEEKLY_GOAL', min: 3 }, { startDate: '2026-11-30' })

  it('counts its first, full week normally', () => {
    const logs = counts({ '2026-12-01': 1 })
    expect(isPartialPeriod(gym, '2026-11-30', '2026-12-06')).toBe(false)
    expect(evaluateDay(gym, logs, '2026-12-06', '2026-12-08')).toBe('fail')
    expect(missState(gym, logs, '2026-12-08')).toBe('missed-once')
  })
})

describe('a schedule that starts mid-week', () => {
  it('is a full week when the habit covers every scheduled day', () => {
    // Fridays to Sundays, from Wed Nov 25: the week of Nov 23 has all its scheduled days.
    const weekend = makeHabit(
      { type: 'WEEKLY_GOAL', min: 2 },
      { startDate: '2026-11-25', activeDays: ['FRI', 'SAT', 'SUN'] },
    )
    expect(isPartialPeriod(weekend, '2026-11-23', '2026-11-29')).toBe(false)
    expect(evaluateDay(weekend, counts({}), '2026-11-29', '2026-12-01')).toBe('fail')
  })
})

describe('a weekly goal archived mid-week', () => {
  const archived = makeHabit(
    { type: 'WEEKLY_GOAL', min: 3 },
    { startDate: '2026-11-02', archivedDate: '2026-11-18' },
  )

  it('does not score its last, partial week as a miss', () => {
    expect(evaluateDay(archived, counts({}), '2026-11-17', '2026-12-01')).toBe('partial')
    expect(successRate(archived, counts({}), '2026-11-02', '2026-11-17', '2026-12-01')).toMatchObject({
      scored: 2,
    })
  })

  it('has no open period to be on pace in', () => {
    expect(isOnPace(archived, counts({ '2026-11-16': 1 }), '2026-11-18')).toBe(false)
  })
})

describe('a monthly goal that starts mid-month', () => {
  // At least 2 per month, from Nov 15.
  const video = makeHabit({ type: 'MONTHLY_GOAL', min: 2 }, { startDate: '2026-11-15' })

  it('skips the partial first month and scores the next one normally', () => {
    const logs = counts({ '2026-11-20': 1 })
    expect(evaluateDay(video, logs, '2026-11-30', '2027-01-05')).toBe('partial')
    expect(evaluateDay(video, logs, '2026-12-31', '2027-01-05')).toBe('fail')
    expect(missState(video, logs, '2027-01-05')).toBe('missed-once')
    expect(comebacks(video, counts({ '2026-12-01': 2 }), '2026-11-01', '2027-01-05', '2027-01-05')).toBe(0)
  })

  it('counts the partial month as a success when the goal is reached', () => {
    expect(evaluateDay(video, counts({ '2026-11-20': 2 }), '2026-11-30', '2026-12-05')).toBe('success')
  })
})

describe('isOnPace for monthly goals', () => {
  // At least 4 per month. One logged so far.
  const goal = makeHabit({ type: 'MONTHLY_GOAL', min: 4 }, { startDate: '2026-12-01' })
  const logs = counts({ '2026-12-02': 1 })

  it('is on pace while the goal can still be reached once a day', () => {
    // Dec 29, 30 and 31 left: 1 + 3 = 4.
    expect(isOnPace(goal, logs, '2026-12-29')).toBe(true)
    // Only Dec 30 and 31 left: 1 + 2 < 4.
    expect(isOnPace(goal, logs, '2026-12-30')).toBe(false)
  })

  it('is not on pace with nothing logged, before the start, or once reached', () => {
    expect(isOnPace(goal, counts({}), '2026-12-10')).toBe(false)
    expect(isOnPace(goal, logs, '2026-11-30')).toBe(false)
    expect(isOnPace(goal, counts({ '2026-12-02': 4 }), '2026-12-10')).toBe(false)
  })

  it('never applies to habits scored by the day', () => {
    expect(isOnPace(makeHabit({ type: 'DAILY_CHECK' }), counts({}), '2026-12-10')).toBe(false)
  })
})

describe('an older run of misses against an on-pace week', () => {
  // Full weeks from Nov 2: missed the weeks of Nov 16 and Nov 23.
  const goal = makeHabit({ type: 'WEEKLY_GOAL', min: 3 }, { startDate: '2026-11-02' })
  const history = { '2026-11-03': 3, '2026-11-10': 3 }

  it('shows missed twice until something is logged this week', () => {
    expect(missState(goal, counts(history), '2026-12-01')).toBe('missed-twice')
    expect(missState(goal, counts({ ...history, '2026-12-01': 1 }), '2026-12-01')).toBe('ok')
  })

  it('keeps missed twice when this week is behind', () => {
    // Thursday Dec 3 with 1 of 3: behind comes first.
    expect(missState(goal, counts({ ...history, '2026-11-30': 1 }), '2026-12-03')).toBe('behind')
  })

  it('agrees in the weekly review', () => {
    const logs: HabitLog[] = Object.entries({ ...history, '2026-12-01': 1 }).map(([date, n]) => ({
      habitId: goal.id,
      date: date as HabitLog['date'],
      value: count(n),
    }))
    const [onPace] = summarizeWeek([goal], logs, '2026-11-30', '2026-12-01')
    expect(onPace?.missedTwice).toBeNull()
    const [notYet] = summarizeWeek([goal], logs.slice(0, 2), '2026-11-30', '2026-12-01')
    expect(notYet?.missedTwice).toBe('still-open')
  })
})

describe('a weekly limit that starts mid-week', () => {
  // At most 2 per week, from Fri Nov 27.
  const bread = makeHabit({ type: 'WEEKLY_LIMIT', max: 2 }, { kind: 'BREAK', startDate: '2026-11-27' })

  it('counts the partial week as a success when within the limit', () => {
    expect(missState(bread, counts({ '2026-11-28': 1 }), '2026-12-01')).toBe('ok')
  })

  it('still counts going over the limit in a partial week as a miss', () => {
    expect(missState(bread, counts({ '2026-11-27': 1, '2026-11-28': 2 }), '2026-12-01')).toBe('missed-once')
  })
})
