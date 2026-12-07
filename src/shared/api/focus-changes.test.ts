import { describe, expect, it } from 'vitest'
import type { Habit } from '../domain/habit'
import { decideFocus, setFocus, toFocusState, type FocusData } from './focus-changes'
import { InvalidInputError } from './parse'

const habit = (id: string, extra: Partial<Habit> = {}): Habit => ({
  id,
  name: id,
  kind: 'BUILD',
  target: { type: 'DAILY_CHECK' },
  startDate: '2026-10-01',
  ...extra,
})
const habits = [habit('read'), habit('run'), habit('old', { archivedDate: '2026-11-01' })]
const empty: FocusData = { periods: [], decisions: [] }

describe('setFocus', () => {
  it('starts a focus and ends the current one on the new start date', () => {
    let data = setFocus(empty, habits, 'read', '2026-11-03', 'f1')
    expect(toFocusState(data).current).toEqual({ id: 'f1', habitId: 'read', startDate: '2026-11-03' })
    data = setFocus(data, habits, 'run', '2026-12-01', 'f2')
    const state = toFocusState(data)
    expect(state.current).toMatchObject({ id: 'f2', habitId: 'run' })
    expect(state.periods).toEqual([
      { id: 'f2', habitId: 'run', startDate: '2026-12-01' },
      { id: 'f1', habitId: 'read', startDate: '2026-11-03', endDate: '2026-12-01' },
    ])
  })

  it('replaces the current focus when the new one starts on or before it (a correction)', () => {
    let data = setFocus(empty, habits, 'read', '2026-11-03', 'f1')
    data = decideFocus(data, habits, { month: '2026-11', decision: 'KEEP', date: '2026-11-30' }, 'x')
    data = setFocus(data, habits, 'run', '2026-11-03', 'f2')
    expect(data).toEqual({ periods: [{ id: 'f2', habitId: 'run', startDate: '2026-11-03' }], decisions: [] })
  })

  it.each([
    ['an unknown habit', 'ghost', '2026-11-03', 'does not exist'],
    ['a start before the habit starts', 'read', '2026-09-01', "can't start before"],
    ['an archived habit', 'old', '2026-11-03', 'archived'],
  ])('rejects %s', (_, id, date, message) => {
    expect(() => setFocus(empty, habits, id, date as never, 'f1')).toThrow(message)
  })
})

describe('decideFocus', () => {
  const started = setFocus(empty, habits, 'read', '2026-11-03', 'f1')

  it('saves Keep and Adjust decisions, replacing an earlier decision for the same month', () => {
    let data = decideFocus(started, habits, { month: '2026-11', decision: 'KEEP', date: '2026-11-30' }, 'x')
    data = decideFocus(
      data,
      habits,
      { month: '2026-11', decision: 'ADJUST', note: 'Read 10 pages', date: '2026-12-01' },
      'x',
    )
    expect(data.decisions).toEqual([
      { focusId: 'f1', month: '2026-11', decision: 'ADJUST', note: 'Read 10 pages', decidedOn: '2026-12-01' },
    ])
    expect(toFocusState(data).current?.id).toBe('f1')
  })

  it('replaces the focus habit from the decision day', () => {
    const data = decideFocus(
      started,
      habits,
      { month: '2026-11', decision: 'REPLACE', newHabitId: 'run', date: '2026-12-01' },
      'f2',
    )
    const state = toFocusState(data)
    expect(state.current).toEqual({ id: 'f2', habitId: 'run', startDate: '2026-12-01' })
    expect(state.periods[1]).toMatchObject({ id: 'f1', endDate: '2026-12-01' })
    expect(state.decisions).toEqual([
      { focusId: 'f1', month: '2026-11', decision: 'REPLACE', decidedOn: '2026-12-01' },
    ])
  })

  it('sorts decisions newest month first', () => {
    let data = decideFocus(started, habits, { month: '2026-11', decision: 'KEEP', date: '2026-11-30' }, 'x')
    data = decideFocus(data, habits, { month: '2026-12', decision: 'KEEP', date: '2026-12-31' }, 'x')
    expect(toFocusState(data).decisions.map((d) => d.month)).toEqual(['2026-12', '2026-11'])
  })

  it('rejects decisions without a focus, for a month not over, or replacing with the same habit', () => {
    const keep = { month: '2026-11', decision: 'KEEP', date: '2026-11-30' } as const
    expect(() => decideFocus(empty, habits, keep, 'x')).toThrow(InvalidInputError)
    expect(() => decideFocus(started, habits, { ...keep, month: '2026-12' }, 'x')).toThrow('future month')
    expect(() =>
      decideFocus(started, habits, { ...keep, decision: 'REPLACE', newHabitId: 'read' }, 'x'),
    ).toThrow('different habit')
  })
})
