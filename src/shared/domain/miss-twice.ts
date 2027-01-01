import { addDays, eachDay, monthEndOf, weekStartOf, weekdayOf, WEEKDAYS, type IsoDate } from './date'
import {
  evaluateDay,
  hasRecoveryIn,
  isActiveOn,
  isPartialPeriod,
  monthCountThrough,
  weekCountThrough,
  type DayStatus,
  type LogIndex,
} from './evaluate'
import type { Habit } from './habit'
import { lastScoredDay, scoredPeriods, streakUnit, type Period, type StreakUnit } from './stats'

/**
 * "Never miss twice": missing once is an accident, missing twice is the start of a new habit.
 *
 * - `missed-once`: the last decided period (day, week or month) was a miss.
 * - `missed-twice`: the last two decided periods were misses.
 * - `behind`: a weekly goal that is behind pace from Thursday on (see `isBehindThisWeek`).
 * - `ok`: anything else, including habits that only track a trend, and weekly or monthly goals
 *   whose current period is on pace (see `isOnPace`): an older miss doesn't override them.
 *
 * Pending periods (today, an open week), partial periods and days off are skipped, like streaks do. Weekly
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

/**
 * The status of a weekly limit's week from two of its days: a miss wins, then still open, then
 * not a miss (partial), then a success, then recovery.
 */
function worse(a: DayStatus, b: DayStatus): DayStatus {
  for (const status of ['fail', 'pending', 'partial', 'success', 'paused', 'rest'] as const)
    if (a === status || b === status) return status
  return a
}

/** A recovery period (paused or unlogged minimum periods) separates runs of misses: it starts over. */
const isRecovery = (period: Period) => period.status === 'paused' || period.status === 'rest'

/**
 * Successes and misses, in order, with one recovery period kept between them wherever the
 * habit was in recovery, so that a miss before it and one after it don't make a run.
 */
function decided(periods: readonly Period[]): Period[] {
  const kept: Period[] = []
  for (const period of periods) {
    const last = kept.at(-1)
    if (period.status === 'success' || period.status === 'fail') kept.push(period)
    else if (isRecovery(period) && last && !isRecovery(last)) kept.push(period)
  }
  return kept
}

/** Active days from `from` to `to`, both included. */
function activeDaysIn(habit: Habit, from: IsoDate, to: IsoDate): number {
  return eachDay(from, to).filter((day) => isActiveOn(habit, day)).length
}

/**
 * True for a weekly goal that is still open this week, on Thursday or later, when the week's
 * total is below ceil(N × 3/7) or the goal can no longer be reached logging once on every
 * active day left (today included). Never in a partial week (one the habit doesn't fully
 * cover), since such a week can't be missed.
 */
export function isBehindThisWeek(habit: Habit, logs: LogIndex, today: IsoDate): boolean {
  const target = habit.target
  if (target.type !== 'WEEKLY_GOAL' || !isActiveOn(habit, today)) return false
  if (WEEKDAYS.indexOf(weekdayOf(today)) < BEHIND_FROM_WEEKDAY) return false
  if (evaluateDay(habit, logs, today, today) !== 'pending') return false
  const weekEnd = addDays(weekStartOf(today), 6)
  if (isPartialPeriod(habit, weekStartOf(today), weekEnd)) return false
  if (hasRecoveryIn(habit, weekStartOf(today), weekEnd)) return false
  const total = weekCountThrough(logs, today)
  const daysLeft = activeDaysIn(habit, today, weekEnd)
  return total < Math.ceil(target.min * PACE_BY_THURSDAY) || total + daysLeft < target.min
}

/**
 * True for a weekly or monthly goal whose current period is still open and on pace: something
 * was logged in it, it isn't behind (`isBehindThisWeek`) and the goal can still be reached
 * logging once on every active day left. An older run of misses then doesn't count against it.
 * Other habits are never "on pace": their current day is decided as soon as it is done.
 */
export function isOnPace(habit: Habit, logs: LogIndex, today: IsoDate): boolean {
  const target = habit.target
  if (target.type !== 'WEEKLY_GOAL' && target.type !== 'MONTHLY_GOAL') return false
  // Not started yet or archived: there is no open period to be on pace in.
  if (today < habit.startDate || lastScoredDay(habit, today) !== today) return false
  const weekly = target.type === 'WEEKLY_GOAL'
  const total = weekly ? weekCountThrough(logs, today) : monthCountThrough(logs, today)
  const periodEnd = weekly ? addDays(weekStartOf(today), 6) : monthEndOf(today)
  // Nothing logged yet, already reached (no longer open), or behind.
  if (total === 0 || total >= target.min || isBehindThisWeek(habit, logs, today)) return false
  return total + activeDaysIn(habit, today, periodEnd) >= target.min
}

/** The habit's "never miss twice" state today. */
export function missState(habit: Habit, logs: LogIndex, today: IsoDate): MissState {
  if (isBehindThisWeek(habit, logs, today)) return 'behind'
  if (isOnPace(habit, logs, today)) return 'ok'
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
 * On today it matches `missState(...) === 'missed-twice'`, apart from weekly goals behind pace
 * and goals on pace (`isOnPace`).
 */
export function openMissedTwiceRun(
  habit: Habit,
  logs: LogIndex,
  at: IsoDate,
  today: IsoDate,
): MissedTwiceRun | null {
  const periods = decidedSinceStart(habit, logs, today).filter((period) => period.end <= at)
  const lastSuccess = periods.findLastIndex((period) => period.status === 'success' || isRecovery(period))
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
