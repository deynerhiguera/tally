import { addDays, eachDay, monthEndOf, monthStartOf, weekStartOf, type IsoDate } from './date'
import { goalOn, isScheduledOn, meetsScaleRule, type Habit, type HabitLog, type LogValue } from './habit'
import { recoveryModeOn } from './recovery'
import { isOnTime } from './time'

/**
 * The outcome of one habit on one day.
 * - `success` / `fail`: the day counts toward streaks and the success rate.
 * - `pending`: today, not decided yet. It never breaks a streak.
 * - `tracked` / `untracked`: scale habit without a rule (trend only), logged or not.
 * - `partial`: a weekly or monthly goal's period that ended below the goal, but that the habit
 *   didn't fully cover (it started or was archived mid-period). Not a miss: skipped like a day off.
 *   A week or month with recovery days that ends below the goal (or over a weekly limit) is too.
 * - `paused`: the habit is paused for a recovery period. Neutral, like a day off.
 * - `rest`: the habit is at its minimum version during recovery and wasn't done (yet). Optional,
 *   so never a miss; a logged day is a `success`.
 * - `inactive`: before the start date, after archiving, or on a day off in the habit's schedule.
 * - `future`: after today.
 */
export type DayStatus =
  | 'success'
  | 'fail'
  | 'pending'
  | 'partial'
  | 'paused'
  | 'rest'
  | 'tracked'
  | 'untracked'
  | 'inactive'
  | 'future'

/** Logs of one habit indexed by date, for fast lookups. */
export type LogIndex = ReadonlyMap<IsoDate, LogValue>

export function indexLogs(logs: readonly HabitLog[]): LogIndex {
  return new Map(logs.map((log) => [log.date, log.value]))
}

function valueOf<T extends LogValue['type']>(
  logs: LogIndex,
  date: IsoDate,
  type: T,
): Extract<LogValue, { type: T }> | undefined {
  const value = logs.get(date)
  return value?.type === type ? (value as Extract<LogValue, { type: T }>) : undefined
}

function countOn(logs: LogIndex, date: IsoDate): number {
  return valueOf(logs, date, 'COUNT')?.count ?? 0
}

/** Weekly-limit total from Monday up to and including `date`. */
export function weekCountThrough(logs: LogIndex, date: IsoDate): number {
  return eachDay(weekStartOf(date), date).reduce((sum, day) => sum + countOn(logs, day), 0)
}

/** Monthly-goal total from the first of the month up to and including `date`. */
export function monthCountThrough(logs: LogIndex, date: IsoDate): number {
  return eachDay(monthStartOf(date), date).reduce((sum, day) => sum + countOn(logs, day), 0)
}

/** True when the habit applies on `date`: started, not archived, and scheduled that weekday. */
export function isActiveOn(habit: Habit, date: IsoDate): boolean {
  return (
    date >= habit.startDate &&
    (habit.archivedDate === undefined || date < habit.archivedDate) &&
    isScheduledOn(habit, date)
  )
}

/**
 * True when the habit doesn't cover every scheduled day of `from`–`to`: some of them fall before
 * its start date or from its archive date on. Days off in its schedule don't make a period partial.
 */
export function isPartialPeriod(habit: Habit, from: IsoDate, to: IsoDate): boolean {
  return eachDay(from, to).some((day) => isScheduledOn(habit, day) && !isActiveOn(habit, day))
}

/** True when the habit is in recovery (paused or at its minimum) on an active day of `from`–`to`. */
export function hasRecoveryIn(habit: Habit, from: IsoDate, to: IsoDate): boolean {
  if (!habit.recovery?.length) return false
  return eachDay(from, to).some((day) => isActiveOn(habit, day) && recoveryModeOn(habit, day) !== null)
}

/** A finished period below the goal: not a miss when the habit didn't fully cover it or had recovery days. */
function missOrPartial(habit: Habit, from: IsoDate, to: IsoDate): DayStatus {
  return isPartialPeriod(habit, from, to) || hasRecoveryIn(habit, from, to) ? 'partial' : 'fail'
}

/**
 * Scores one day. Rules:
 * - Daily check: done → success; not logged → miss (pending today).
 * - Daily limit: count ≤ max → success; no log counts as 0. Over the limit fails at once,
 *   within the limit today is still pending.
 * - Weekly limit: the week total up to that day ≤ max (weeks start Monday).
 * - Weekly goal: every day of a week shares the week's result. Success once the week total
 *   reaches min; until the week is over it is pending; a finished week below min fails, or is
 *   `partial` when the habit didn't cover the whole week (see `isPartialPeriod`).
 * - Monthly goal: the same, per calendar month.
 * - Target time: at or before the goal → success; not logged → miss (pending today).
 * - Daily scale: with a rule, scored like a check; without one, only tracked.
 * Recovery (see `domain/recovery.ts`) then applies: a paused day is `paused`, unless its week or
 * month still met the goal; a minimum day that isn't a success is `rest`.
 */
export function evaluateDay(habit: Habit, logs: LogIndex, date: IsoDate, today: IsoDate): DayStatus {
  if (date > today) return 'future'
  if (!isActiveOn(habit, date)) return 'inactive'
  const status = scoreDay(habit, logs, date, today)
  const mode = habit.recovery?.length ? recoveryModeOn(habit, date) : null
  if (mode === null || status === 'success') {
    // A paused day in a week or month that met its goal shares the success; a paused daily
    // habit stays neutral even when it was logged.
    if (mode !== 'PAUSED' || isPeriodTarget(habit)) return status
  }
  if (mode === 'PAUSED') return 'paused'
  return status === 'fail' || status === 'pending' ? 'rest' : status
}

const isPeriodTarget = (habit: Habit) =>
  habit.target.type === 'WEEKLY_GOAL' ||
  habit.target.type === 'MONTHLY_GOAL' ||
  habit.target.type === 'WEEKLY_LIMIT'

function scoreDay(habit: Habit, logs: LogIndex, date: IsoDate, today: IsoDate): DayStatus {
  const isToday = date === today
  const target = habit.target

  switch (target.type) {
    case 'DAILY_CHECK': {
      if (valueOf(logs, date, 'CHECK')?.done) return 'success'
      return isToday ? 'pending' : 'fail'
    }
    case 'DAILY_LIMIT': {
      if (countOn(logs, date) > target.max) return 'fail'
      return isToday ? 'pending' : 'success'
    }
    case 'WEEKLY_LIMIT': {
      if (weekCountThrough(logs, date) > target.max) {
        const weekStart = weekStartOf(date)
        return hasRecoveryIn(habit, weekStart, addDays(weekStart, 6)) ? 'partial' : 'fail'
      }
      return isToday ? 'pending' : 'success'
    }
    case 'WEEKLY_GOAL': {
      const weekStart = weekStartOf(date)
      const weekEnd = addDays(weekStart, 6)
      if (weekCountThrough(logs, weekEnd < today ? weekEnd : today) >= target.min) return 'success'
      if (weekEnd >= today) return 'pending'
      return missOrPartial(habit, weekStart, weekEnd)
    }
    case 'MONTHLY_GOAL': {
      const monthEnd = monthEndOf(date)
      if (monthCountThrough(logs, monthEnd < today ? monthEnd : today) >= target.min) return 'success'
      if (monthEnd >= today) return 'pending'
      return missOrPartial(habit, monthStartOf(date), monthEnd)
    }
    case 'TARGET_TIME': {
      const logged = valueOf(logs, date, 'TIME')
      if (logged) return isOnTime(logged.time, goalOn(target, date)) ? 'success' : 'fail'
      return isToday ? 'pending' : 'fail'
    }
    case 'DAILY_SCALE': {
      const logged = valueOf(logs, date, 'SCALE')
      if (!target.rule) return logged ? 'tracked' : 'untracked'
      if (logged) return meetsScaleRule(logged.level, target.rule) ? 'success' : 'fail'
      return isToday ? 'pending' : 'fail'
    }
  }
}

/** Statuses for every day in a range, e.g. one row of the month grid. */
export function evaluateRange(
  habit: Habit,
  logs: LogIndex,
  from: IsoDate,
  to: IsoDate,
  today: IsoDate,
): Map<IsoDate, DayStatus> {
  return new Map(eachDay(from, to).map((date) => [date, evaluateDay(habit, logs, date, today)]))
}
