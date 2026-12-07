import { describe, expect, it } from 'vitest'
import {
  focusProgress,
  isFocusDecision,
  isFocusDoneOn,
  isYearMonthText,
  monthOfDate,
  pendingFocusDecision,
  type FocusDecision,
  type FocusPeriod,
} from './focus'
import { check, count, makeHabit, makeLogs } from './test-helpers'

const TODAY = '2026-12-07'
const read = makeHabit({ type: 'DAILY_CHECK' }, { startDate: '2026-11-01' })
const focus: FocusPeriod = { id: 'f1', habitId: 'h1', startDate: '2026-12-01' }

describe('isFocusDoneOn', () => {
  it('counts successful days, Minimum logs included', () => {
    const logs = makeLogs({
      '2026-12-01': check(),
      '2026-12-02': { type: 'CHECK', done: true, effort: 'MINIMUM' },
    })
    expect(isFocusDoneOn(read, logs, '2026-12-01', TODAY)).toBe(true)
    expect(isFocusDoneOn(read, logs, '2026-12-02', TODAY)).toBe(true)
    expect(isFocusDoneOn(read, logs, '2026-12-03', TODAY)).toBe(false)
  })

  it('counts days with a log for weekly and monthly goals', () => {
    const gym = makeHabit({ type: 'WEEKLY_GOAL', min: 3 }, { startDate: '2026-11-01' })
    const logs = makeLogs({ '2026-12-01': count(1), '2026-12-02': count(0) })
    expect(isFocusDoneOn(gym, logs, '2026-12-01', TODAY)).toBe(true)
    expect(isFocusDoneOn(gym, logs, '2026-12-02', TODAY)).toBe(false)
    expect(isFocusDoneOn(gym, logs, '2026-12-03', TODAY)).toBe(false)
  })

  it('counts any logged day for a scale habit without a rule', () => {
    const mood = makeHabit({ type: 'DAILY_SCALE' }, { startDate: '2026-11-01' })
    expect(
      isFocusDoneOn(mood, makeLogs({ '2026-12-01': { type: 'SCALE', level: 2 } }), '2026-12-01', TODAY),
    ).toBe(true)
  })
})

describe('focusProgress', () => {
  it('counts days, marks the first 30 and counts days done', () => {
    const logs = makeLogs({ '2026-12-01': check(), '2026-12-02': check(), '2026-12-04': check() })
    const progress = focusProgress(read, logs, focus, TODAY)
    expect(progress.day).toBe(7)
    expect(progress.firstDays).toHaveLength(30)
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
    expect(progress.doneFirstDays).toBe(3)
    expect(progress.doneDays).toBe(3)
  })

  it('marks today as done once logged, and counts past the first 30 toward 66', () => {
    const early = { ...focus, startDate: '2026-11-01' as const }
    const logs = makeLogs({ '2026-11-02': check(), '2026-12-05': check(), [TODAY]: check() })
    const progress = focusProgress(read, logs, early, TODAY)
    expect(progress.day).toBe(37)
    expect(progress.firstDays.at(-1)).toBe('missed')
    expect(progress.doneFirstDays).toBe(1)
    expect(progress.doneDays).toBe(3)
  })

  it('stops at the end of a replaced focus', () => {
    const ended = { ...focus, endDate: '2026-12-03' as const }
    const progress = focusProgress(read, makeLogs({ '2026-12-05': check() }), ended, TODAY)
    expect(progress.day).toBe(2)
    expect(progress.doneDays).toBe(0)
    expect(progress.firstDays[2]).toBe('future')
  })

  it('is at day 0 before the start', () => {
    expect(focusProgress(read, makeLogs({}), { ...focus, startDate: '2026-12-10' }, TODAY).day).toBe(0)
  })
})

describe('pendingFocusDecision', () => {
  const novFocus: FocusPeriod = { id: 'f1', habitId: 'h1', startDate: '2026-11-03' }
  const decision = (month: string): FocusDecision =>
    ({ focusId: 'f1', month, decision: 'KEEP', decidedOn: '2026-12-01' }) as FocusDecision

  it('is due from the last day of the month until decided', () => {
    expect(pendingFocusDecision(novFocus, [], '2026-11-29')).toBeNull()
    expect(pendingFocusDecision(novFocus, [], '2026-11-30')).toBe('2026-11')
    expect(pendingFocusDecision(novFocus, [], '2026-12-07')).toBe('2026-11')
    expect(pendingFocusDecision(novFocus, [decision('2026-11')], '2026-12-07')).toBeNull()
    expect(pendingFocusDecision(novFocus, [decision('2026-11')], '2026-12-31')).toBe('2026-12')
  })

  it('ignores decisions of other focus periods', () => {
    expect(pendingFocusDecision(novFocus, [{ ...decision('2026-11'), focusId: 'f0' }], '2026-12-07')).toBe(
      '2026-11',
    )
  })

  it('skips a month when the focus started in its last 7 days (Nov 24–30)', () => {
    expect(pendingFocusDecision({ ...novFocus, startDate: '2026-11-23' }, [], '2026-11-30')).toBe('2026-11')
    expect(pendingFocusDecision({ ...novFocus, startDate: '2026-11-24' }, [], '2026-11-30')).toBeNull()
    expect(pendingFocusDecision({ ...novFocus, startDate: '2026-11-24' }, [], '2026-12-31')).toBe('2026-12')
  })

  it('is never due for a focus that ended', () => {
    expect(pendingFocusDecision({ ...novFocus, endDate: '2026-11-20' }, [], '2026-12-07')).toBeNull()
  })
})

describe('helpers', () => {
  it('validates decisions and months', () => {
    expect(isFocusDecision('KEEP')).toBe(true)
    expect(isFocusDecision('DROP')).toBe(false)
    expect(isYearMonthText('2026-12')).toBe(true)
    expect(isYearMonthText('2026-13')).toBe(false)
    expect(monthOfDate('2026-12-07')).toBe('2026-12')
  })
})
