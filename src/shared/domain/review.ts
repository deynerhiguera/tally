import { addDays, weekStartOf, type IsoDate } from './date'
import { indexLogs, isActiveOn, weekCountThrough, type LogIndex } from './evaluate'
import { supportsMinimum, type Habit, type HabitLog } from './habit'
import { comebacks, isOnPace, missedTwiceRuns, openMissedTwiceRun } from './miss-twice'
import { effortBreakdown, successRate, type StreakUnit } from './stats'

/** The Sunday review of one week (Monday to Sunday). */
export interface WeeklyReview {
  /** Monday of the reviewed week. */
  weekStart: IsoDate
  /** What did I commit to? */
  committed: string
  /** What did I miss twice? */
  missedTwice: string
  /** What needs to change? */
  needsChange: string
  /**
   * `RECOVERY`: a review written during a recovery period, with the recovery questions (see
   * `RECOVERY_REVIEW_QUESTIONS`) stored in the same three fields. Absent for the usual review.
   */
  mode?: 'RECOVERY'
}

/** Longest answer to one review question. */
export const MAX_REVIEW_ANSWER_LENGTH = 2000

/** The fields that hold a review's three answers. */
export type ReviewAnswerField = 'committed' | 'missedTwice' | 'needsChange'

/** The three review questions, in order, with the field each answer is stored in. */
export const REVIEW_QUESTIONS = [
  { field: 'committed', label: 'What did I commit to?' },
  { field: 'missedTwice', label: 'What did I miss twice?' },
  { field: 'needsChange', label: 'What needs to change?' },
] as const satisfies readonly { field: ReviewAnswerField; label: string }[]

/** The gentler questions of a review during recovery, in the same three fields. */
export const RECOVERY_REVIEW_QUESTIONS = [
  { field: 'committed', label: 'How am I?' },
  { field: 'missedTwice', label: 'What is my one non-negotiable?' },
  { field: 'needsChange', label: 'What do I need?' },
] as const satisfies readonly { field: ReviewAnswerField; label: string }[]

/** The questions a review answers: the recovery ones for a recovery review. */
export function reviewQuestions(
  review: Pick<WeeklyReview, 'mode'>,
): typeof REVIEW_QUESTIONS | typeof RECOVERY_REVIEW_QUESTIONS {
  return review.mode === 'RECOVERY' ? RECOVERY_REVIEW_QUESTIONS : REVIEW_QUESTIONS
}

/** Returns a list of problems; empty means the review is valid. */
export function validateReview(review: WeeklyReview): string[] {
  const problems: string[] = []
  if (weekStartOf(review.weekStart) !== review.weekStart) problems.push('weekStart must be a Monday.')
  for (const { field } of REVIEW_QUESTIONS) {
    if (review[field].length > MAX_REVIEW_ANSWER_LENGTH) {
      problems.push(`${field} must be at most ${MAX_REVIEW_ANSWER_LENGTH} characters.`)
    }
  }
  return problems
}

/** True when no question has an answer (such a review is not kept). */
export function isEmptyReview(review: WeeklyReview): boolean {
  return REVIEW_QUESTIONS.every(({ field }) => review[field].trim() === '')
}

export type MissedTwiceInWeek = 'this-week' | 'still-open' | null

/** How one habit did during a week. */
export interface HabitWeek {
  habit: Habit
  /** Days for most habits; the week for weekly goals; the month (so far) for monthly goals. */
  unit: StreakUnit
  successes: number
  /** Decided periods; 0 when nothing was decided yet or the habit only tracks a trend. */
  scored: number
  /** Total logged this week, for weekly goals. */
  weekTotal?: number
  /** Done in full vs with the minimum version, for habits that can have one. */
  efforts?: { full: number; minimum: number }
  /**
   * `this-week`: two or more misses in a row that touch this week. `still-open`: a run of misses
   * that ended before the week and that nothing in the week has broken yet (e.g. on Monday after
   * missing Saturday and Sunday, when Today shows "Missed twice"). Null otherwise, also when the
   * current week or month is on pace (`isOnPace`).
   */
  missedTwice: MissedTwiceInWeek
  /** Comebacks that happened this week. */
  comebacks: number
}

/**
 * Stats of every habit active on at least one day of the week starting `weekStart`, up to today.
 * `logs` must include the habit's whole history for comebacks and runs of misses.
 */
export function summarizeWeek(
  habits: readonly Habit[],
  logs: readonly HabitLog[],
  weekStart: IsoDate,
  today: IsoDate,
): HabitWeek[] {
  const weekEnd = addDays(weekStart, 6)
  const last = weekEnd < today ? weekEnd : today
  return habits
    .filter((habit) => isActiveSomeDay(habit, weekStart, last))
    .map((habit) => {
      const index = indexLogs(logs.filter((log) => log.habitId === habit.id))
      const rate = successRate(habit, index, weekStart, last, today)
      const week: HabitWeek = {
        habit,
        unit: rate.unit,
        successes: rate.successes,
        scored: rate.scored,
        missedTwice: missedTwiceIn(habit, index, weekStart, last, today),
        comebacks: comebacks(habit, index, weekStart, last, today),
      }
      if (habit.target.type === 'WEEKLY_GOAL') week.weekTotal = weekCountThrough(index, last)
      if (supportsMinimum(habit.target.type)) week.efforts = effortBreakdown(index, weekStart, last)
      return week
    })
}

function missedTwiceIn(
  habit: Habit,
  logs: LogIndex,
  weekStart: IsoDate,
  last: IsoDate,
  today: IsoDate,
): MissedTwiceInWeek {
  if (missedTwiceRuns(habit, logs, weekStart, last, today).length > 0) return 'this-week'
  // The current week on pace: the old run no longer counts, like on Today.
  if (last === today && isOnPace(habit, logs, today)) return null
  const open = openMissedTwiceRun(habit, logs, last, today)
  return open && open.end < weekStart ? 'still-open' : null
}

function isActiveSomeDay(habit: Habit, from: IsoDate, to: IsoDate): boolean {
  for (let day = from; day <= to; day = addDays(day, 1)) if (isActiveOn(habit, day)) return true
  return false
}
