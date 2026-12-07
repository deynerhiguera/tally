import { describe, expect, it } from 'vitest'
import {
  defaultGoalYear,
  fundedCount,
  fundingProblem,
  isGoalDifficulty,
  isQuarter,
  quarterOf,
  type Goal,
} from './goal'

const goal = (id: string, extra: Partial<Goal> = {}): Goal => ({
  id,
  title: id,
  difficulty: 'HARD',
  why: '',
  feeling: '',
  year: 2027,
  funded: true,
  ...extra,
})

describe('fundingProblem', () => {
  const five = ['a', 'b', 'c', 'd', 'e'].map((id) => goal(id))

  it('blocks a sixth funded goal in the same year with a clear message', () => {
    expect(fundingProblem(five, goal('f'))).toBe(
      'You already have 5 funded goals for 2027. Unfund one before funding another.',
    )
  })

  it('allows unfunded goals, other years, and saving a goal that is already one of the five', () => {
    expect(fundingProblem(five, goal('f', { funded: false }))).toBeNull()
    expect(fundingProblem(five, goal('f', { year: 2026 }))).toBeNull()
    expect(fundingProblem(five, goal('a', { title: 'renamed' }))).toBeNull()
    expect(fundingProblem(five.slice(1), goal('f'))).toBeNull()
  })

  it('counts funded goals per year', () => {
    expect(fundedCount([...five, goal('x', { funded: false }), goal('y', { year: 2026 })], 2027)).toBe(5)
  })
})

describe('helpers', () => {
  it('finds the quarter of a date', () => {
    expect(quarterOf('2026-01-01')).toBe(1)
    expect(quarterOf('2026-03-31')).toBe(1)
    expect(quarterOf('2026-04-01')).toBe(2)
    expect(quarterOf('2026-12-07')).toBe(4)
  })

  it('opens the Goals screen on next year in December', () => {
    expect(defaultGoalYear('2026-12-01')).toBe(2027)
    expect(defaultGoalYear('2026-11-30')).toBe(2026)
    expect(defaultGoalYear('2027-01-01')).toBe(2027)
  })

  it('validates difficulties and quarters', () => {
    expect(isGoalDifficulty('IMPOSSIBLE')).toBe(true)
    expect(isGoalDifficulty('MEDIUM')).toBe(false)
    expect(isQuarter(4)).toBe(true)
    expect(isQuarter(5)).toBe(false)
  })
})
