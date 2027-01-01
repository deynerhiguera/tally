import type { IsoDate } from './date'
import { RECOVERY_MODES, type Habit, type RecoveryMode, type RecoverySpan } from './habit'

/**
 * Recovery mode: a period of injury or illness. Each habit in it is paused (its days are
 * neutral) or kept at its minimum version (logging counts, not logging is never a miss). A
 * period is split into per-habit spans, so habits can return one by one, and a habit can come
 * back at its minimum version for a first week. Nothing ends a span except an end date the
 * user chose: a habit never restarts on its own.
 */

/** Longest private note a recovery period can have. */
export const MAX_RECOVERY_NOTE_LENGTH = 1000

/** Days a returning habit can spend at its minimum version before it counts in full again. */
export const RETURN_AT_MINIMUM_DAYS = 7

/** One habit's span inside a stored recovery period. */
export interface RecoveryPeriodSpan {
  id: string
  habitId: string
  mode: RecoveryMode
  startDate: IsoDate
  /** Last day, included. Absent while the habit hasn't returned. */
  endDate?: IsoDate
}

/** A recovery period with the spans of the habits in it. */
export interface RecoveryPeriod {
  id: string
  startDate: IsoDate
  /** Private note, e.g. what happened. */
  note?: string
  spans: RecoveryPeriodSpan[]
}

export function isRecoveryMode(value: unknown): value is RecoveryMode {
  return (RECOVERY_MODES as readonly unknown[]).includes(value)
}

export function validateRecoveryNote(note: string): string[] {
  return note.length > MAX_RECOVERY_NOTE_LENGTH
    ? [`The note can be at most ${MAX_RECOVERY_NOTE_LENGTH} characters.`]
    : []
}

const covers = (span: RecoverySpan, date: IsoDate) =>
  span.startDate <= date && (span.endDate === undefined || date <= span.endDate)

/**
 * The habit's recovery mode on `date`, or null. When spans overlap (two devices started periods
 * before syncing), the latest-started one wins, then the larger period id, so every device agrees.
 * It doesn't check whether the habit is active that day: `evaluateDay` does.
 */
export function recoveryModeOn(habit: Habit, date: IsoDate): RecoveryMode | null {
  let winner: RecoverySpan | undefined
  for (const span of habit.recovery ?? []) {
    if (!covers(span, date)) continue
    if (
      !winner ||
      span.startDate > winner.startDate ||
      (span.startDate === winner.startDate && span.periodId > winner.periodId)
    ) {
      winner = span
    }
  }
  return winner?.mode ?? null
}

/**
 * The last day of a period: the latest span end once every habit has returned, undefined
 * while any habit is still in it. A period with no habits ends on its start date.
 */
export function recoveryEndOf(period: RecoveryPeriod): IsoDate | undefined {
  let end = period.startDate
  for (const span of period.spans) {
    if (span.endDate === undefined) return undefined
    if (span.endDate > end) end = span.endDate
  }
  return end
}

/** The first period that a new one from `startDate` to `endDate` (open when undefined) would overlap. */
export function findOverlap(
  periods: readonly RecoveryPeriod[],
  startDate: IsoDate,
  endDate: IsoDate | undefined,
): RecoveryPeriod | undefined {
  return periods.find((period) => {
    const end = recoveryEndOf(period)
    return (end === undefined || startDate <= end) && (endDate === undefined || period.startDate <= endDate)
  })
}
