import { addDays, eachDay, monthEndOf, monthStartOf, type IsoDate } from './date'
import { evaluateDay, type LogIndex } from './evaluate'
import { isDoneValue, type Habit } from './habit'
import { recoveryModeOn } from './recovery'
import { streakUnit } from './stats'

/**
 * The focus habit of the month: one habit at a time gets extra attention, with a 30-day
 * first stretch and a 66-day goal (about how long a habit takes to feel automatic).
 */
export interface FocusPeriod {
  id: string
  habitId: string
  /** First day of the focus. */
  startDate: IsoDate
  /** Set when the focus ended (replaced): the period covers the days before this date. */
  endDate?: IsoDate
}

export const FOCUS_DECISIONS = ['KEEP', 'ADJUST', 'REPLACE'] as const
export type FocusDecisionKind = (typeof FOCUS_DECISIONS)[number]

/** `YYYY-MM` */
export type YearMonthText = `${number}-${number}`

/** The end-of-month decision about a focus habit. */
export interface FocusDecision {
  focusId: string
  /** The month that ended. */
  month: YearMonthText
  decision: FocusDecisionKind
  /** What changes (required for Adjust), or any comment. */
  note?: string
  decidedOn: IsoDate
}

/** Length of the first stretch shown as a bar of days. */
export const FOCUS_FIRST_DAYS = 30
/** Days done to aim for. */
export const FOCUS_GOAL_DAYS = 66
/** A focus that starts in the last days of a month skips that month's decision. */
export const FOCUS_DECISION_GRACE_DAYS = 7

export const MAX_FOCUS_NOTE_LENGTH = 500

export function isFocusDecision(value: unknown): value is FocusDecisionKind {
  return typeof value === 'string' && (FOCUS_DECISIONS as readonly string[]).includes(value)
}

export function isYearMonthText(value: unknown): value is YearMonthText {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value)
}

export const monthOfDate = (date: IsoDate): YearMonthText => date.slice(0, 7) as YearMonthText

/**
 * Whether the habit counts as done on a day of its focus. Day-scored habits: a successful day
 * (a scale habit without a rule: any logged day). Weekly and monthly goals: a day with a log
 * above 0. Minimum logs count as done.
 */
export function isFocusDoneOn(habit: Habit, logs: LogIndex, date: IsoDate, today: IsoDate): boolean {
  if (streakUnit(habit) !== 'day') {
    const value = logs.get(date)
    return value !== undefined && isDoneValue(value)
  }
  const status = evaluateDay(habit, logs, date, today)
  return status === 'success' || status === 'tracked'
}

/**
 * One day of the focus: done, missed, today not done yet, an optional minimum day during recovery
 * that wasn't done (`rest`, never a miss), or still to come. Paused days aren't focus days at all.
 */
export type FocusDayMark = 'done' | 'missed' | 'open' | 'rest' | 'future'

export interface FocusProgress {
  /** Day number of the focus today (1 on the start day); 0 before it starts. Paused days don't count. */
  day: number
  /** One mark per day of the first 30: done, missed, today not done yet, or still to come. */
  firstDays: FocusDayMark[]
  /** Days done in the first 30. */
  doneFirstDays: number
  /** Days done since the start, toward FOCUS_GOAL_DAYS. */
  doneDays: number
}

/** Progress of a focus up to today (or up to its end, when it was replaced). */
export function focusProgress(
  habit: Habit,
  logs: LogIndex,
  focus: FocusPeriod,
  today: IsoDate,
): FocusProgress {
  const lastDay = focus.endDate !== undefined && focus.endDate <= today ? addDays(focus.endDate, -1) : today
  // Paused days (recovery) are skipped: the 30 and 66 days count focus days, not calendar days.
  // Days still to come always count, since an open pause can't be known to end.
  const isFocusDay = (day: IsoDate) => day > lastDay || recoveryModeOn(habit, day) !== 'PAUSED'
  const days = eachDay(focus.startDate, lastDay).filter(isFocusDay)
  const done = new Set(days.filter((day) => isFocusDoneOn(habit, logs, day, today)))
  const first: IsoDate[] = []
  for (let day = focus.startDate; first.length < FOCUS_FIRST_DAYS; day = addDays(day, 1)) {
    if (isFocusDay(day)) first.push(day)
  }
  const firstDays = first.map((day): FocusDayMark => {
    if (done.has(day)) return 'done'
    if (day > lastDay) return 'future'
    if (recoveryModeOn(habit, day) === 'MINIMUM') return 'rest'
    return day === today ? 'open' : 'missed'
  })
  return {
    day: days.length,
    firstDays,
    doneFirstDays: firstDays.filter((mark) => mark === 'done').length,
    doneDays: done.size,
  }
}

/**
 * The month whose Keep / Adjust / Replace decision is due for an open focus, or null. Due
 * from the last day of a month on, until decided, for the latest month the focus covered,
 * unless the focus started in that month's last 7 days.
 */
export function pendingFocusDecision(
  focus: FocusPeriod,
  decisions: readonly FocusDecision[],
  today: IsoDate,
): YearMonthText | null {
  if (focus.endDate !== undefined) return null
  const thisMonthEnd = monthEndOf(today)
  const monthEnd = today === thisMonthEnd ? thisMonthEnd : addDays(monthStartOf(today), -1)
  if (focus.startDate > addDays(monthEnd, -FOCUS_DECISION_GRACE_DAYS)) return null
  const month = monthOfDate(monthEnd)
  const decided = decisions.some((d) => d.focusId === focus.id && d.month === month)
  return decided ? null : month
}
