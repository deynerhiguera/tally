import type { IsoDate } from './date'

/**
 * Yearly goals. Each one is funded (actively worked on this year) or not; at most five can be
 * funded per year, so the rest stay "off the table". Habits can belong to one goal, and goals
 * carry if-then rules from the quarterly pre-mortem.
 */
export const GOAL_DIFFICULTIES = ['EASY', 'HARD', 'IMPOSSIBLE'] as const
export type GoalDifficulty = (typeof GOAL_DIFFICULTIES)[number]

export interface Goal {
  id: string
  title: string
  difficulty: GoalDifficulty
  /** Why it matters. */
  why: string
  /** How it will feel to reach it. */
  feeling: string
  year: number
  funded: boolean
}

export type Quarter = 1 | 2 | 3 | 4

/** "If X happens, then I will Y." */
export interface GoalRule {
  id: string
  goalId: string
  ifText: string
  thenText: string
  /** The quarter whose pre-mortem the rule came from. */
  quarter?: Quarter
}

export const MAX_FUNDED_GOALS_PER_YEAR = 5
export const MAX_GOAL_TITLE_LENGTH = 120
export const MAX_GOAL_TEXT_LENGTH = 1000
export const MAX_RULE_TEXT_LENGTH = 300
export const MIN_GOAL_YEAR = 2000
export const MAX_GOAL_YEAR = 2100

export function isGoalDifficulty(value: unknown): value is GoalDifficulty {
  return typeof value === 'string' && (GOAL_DIFFICULTIES as readonly string[]).includes(value)
}

export function isQuarter(value: unknown): value is Quarter {
  return value === 1 || value === 2 || value === 3 || value === 4
}

export function quarterOf(date: IsoDate): Quarter {
  return (Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1) as Quarter
}

/** The year the Goals screen opens on: next year in December (planning time), this year otherwise. */
export function defaultGoalYear(today: IsoDate): number {
  const year = Number(today.slice(0, 4))
  return today.slice(5, 7) === '12' ? year + 1 : year
}

/**
 * Why `goal` can't be saved as funded, or null when it can: at most five funded goals per year
 * (the goal itself is not counted twice when it is already saved).
 */
export function fundingProblem(
  goals: readonly Goal[],
  goal: Pick<Goal, 'id' | 'year' | 'funded'>,
): string | null {
  if (!goal.funded) return null
  const others = goals.filter((g) => g.funded && g.year === goal.year && g.id !== goal.id).length
  if (others < MAX_FUNDED_GOALS_PER_YEAR) return null
  return `You already have ${MAX_FUNDED_GOALS_PER_YEAR} funded goals for ${goal.year}. Unfund one before funding another.`
}

/** How many goals are funded in a year. */
export function fundedCount(goals: readonly Goal[], year: number): number {
  return goals.filter((goal) => goal.funded && goal.year === year).length
}
