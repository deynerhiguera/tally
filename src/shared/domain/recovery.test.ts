import { describe, expect, it } from 'vitest'
import type { IsoDate } from './date'
import { evaluateDay, evaluateRange, hasRecoveryIn } from './evaluate'
import { focusProgress } from './focus'
import type { HabitLog, RecoverySpan } from './habit'
import { comebacks, isBehindThisWeek, missedTwiceRuns, missState, openMissedTwiceRun } from './miss-twice'
import {
  findOverlap,
  isRecoveryMode,
  MAX_RECOVERY_NOTE_LENGTH,
  recoveryEndOf,
  recoveryModeOn,
  type RecoveryPeriod,
  validateRecoveryNote,
} from './recovery'
import { reviewQuestions, summarizeWeek } from './review'
import { bestStreak, currentStreak, successRate } from './stats'
import { check, count, makeHabit, makeLogs } from './test-helpers'

// December 2026: Tue 1, Mon 7, Mon 14, Mon 21, Mon 28.
const span = (startDate: string, endDate?: string, mode: RecoverySpan['mode'] = 'PAUSED'): RecoverySpan => ({
  periodId: 'p1',
  mode,
  startDate: startDate as IsoDate,
  ...(endDate === undefined ? {} : { endDate: endDate as IsoDate }),
})

const checks = (...dates: string[]) => makeLogs(Object.fromEntries(dates.map((date) => [date, check()])))
const counts = (entries: Record<string, number>) =>
  makeLogs(Object.fromEntries(Object.entries(entries).map(([date, n]) => [date, count(n)])))

describe('recoveryModeOn', () => {
  const habit = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-12-04', '2026-12-06')] })

  it('covers the span from its start to its end, both included', () => {
    expect(recoveryModeOn(habit, '2026-12-03')).toBeNull()
    expect(recoveryModeOn(habit, '2026-12-04')).toBe('PAUSED')
    expect(recoveryModeOn(habit, '2026-12-06')).toBe('PAUSED')
    expect(recoveryModeOn(habit, '2026-12-07')).toBeNull()
  })

  it('keeps an open span going until the habit returns', () => {
    const open = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-12-04')] })
    expect(recoveryModeOn(open, '2027-06-01')).toBe('PAUSED')
    expect(recoveryModeOn(makeHabit({ type: 'DAILY_CHECK' }), '2026-12-04')).toBeNull()
  })

  it('takes the latest-started span when spans overlap (e.g. after a sync), the same on every device', () => {
    const overlapping = makeHabit(
      { type: 'DAILY_CHECK' },
      {
        minimumVersion: '1 min',
        recovery: [
          { ...span('2026-12-10', undefined, 'MINIMUM'), periodId: 'b' },
          span('2026-12-01', '2026-12-20'),
          { ...span('2026-12-10', undefined, 'PAUSED'), periodId: 'a' },
        ],
      },
    )
    expect(recoveryModeOn(overlapping, '2026-12-05')).toBe('PAUSED')
    expect(recoveryModeOn(overlapping, '2026-12-12')).toBe('MINIMUM')
  })
})

describe('paused days', () => {
  // Done Dec 1–3, paused Dec 4–6 (Fri–Sun), done again from Dec 7. Today is Dec 9.
  const anki = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-12-04', '2026-12-06')] })
  const logs = checks('2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-07', '2026-12-08')
  const TODAY = '2026-12-09'

  it('are neutral, even when something was logged on them', () => {
    expect(evaluateDay(anki, logs, '2026-12-04', TODAY)).toBe('paused')
    expect(evaluateDay(anki, logs, '2026-12-05', TODAY)).toBe('paused')
    expect(evaluateDay(anki, logs, '2026-12-07', TODAY)).toBe('success')
  })

  it('neither break a streak nor make it longer', () => {
    expect(currentStreak(anki, logs, TODAY)).toBe(5)
    expect(bestStreak(anki, logs, TODAY)).toBe(5)
  })

  it('are left out of the success rate', () => {
    expect(successRate(anki, logs, '2026-12-01', '2026-12-08', TODAY)).toMatchObject({
      successes: 5,
      scored: 5,
      rate: 1,
    })
  })

  it('stay paused today and after it while the period is open', () => {
    const open = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-12-04')] })
    expect(evaluateDay(open, logs, TODAY, TODAY)).toBe('paused')
    expect(evaluateDay(open, logs, '2026-12-10', TODAY)).toBe('future')
  })

  it("don't apply before the habit starts or after it's archived", () => {
    const later = makeHabit(
      { type: 'DAILY_CHECK' },
      { startDate: '2026-12-05', archivedDate: '2026-12-08', recovery: [span('2026-12-01')] },
    )
    expect(evaluateDay(later, logs, '2026-12-04', TODAY)).toBe('inactive')
    expect(evaluateDay(later, logs, '2026-12-05', TODAY)).toBe('paused')
    expect(evaluateDay(later, logs, '2026-12-08', TODAY)).toBe('inactive')
    expect(hasRecoveryIn(later, '2026-12-01', '2026-12-04')).toBe(false)
    expect(hasRecoveryIn(later, '2026-12-01', '2026-12-05')).toBe(true)
  })

  it('skip days off in the schedule', () => {
    const weekdays = makeHabit(
      { type: 'DAILY_CHECK' },
      { activeDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'], recovery: [span('2026-12-05', '2026-12-06')] },
    )
    expect(evaluateDay(weekdays, logs, '2026-12-05', TODAY)).toBe('inactive')
    expect(hasRecoveryIn(weekdays, '2026-12-05', '2026-12-06')).toBe(false)
  })
})

describe('minimum habits during recovery', () => {
  // Reading, minimum "1 page", at minimum from Dec 4. Today is Dec 9.
  const reading = makeHabit(
    { type: 'DAILY_CHECK' },
    { minimumVersion: '1 page', recovery: [span('2026-12-04', undefined, 'MINIMUM')] },
  )
  const logs = checks('2026-12-01', '2026-12-02', '2026-12-03', '2026-12-05', '2026-12-08')
  const TODAY = '2026-12-09'

  it('count when logged and are never a miss when not', () => {
    expect(evaluateDay(reading, logs, '2026-12-05', TODAY)).toBe('success')
    expect(evaluateDay(reading, logs, '2026-12-04', TODAY)).toBe('rest')
    expect(evaluateDay(reading, logs, TODAY, TODAY)).toBe('rest')
  })

  it('add to streaks when logged, and skip the rest', () => {
    expect(currentStreak(reading, logs, TODAY)).toBe(5)
    expect(successRate(reading, logs, '2026-12-01', TODAY, TODAY)).toMatchObject({ successes: 5, scored: 5 })
  })

  it('keep a daily limit that goes over neutral', () => {
    const limit = makeHabit(
      { type: 'DAILY_LIMIT', max: 1 },
      { recovery: [span('2026-12-04', undefined, 'MINIMUM')] },
    )
    expect(evaluateDay(limit, counts({ '2026-12-04': 3 }), '2026-12-04', TODAY)).toBe('rest')
  })
})

describe('weeks and months with recovery days', () => {
  // At least 3 per week. The week of Dec 7 has recovery from Thu 10 to Sun 13.
  const basketball = makeHabit(
    { type: 'WEEKLY_GOAL', min: 3 },
    { startDate: '2026-11-30', recovery: [span('2026-12-10', '2026-12-13')] },
  )
  const TODAY = '2026-12-23'

  it('are never a miss when they end below the goal', () => {
    const logs = counts({ '2026-11-30': 3, '2026-12-08': 1, '2026-12-14': 3 })
    expect(evaluateDay(basketball, logs, '2026-12-08', TODAY)).toBe('partial')
    expect(evaluateDay(basketball, logs, '2026-12-11', TODAY)).toBe('paused')
    expect(successRate(basketball, logs, '2026-11-30', '2026-12-20', TODAY)).toMatchObject({
      successes: 2,
      scored: 2,
    })
    expect(currentStreak(basketball, logs, TODAY)).toBe(2)
  })

  it('still succeed when the goal is met', () => {
    const logs = counts({ '2026-12-07': 2, '2026-12-12': 1 })
    expect(evaluateDay(basketball, logs, '2026-12-13', TODAY)).toBe('success')
    expect(evaluateDay(basketball, logs, '2026-12-08', TODAY)).toBe('success')
  })

  it('on resuming mid-week: the week is not a miss, and counts if the goal is met', () => {
    // Paused Mon 14 – Wed 16, back on Thu 17.
    const back = makeHabit(
      { type: 'WEEKLY_GOAL', min: 3 },
      { startDate: '2026-11-30', recovery: [span('2026-12-14', '2026-12-16')] },
    )
    expect(evaluateDay(back, counts({ '2026-12-17': 2 }), '2026-12-20', TODAY)).toBe('partial')
    expect(evaluateDay(back, counts({ '2026-12-17': 3 }), '2026-12-20', TODAY)).toBe('success')
  })

  it('keep a weekly limit that went over from being a miss', () => {
    const tv = makeHabit(
      { type: 'WEEKLY_LIMIT', max: 2 },
      { startDate: '2026-11-30', recovery: [span('2026-12-12', '2026-12-13')] },
    )
    const logs = counts({ '2026-12-08': 3 })
    expect(evaluateDay(tv, logs, '2026-12-08', TODAY)).toBe('partial')
    expect(missState(tv, logs, '2026-12-20')).toBe('ok')
  })

  it('keep a week at minimum below the goal neutral, not resting', () => {
    const atMinimum = makeHabit(
      { type: 'WEEKLY_GOAL', min: 3 },
      {
        startDate: '2026-11-30',
        minimumVersion: '1 game',
        recovery: [span('2026-12-07', undefined, 'MINIMUM')],
      },
    )
    expect(evaluateDay(atMinimum, counts({ '2026-12-08': 1 }), '2026-12-09', TODAY)).toBe('partial')
    expect(evaluateDay(atMinimum, counts({ '2026-12-22': 1 }), '2026-12-22', TODAY)).toBe('rest')
  })

  it('apply to monthly goals too', () => {
    const video = makeHabit(
      { type: 'MONTHLY_GOAL', min: 2 },
      { startDate: '2026-10-01', recovery: [span('2026-11-20', '2026-11-25')] },
    )
    const logs = counts({ '2026-10-05': 2, '2026-11-02': 1, '2026-12-03': 2 })
    expect(evaluateDay(video, logs, '2026-11-10', TODAY)).toBe('partial')
    expect(currentStreak(video, logs, TODAY)).toBe(2)
  })

  it('are never behind pace', () => {
    const logs = counts({})
    expect(isBehindThisWeek(basketball, logs, '2026-12-10')).toBe(false)
    // Paused Mon–Tue, back on Thursday with nothing logged yet: still not behind.
    const backThursday = makeHabit(
      { type: 'WEEKLY_GOAL', min: 3 },
      { startDate: '2026-11-30', recovery: [span('2026-12-07', '2026-12-08')] },
    )
    expect(isBehindThisWeek(backThursday, logs, '2026-12-10')).toBe(false)
    const noRecovery = makeHabit({ type: 'WEEKLY_GOAL', min: 3 }, { startDate: '2026-11-30' })
    expect(isBehindThisWeek(noRecovery, logs, '2026-12-10')).toBe(true)
  })
})

describe('never miss twice around a recovery period', () => {
  // Missed Dec 3, paused Dec 4–6, missed Dec 7. Today is Dec 8.
  const anki = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-12-04', '2026-12-06')] })
  const logs = checks('2026-12-01', '2026-12-02')
  const TODAY = '2026-12-08'

  it('starts over after recovery: a miss before it and one after it are not twice in a row', () => {
    expect(missState(anki, logs, TODAY)).toBe('missed-once')
    expect(missedTwiceRuns(anki, logs, '2026-12-01', TODAY, TODAY)).toEqual([])
    expect(openMissedTwiceRun(anki, logs, '2026-12-07', TODAY)).toBeNull()
  })

  it('has nothing to start over from when the habit is in recovery from its first day', () => {
    const fromStart = makeHabit(
      { type: 'DAILY_CHECK' },
      { startDate: '2026-12-01', recovery: [span('2026-12-01', '2026-12-03')] },
    )
    expect(missState(fromStart, checks(), TODAY)).toBe('missed-twice')
    expect(missedTwiceRuns(fromStart, checks(), '2026-12-01', TODAY, TODAY)).toHaveLength(1)
  })

  it('has no miss state while paused, and no comeback across recovery', () => {
    const open = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-12-04')] })
    expect(missState(open, logs, TODAY)).toBe('ok')
    // Missed Dec 3, then recovery, then done on Dec 7: not a comeback after a single miss.
    expect(
      comebacks(anki, checks('2026-12-01', '2026-12-02', '2026-12-07'), '2026-12-01', TODAY, TODAY),
    ).toBe(0)
    // Missed Dec 7 after recovery, done Dec 8: a comeback.
    expect(
      comebacks(anki, checks('2026-12-01', '2026-12-02', '2026-12-08'), '2026-12-01', TODAY, TODAY),
    ).toBe(1)
  })

  it('leaves the recovery week out of the weekly review runs', () => {
    const habitLogs: HabitLog[] = []
    const [week] = summarizeWeek([anki], habitLogs, '2026-11-30', TODAY)
    expect(week).toMatchObject({ missedTwice: 'this-week' })
    const paused = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-11-30')] })
    expect(summarizeWeek([paused], habitLogs, '2026-11-30', TODAY)[0]).toMatchObject({
      missedTwice: null,
      scored: 0,
    })
  })
})

describe('focus habit during recovery', () => {
  it('skips paused days in the day count and the first 30 days', () => {
    const focus = { id: 'f1', habitId: 'h1', startDate: '2026-12-01' as IsoDate }
    const mobility = makeHabit({ type: 'DAILY_CHECK' }, { recovery: [span('2026-12-04', '2026-12-06')] })
    const progress = focusProgress(
      mobility,
      checks('2026-12-01', '2026-12-02', '2026-12-07'),
      focus,
      '2026-12-10',
    )
    expect(progress.day).toBe(7)
    expect(progress.firstDays.slice(0, 8)).toEqual([
      'done',
      'done',
      'missed',
      'done',
      'missed',
      'missed',
      'open',
      'future',
    ])
    expect(progress.doneDays).toBe(3)
  })

  it('counts minimum days like any other day', () => {
    const focus = { id: 'f1', habitId: 'h1', startDate: '2026-12-01' as IsoDate }
    const reading = makeHabit(
      { type: 'DAILY_CHECK' },
      { minimumVersion: '1 page', recovery: [span('2026-12-02', undefined, 'MINIMUM')] },
    )
    const progress = focusProgress(reading, checks('2026-12-01', '2026-12-03'), focus, '2026-12-03')
    expect(progress.day).toBe(3)
    expect(progress.firstDays.slice(0, 3)).toEqual(['done', 'rest', 'done'])
  })
})

describe('the month grid', () => {
  it('shows paused and minimum days apart from missed ones', () => {
    const anki = makeHabit(
      { type: 'DAILY_CHECK' },
      {
        minimumVersion: '5 cards',
        recovery: [
          span('2026-12-02', '2026-12-03'),
          { ...span('2026-12-04', undefined, 'MINIMUM'), periodId: 'p1' },
        ],
      },
    )
    const statuses = evaluateRange(anki, checks('2026-12-05'), '2026-12-01', '2026-12-06', '2026-12-06')
    expect([...statuses.values()]).toEqual(['fail', 'paused', 'paused', 'rest', 'success', 'rest'])
  })
})

describe('recovery periods', () => {
  const period = (id: string, startDate: string, ends: (string | undefined)[]): RecoveryPeriod => ({
    id,
    startDate: startDate as IsoDate,
    spans: ends.map((end, i) => ({
      id: `${id}-${i}`,
      habitId: `h${i}`,
      mode: 'PAUSED',
      startDate: startDate as IsoDate,
      ...(end === undefined ? {} : { endDate: end as IsoDate }),
    })),
  })

  it('end when every habit has returned, on the last span end', () => {
    expect(recoveryEndOf(period('p', '2026-12-01', ['2026-12-09', '2026-12-05']))).toBe('2026-12-09')
    expect(recoveryEndOf(period('p', '2026-12-01', ['2026-12-05', undefined]))).toBeUndefined()
    expect(recoveryEndOf(period('p', '2026-12-01', []))).toBe('2026-12-01')
  })

  it('find the period a new one would overlap', () => {
    const closed = period('closed', '2026-11-01', ['2026-11-10'])
    const open = period('open', '2026-12-20', [undefined])
    const periods = [closed, open]
    expect(findOverlap(periods, '2026-11-11', '2026-11-30')).toBeUndefined()
    expect(findOverlap(periods, '2026-10-25', '2026-11-01')).toBe(closed)
    expect(findOverlap(periods, '2026-11-05', undefined)).toBe(closed)
    expect(findOverlap(periods, '2027-01-05', undefined)).toBe(open)
    expect(findOverlap(periods, '2026-12-01', '2026-12-19')).toBeUndefined()
    expect(findOverlap([closed], '2026-11-20', undefined)).toBeUndefined()
  })

  it('validate modes and notes', () => {
    expect(isRecoveryMode('PAUSED')).toBe(true)
    expect(isRecoveryMode('MINIMUM')).toBe(true)
    expect(isRecoveryMode('OFF')).toBe(false)
    expect(validateRecoveryNote('Broken ankle')).toEqual([])
    expect(validateRecoveryNote('x'.repeat(MAX_RECOVERY_NOTE_LENGTH + 1))).toHaveLength(1)
  })
})

describe('the weekly review during recovery', () => {
  it('asks the gentler questions, in the same three answers', () => {
    expect(reviewQuestions({ mode: 'RECOVERY' }).map((q) => q.label)).toEqual([
      'How am I?',
      'What is my one non-negotiable?',
      'What do I need?',
    ])
    expect(reviewQuestions({}).map((q) => q.field)).toEqual(['committed', 'missedTwice', 'needsChange'])
    expect(reviewQuestions({}).at(0)?.label).toBe('What did I commit to?')
  })
})
