import type { GoalDifficulty } from '@shared/domain/goal'

export const DIFFICULTY_LABEL: Record<GoalDifficulty, string> = {
  EASY: 'Easy',
  HARD: 'Hard',
  IMPOSSIBLE: 'Impossible',
}

/** The `?year=` param, or `fallback` when it is missing or not a sensible year. */
export function selectedYear(param: string | null, fallback: number): number {
  const year = Number(param)
  return param !== null && Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : fallback
}
