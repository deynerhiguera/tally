import { addDays, eachDay, weekStartOf, weekdayOf, WEEKDAYS, type IsoDate } from './date'
import { evaluateDay, isActiveOn, weekCountThrough, type DayStatus, type LogIndex } from './evaluate'
import type { Habit } from './habit'
import { lastScoredDay, scoredPeriods, streakUnit, type Period, type StreakUnit } from './stats'

/**
 * "Never miss twice": missing once is an accident, missing twice is the start of a new habit.
 *
 * - `missed-once`: the last decided period (day, week or month) was a miss.
 * - `missed-twice`: the last two decided periods were misses.
 * - `behind`: a weekly goal that is behind pace from Thursday on (see `isBehindThisWeek`).
 * - `ok`: anything else, including habits that only track a trend.
 *
 * Pending periods (today, an open week) and days off are skipped, like streaks do. Weekly
 * limits are judged per week here (see `missUnit`), while their streaks still count days.
 */
export type MissState = 'ok' | 'missed-once' | 'missed-twice' | 'behind'

/** How far back `missState` looks: enough for two decided months, or two days around a long break. */
export const MISS_LOOKBACK_DAYS = 100

/** Weekly goals are checked from this weekday on (Monday = 0, so Thursday = 3). */
const BEHIND_FROM_WEEKDAY = WEEKDAYS.indexOf('THU')

/** Share of a weekly goal that should be done by the end of Wednesday. */
const PACE_BY_THURSDAY = 3 / 7

/**
 * The period "never miss twice" judges a habit by: weeks for weekly goals and weekly limits,
 * months for monthly goals, days for everything else.
 */
export function missUnit(habit: Habit): StreakUnit {
  return habit.target.type === 'WEEKLY_LIMIT' ? 'week' : streakUnit(habit)
}

/**
 * The habit's periods in `from`–`to` by `missUnit`. A weekly limit's week is a miss as soon as
 * any of its days fails (the week went over), pending while today is still open, and a
 * success once its days are all within the limit.
 */
function missPeriods(habit: Habit, logs: LogIndex, from: IsoDate, to: IsoDate, today: IsoDate): Period[] {
  if (habit.target.type !== 'WEEKLY_LIMIT') return scoredPeriods(habit, logs, from, to, today)
  const weeks = new Map<IsoDate, Period>()
  for (const day of scoredPeriods(habit, logs, from, to, today)) {
    const week = weeks.get(weekStartOf(day.start))
    if (!week) weeks.set(weekStartOf(day.start), { ...day })
    else weeks.set(weekStartOf(day.start), { ...week, end: day.end, status: worse(week.status, day.status) })
  }
  return [...weeks.values()]
}

/** The status of a weekly limit's week from two of its days: a miss wins, then still open, then a success. */
function worse(a: DayStatus, b: DayStatus): DayStatus {
  for (const status of ['fail', 'pending', 'success'] as const)
    if (a === status || b === status) return status
  return a
}

function decided(periods: readonly Period[]): Period[] {
  return periods.filter((period) => period.status === 'success' || period.status === 'fail')
}

/**
 * True for a weekly goal that is still open this week, on Thursday or later, when the week's
 * total is below ceil(N × 3/7) or the goal can no longer be reached logging once on every
 * active day left (today included).
 */
export function isBehindThisWeek(habit: Habit, logs: LogIndex, today: IsoDate): boolean {
  const target = habit.target
  if (target.type !== 'WEEKLY_GOAL' || !isActiveOn(habit, today)) return false
  if (WEEKDAYS.indexOf(weekdayOf(today)) < BEHIND_FROM_WEEKDAY) return false
  if (evaluateDay(habit, logs, today, today) !== 'pending') return false
  const total = weekCountThrough(logs, today)
  const daysLeft = eachDay(today, addDays(weekStartOf(today), 6)).filter((day) =>
    isActiveOn(habit, day),
  ).length
  return total < Math.ceil(target.min * PACE_BY_THURSDAY) || total + daysLeft < target.min
}

/** The habit's "never miss twice" state today. */
export function missState(habit: Habit, logs: LogIndex, today: IsoDate): MissState {
  if (isBehindThisWeek(habit, logs, today)) return 'behind'
  const end = lastScoredDay(habit, today)
  const from = addDays(end, -MISS_LOOKBACK_DAYS)
  const recent = decided(
    missPeriods(habit, logs, from < habit.startDate ? habit.startDate : from, end, today),
  )
  const [last, beforeLast] = [recent.at(-1), recent.at(-2)]
  if (last?.status !== 'fail') return 'ok'
  return beforeLast?.status === 'fail' ? 'missed-twice' : 'missed-once'
}

/** A run of two or more missed periods in a row. */
export interface MissedTwiceRun {
  /** First day of the first missed period. */
  start: IsoDate
  /** Last day of the last missed period. */
  end: IsoDate
  /** How many periods in a row were missed (2 or more). */
  misses: number
  unit: StreakUnit
}

function decidedSinceStart(habit: Habit, logs: LogIndex, today: IsoDate): Period[] {
  const end = lastScoredDay(habit, today)
  return decided(missPeriods(habit, logs, habit.startDate, end, today))
}

/** Runs of two or more misses in a row that overlap `from`–`to`, oldest first. */
export function missedTwiceRuns(
  habit: Habit,
  logs: LogIndex,
  from: IsoDate,
  to: IsoDate,
  today: IsoDate,
): MissedTwiceRun[] {
  const unit = missUnit(habit)
  const runs: MissedTwiceRun[] = []
  let run: Period[] = []
  const close = () => {
    const first = run[0]
    const last = run.at(-1)
    if (first && last && run.length >= 2 && last.end >= from && first.start <= to) {
      runs.push({ start: first.start, end: last.end, misses: run.length, unit })
    }
    run = []
  }
  for (const period of decidedSinceStart(habit, logs, today)) {
    if (period.status === 'fail') run.push(period)
    else close()
  }
  close()
  return runs
}

/**
 * The run of two or more misses that is still open at the end of `at`: the last decided
 * periods up to then were all misses, with no success after them yet. Null when there is none.
 * On today it matches `missState(...) === 'missed-twice'` (apart from weekly goals behind pace).
 */
export function openMissedTwiceRun(
  habit: Habit,
  logs: LogIndex,
  at: IsoDate,
  today: IsoDate,
): MissedTwiceRun | null {
  const periods = decidedSinceStart(habit, logs, today).filter((period) => period.end <= at)
  const lastSuccess = periods.findLastIndex((period) => period.status === 'success')
  const misses = periods.slice(lastSuccess + 1)
  const first = misses[0]
  const last = misses.at(-1)
  if (!first || !last || misses.length < 2) return null
  return { start: first.start, end: last.end, misses: misses.length, unit: missUnit(habit) }
}

/**
 * Comebacks: periods done right after a single miss (success, miss, success; or a miss as the
 * very first decided period, then a success). Counted when the comeback falls in `from`–`to`.
 */
export function comebacks(habit: Habit, logs: LogIndex, from: IsoDate, to: IsoDate, today: IsoDate): number {
  const periods = decidedSinceStart(habit, logs, today)
  return periods.filter(
    (period, i) =>
      period.status === 'success' &&
      period.end >= from &&
      period.end <= to &&
      periods[i - 1]?.status === 'fail' &&
      periods[i - 2]?.status !== 'fail',
  ).length
}
