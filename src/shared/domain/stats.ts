import { addDays, eachDay, monthEndOf, monthStartOf, weekStartOf, type IsoDate } from './date'
import { evaluateDay, type DayStatus, type LogIndex } from './evaluate'
import { effortOf, goalOn, isDoneValue, type Habit, type ScaleLevel } from './habit'
import { minutesFromGoal } from './time'

const COUNTS: ReadonlySet<DayStatus> = new Set(['success', 'fail'])

/** Weekly goals are measured in weeks, monthly goals in months; every other habit in days. */
export type StreakUnit = 'day' | 'week' | 'month'

export function streakUnit(habit: Habit): StreakUnit {
  if (habit.target.type === 'WEEKLY_GOAL') return 'week'
  if (habit.target.type === 'MONTHLY_GOAL') return 'month'
  return 'day'
}

/** One scored period: a day, a Monday–Sunday week (weekly goals) or a calendar month (monthly goals). */
export interface Period {
  /** First day of the period inside the range. */
  start: IsoDate
  /** Last day of the period inside the range. */
  end: IsoDate
  status: DayStatus
}

/**
 * Every period from `from` to `to`, oldest first. A period takes the status of its last day
 * inside the range.
 */
export function scoredPeriods(
  habit: Habit,
  logs: LogIndex,
  from: IsoDate,
  to: IsoDate,
  today: IsoDate,
): Period[] {
  if (from > to) return []
  const unit = streakUnit(habit)
  if (unit === 'day') {
    return eachDay(from, to).map((day) => ({
      start: day,
      end: day,
      status: evaluateDay(habit, logs, day, today),
    }))
  }
  const periods: Period[] = []
  let start = unit === 'week' ? weekStartOf(from) : monthStartOf(from)
  while (start <= to) {
    const periodEnd = unit === 'week' ? addDays(start, 6) : monthEndOf(start)
    const end = periodEnd < to ? periodEnd : to
    periods.push({ start: start < from ? from : start, end, status: evaluateDay(habit, logs, end, today) })
    start = addDays(periodEnd, 1)
  }
  return periods
}

function periodStatuses(
  habit: Habit,
  logs: LogIndex,
  from: IsoDate,
  to: IsoDate,
  today: IsoDate,
): DayStatus[] {
  return scoredPeriods(habit, logs, from, to, today).map((period) => period.status)
}

/** Last day a habit can be scored: today, or the day before it was archived. */
export function lastScoredDay(habit: Habit, today: IsoDate): IsoDate {
  if (habit.archivedDate !== undefined && habit.archivedDate <= today) return addDays(habit.archivedDate, -1)
  return today
}

/**
 * Periods that neither add to nor break a streak: still open (today, this week), a day off, a
 * partial week or month the habit didn't fully cover, or a recovery day (paused, or an unlogged
 * minimum day).
 */
function isSkipped(status: DayStatus): boolean {
  return (
    status === 'pending' ||
    status === 'inactive' ||
    status === 'partial' ||
    status === 'paused' ||
    status === 'rest'
  )
}

/**
 * Consecutive successful periods (days, weeks or months) ending now. A pending
 * current period is skipped, so the streak stays alive until it is over (see `isSkipped`). Scale habits
 * without a rule have no streak (0).
 */
export function currentStreak(habit: Habit, logs: LogIndex, today: IsoDate): number {
  const statuses = periodStatuses(habit, logs, habit.startDate, lastScoredDay(habit, today), today)
  let streak = 0
  for (const status of statuses.reverse()) {
    if (isSkipped(status)) continue
    if (status !== 'success') break
    streak++
  }
  return streak
}

/** Longest run of successful periods since the start date. A skipped period neither adds nor breaks. */
export function bestStreak(habit: Habit, logs: LogIndex, today: IsoDate): number {
  let best = 0
  let run = 0
  for (const status of periodStatuses(habit, logs, habit.startDate, lastScoredDay(habit, today), today)) {
    if (isSkipped(status)) continue
    run = status === 'success' ? run + 1 : 0
    best = Math.max(best, run)
  }
  return best
}

export interface SuccessRate {
  successes: number
  /**
   * Periods that were decided: successes plus failures. Pending, partial, recovery (paused, rest),
   * inactive and future ones are left out.
   */
  scored: number
  /** successes / scored, from 0 to 1. `null` when nothing was scored. */
  rate: number | null
  /** What was counted: days, weeks (weekly goals) or months (monthly goals). */
  unit: StreakUnit
}

export function successRate(
  habit: Habit,
  logs: LogIndex,
  from: IsoDate,
  to: IsoDate,
  today: IsoDate,
): SuccessRate {
  let successes = 0
  let scored = 0
  for (const status of periodStatuses(habit, logs, from, to, today)) {
    if (!COUNTS.has(status)) continue
    scored++
    if (status === 'success') successes++
  }
  return { successes, scored, rate: scored === 0 ? null : successes / scored, unit: streakUnit(habit) }
}

/** Average minutes from the goal over logged days (negative = early on average). `null` if none. */
export function averageMinutesFromGoal(
  habit: Habit,
  logs: LogIndex,
  from: IsoDate,
  to: IsoDate,
): number | null {
  const target = habit.target
  if (target.type !== 'TARGET_TIME') return null
  const deltas = eachDay(from, to).flatMap((day) => {
    const value = logs.get(day)
    return value?.type === 'TIME' ? [minutesFromGoal(value.time, goalOn(target, day))] : []
  })
  if (deltas.length === 0) return null
  return Math.round(deltas.reduce((sum, delta) => sum + delta, 0) / deltas.length)
}

export interface TrendPoint {
  date: IsoDate
  /** `null` when nothing was logged that day, so a chart can show a gap. */
  level: ScaleLevel | null
}

/** One point per day for the scale trend chart. */
export function scaleTrend(logs: LogIndex, from: IsoDate, to: IsoDate): TrendPoint[] {
  return eachDay(from, to).map((date) => {
    const value = logs.get(date)
    return { date, level: value?.type === 'SCALE' ? value.level : null }
  })
}

export interface EffortBreakdown {
  /** Days done in full (the default). */
  full: number
  /** Days where only the minimum version was done. */
  minimum: number
}

/** Days done from `from` to `to` (a checked check or a count above 0), split into full and minimum. */
export function effortBreakdown(logs: LogIndex, from: IsoDate, to: IsoDate): EffortBreakdown {
  const breakdown: EffortBreakdown = { full: 0, minimum: 0 }
  for (const [date, value] of logs) {
    if (date < from || date > to || !isDoneValue(value)) continue
    if (effortOf(value) === 'MINIMUM') breakdown.minimum++
    else breakdown.full++
  }
  return breakdown
}
