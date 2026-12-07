import { describe, expect, it } from 'vitest'
import { comebacks, isBehindThisWeek, missedTwiceRuns, missState, missUnit } from './miss-twice'
import { scoredPeriods } from './stats'
import { check, count, makeHabit, makeLogs } from './test-helpers'

// Friday.
const TODAY = '2026-11-27'
const daily = makeHabit({ type: 'DAILY_CHECK' }, { startDate: '2026-11-16' })
const weekly = makeHabit({ type: 'WEEKLY_GOAL', min: 3 }, { startDate: '2026-11-02' })
const done = (...dates: string[]) => makeLogs(Object.fromEntries(dates.map((date) => [date, check()])))

describe('missState', () => {
  it('is ok when the last decided day was done, skipping today while it is open', () => {
    expect(missState(daily, done('2026-11-26'), TODAY)).toBe('ok')
  })

  it('warns after one miss and flags two misses in a row', () => {
    expect(missState(daily, done('2026-11-25'), TODAY)).toBe('missed-once')
    expect(missState(daily, done('2026-11-24'), TODAY)).toBe('missed-twice')
    expect(missState(daily, done(), TODAY)).toBe('missed-twice')
  })

  it('skips days off in the schedule', () => {
    // Weekdays only: Sat 21 and Sun 22 are days off. Today is Tue 24, still open.
    const weekdays = { ...daily, activeDays: [...(['MON', 'TUE', 'WED', 'THU', 'FRI'] as const)] }
    // Missed Fri 20 and Mon 23: two misses in a row across the weekend.
    expect(missState(weekdays, done('2026-11-19'), '2026-11-24')).toBe('missed-twice')
    // Done Fri 20, missed Mon 23: only one.
    expect(missState(weekdays, done('2026-11-20'), '2026-11-24')).toBe('missed-once')
  })

  it('counts a limit that is already over today', () => {
    const limit = makeHabit({ type: 'DAILY_LIMIT', max: 1 }, { startDate: '2026-11-16', kind: 'BREAK' })
    expect(missState(limit, makeLogs({ '2026-11-26': count(3), [TODAY]: count(2) }), TODAY)).toBe(
      'missed-twice',
    )
  })

  it('is ok for habits that only track a trend, or have not started', () => {
    expect(missState(makeHabit({ type: 'DAILY_SCALE' }), makeLogs({}), TODAY)).toBe('ok')
    expect(missState({ ...daily, startDate: '2026-12-01' }, makeLogs({}), TODAY)).toBe('ok')
  })

  it('looks at weeks for weekly goals', () => {
    // Today Monday Nov 23: week of Nov 16 had 1 session, week of Nov 9 had 3.
    const logs = makeLogs({ '2026-11-10': count(3), '2026-11-17': count(1) })
    expect(missState(weekly, logs, '2026-11-23')).toBe('missed-once')
    expect(missState(weekly, makeLogs({ '2026-11-17': count(1) }), '2026-11-23')).toBe('missed-twice')
  })

  it('flags a weekly goal that is behind this week, before older misses', () => {
    expect(missState(weekly, makeLogs({}), TODAY)).toBe('behind')
  })
})

describe('isBehindThisWeek', () => {
  // Week of Mon Nov 23. ceil(3 × 3/7) = 2 by Thursday.
  it('is never behind before Thursday', () => {
    expect(isBehindThisWeek(weekly, makeLogs({}), '2026-11-25')).toBe(false)
  })

  it('is behind from Thursday when below pace', () => {
    expect(isBehindThisWeek(weekly, makeLogs({ '2026-11-24': count(1) }), '2026-11-26')).toBe(true)
    expect(isBehindThisWeek(weekly, makeLogs({ '2026-11-24': count(2) }), '2026-11-26')).toBe(false)
  })

  it('is behind when the goal can no longer be reached once a day', () => {
    // Sunday with 1 of 3: on pace (≥ 2)? No, and 1 + 1 day left < 3.
    const five = makeHabit({ type: 'WEEKLY_GOAL', min: 5 }, { startDate: '2026-11-02' })
    // Saturday, 3 of 5 (pace 3 is met) but only Sat and Sun left: 3 + 2 = 5, still reachable.
    expect(isBehindThisWeek(five, makeLogs({ '2026-11-24': count(3) }), '2026-11-28')).toBe(false)
    // Sunday, 3 of 5: 3 + 1 < 5.
    expect(isBehindThisWeek(five, makeLogs({ '2026-11-24': count(3) }), '2026-11-29')).toBe(true)
  })

  it('counts only active days left in the schedule', () => {
    const weekdaysOnly = { ...makeHabit({ type: 'WEEKLY_GOAL', min: 4 }, { startDate: '2026-11-02' }) }
    weekdaysOnly.activeDays = ['MON', 'TUE', 'WED', 'THU', 'FRI']
    // Friday, 2 of 4 (pace 2 met), but only Friday left: 2 + 1 < 4.
    expect(isBehindThisWeek(weekdaysOnly, makeLogs({ '2026-11-24': count(2) }), TODAY)).toBe(true)
  })

  it('is not behind once the goal is reached, on other habit types, or when inactive', () => {
    expect(isBehindThisWeek(weekly, makeLogs({ '2026-11-24': count(3) }), TODAY)).toBe(false)
    expect(isBehindThisWeek(daily, makeLogs({}), TODAY)).toBe(false)
    expect(isBehindThisWeek({ ...weekly, archivedDate: '2026-11-26' }, makeLogs({}), TODAY)).toBe(false)
  })
})

describe('missedTwiceRuns', () => {
  it('lists runs of two or more misses that overlap the range', () => {
    // Started Nov 16. Done: 16, 19, 20, 24. Missed: 17–18 (2), 21–23 (3), 25–26 (2).
    const logs = done('2026-11-16', '2026-11-19', '2026-11-20', '2026-11-24')
    expect(missedTwiceRuns(daily, logs, '2026-11-20', TODAY, TODAY)).toEqual([
      { start: '2026-11-21', end: '2026-11-23', misses: 3, unit: 'day' },
      { start: '2026-11-25', end: '2026-11-26', misses: 2, unit: 'day' },
    ])
    expect(missedTwiceRuns(daily, logs, '2026-11-01', '2026-11-18', TODAY)).toEqual([
      { start: '2026-11-17', end: '2026-11-18', misses: 2, unit: 'day' },
    ])
  })

  it('ignores single misses', () => {
    expect(
      missedTwiceRuns(
        daily,
        done('2026-11-16', '2026-11-18', '2026-11-20'),
        '2026-11-16',
        '2026-11-20',
        TODAY,
      ),
    ).toEqual([])
  })

  it('uses weeks for weekly goals', () => {
    // Weeks of Nov 2 and Nov 9 missed, Nov 16 done, Nov 23 open.
    const logs = makeLogs({ '2026-11-17': count(3) })
    expect(missedTwiceRuns(weekly, logs, '2026-11-01', TODAY, TODAY)).toEqual([
      { start: '2026-11-02', end: '2026-11-15', misses: 2, unit: 'week' },
    ])
  })
})

describe('comebacks', () => {
  it('counts a success right after a single miss, in the range', () => {
    // Started Nov 16. 16 ✓, 17 ✗, 18 ✓ (comeback), 19 ✗, 20 ✗, 21 ✓ (not one: two misses), 22 ✗, 23 ✓ (comeback).
    const logs = done('2026-11-16', '2026-11-18', '2026-11-21', '2026-11-23')
    expect(comebacks(daily, logs, '2026-11-16', TODAY, TODAY)).toBe(2)
    expect(comebacks(daily, logs, '2026-11-20', TODAY, TODAY)).toBe(1)
  })

  it('counts a success after a miss on the very first day', () => {
    expect(comebacks(daily, done('2026-11-17'), '2026-11-16', TODAY, TODAY)).toBe(1)
  })
})

describe('scoredPeriods', () => {
  it('is empty when the range is backwards', () => {
    expect(scoredPeriods(weekly, makeLogs({}), '2026-11-26', '2026-11-23', TODAY)).toEqual([])
  })
})

describe('weekly limits are judged per week', () => {
  // Bread: at most 2 a week. Week of Nov 30 went over on Wednesday Dec 2.
  const bread = makeHabit({ type: 'WEEKLY_LIMIT', max: 2 }, { startDate: '2026-11-16', kind: 'BREAK' })
  const MONDAY = '2026-12-07'
  const overLastWeek = makeLogs({ '2026-11-30': count(1), '2026-12-02': count(2) })

  it('uses weeks as the unit, while streaks keep counting days', () => {
    expect(missUnit(bread)).toBe('week')
    expect(missUnit(weekly)).toBe('week')
    expect(missUnit(daily)).toBe('day')
    expect(scoredPeriods(bread, overLastWeek, '2026-11-30', '2026-12-06', MONDAY)).toHaveLength(7)
  })

  it('counts one week over the limit as a single miss, not several missed days', () => {
    expect(missState(bread, overLastWeek, MONDAY)).toBe('missed-once')
    expect(missedTwiceRuns(bread, overLastWeek, '2026-11-16', MONDAY, MONDAY)).toEqual([])
  })

  it('reports two weeks over the limit in a row as missed twice, in weeks', () => {
    const twoWeeks = makeLogs({ '2026-11-24': count(3), '2026-12-02': count(3) })
    expect(missState(bread, twoWeeks, MONDAY)).toBe('missed-twice')
    expect(missedTwiceRuns(bread, twoWeeks, '2026-11-16', MONDAY, MONDAY)).toEqual([
      { start: '2026-11-23', end: '2026-12-06', misses: 2, unit: 'week' },
    ])
  })

  it('counts a week already over the limit at once, and skips an open week within it', () => {
    const overNow = makeLogs({ '2026-11-25': count(3), '2026-12-07': count(3) })
    expect(missState(bread, overNow, MONDAY)).toBe('missed-once')
    const withinNow = makeLogs({ '2026-11-25': count(3), '2026-12-07': count(1) })
    expect(missState(bread, withinNow, MONDAY)).toBe('ok')
    expect(comebacks(bread, withinNow, '2026-11-16', MONDAY, MONDAY)).toBe(1)
  })

  it('skips weeks with no active day', () => {
    const fridays = { ...bread, activeDays: ['FRI' as const] }
    const logs = makeLogs({ '2026-11-20': count(3), '2026-12-04': count(3) })
    // Monday Dec 7 is a day off, so the open week has no decided or pending day yet.
    expect(missedTwiceRuns(fridays, logs, '2026-11-16', MONDAY, MONDAY)).toEqual([])
    expect(missState(fridays, logs, '2026-12-11')).toBe('missed-once')
  })
})
