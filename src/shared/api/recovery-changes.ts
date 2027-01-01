import { addDays, type IsoDate } from '../domain/date'
import { supportsMinimum, type Habit, type RecoveryMode } from '../domain/habit'
import {
  findOverlap,
  recoveryEndOf,
  RETURN_AT_MINIMUM_DAYS,
  type RecoveryPeriod,
  type RecoveryPeriodSpan,
} from '../domain/recovery'
import { InvalidInputError, type RecoveryEndInput, type RecoveryStartInput } from './parse'

/**
 * The rules for changing recovery periods, shared by the SQLite store and the in-memory
 * repository. Each function checks the change and returns the period as it should be saved;
 * nothing here touches storage. `newId` makes ids for new periods and spans.
 */

function findHabit(habits: readonly Habit[], id: string): Habit {
  const habit = habits.find((h) => h.id === id)
  if (!habit) throw new InvalidInputError(`Habit ${id} does not exist.`)
  return habit
}

function assertHasMinimum(habit: Habit): void {
  if (!supportsMinimum(habit.target.type)) {
    throw new InvalidInputError(`${habit.name} can't have a minimum version. Keep it paused.`)
  }
  if (!habit.minimumVersion) {
    throw new InvalidInputError(`${habit.name} has no minimum version yet. Write one, or keep it paused.`)
  }
}

/**
 * A new period: each listed habit is paused or kept at its minimum version from the start date
 * (which can be in the past) until the end date, or until it is brought back. Refused when it
 * overlaps another period, for a habit archived by the start date, or for Minimum on a habit
 * with no minimum version.
 */
export function startRecovery(
  periods: readonly RecoveryPeriod[],
  habits: readonly Habit[],
  input: RecoveryStartInput,
  newId: () => string,
): RecoveryPeriod {
  const overlap = findOverlap(periods, input.startDate, input.endDate)
  if (overlap) {
    const end = recoveryEndOf(overlap)
    throw new InvalidInputError(
      end === undefined
        ? `A recovery period is already open since ${overlap.startDate}. Bring its habits back first, or change it.`
        : `This overlaps the recovery period from ${overlap.startDate} to ${end}.`,
    )
  }
  const spans = input.habits.map(({ habitId, mode }): RecoveryPeriodSpan => {
    const habit = findHabit(habits, habitId)
    if (habit.archivedDate !== undefined && habit.archivedDate <= input.startDate) {
      throw new InvalidInputError(`${habit.name} is archived. Bring it back first, or leave it out.`)
    }
    if (mode === 'MINIMUM') assertHasMinimum(habit)
    const span: RecoveryPeriodSpan = { id: newId(), habitId, mode, startDate: input.startDate }
    if (input.endDate !== undefined) span.endDate = input.endDate
    return span
  })
  const period: RecoveryPeriod = { id: newId(), startDate: input.startDate, spans }
  if (input.note !== undefined) period.note = input.note
  return period
}

/**
 * Brings the chosen habits back: they count again from `resumeDate`. With `minimumFirstWeek`,
 * the ones that have a minimum version spend their first week at it. Habits left out stay in
 * recovery: nothing restarts without being chosen.
 */
export function endRecovery(
  period: RecoveryPeriod,
  habits: readonly Habit[],
  input: RecoveryEndInput,
  newId: () => string,
): RecoveryPeriod {
  const spans = [...period.spans]
  for (const habitId of input.habitIds) {
    const habit = findHabit(habits, habitId)
    const index = spans.findIndex(
      (span) => span.habitId === habitId && (span.endDate === undefined || span.endDate >= input.resumeDate),
    )
    const running = spans[index]
    if (!running)
      throw new InvalidInputError(`${habit.name} isn't in this recovery period, or is already back.`)
    if (input.resumeDate <= running.startDate) {
      throw new InvalidInputError(`${habit.name} can come back from ${addDays(running.startDate, 1)} on.`)
    }
    spans[index] = { ...running, endDate: addDays(input.resumeDate, -1) }
    if (input.minimumFirstWeek && supportsMinimum(habit.target.type) && habit.minimumVersion) {
      spans.push({
        id: newId(),
        habitId,
        mode: 'MINIMUM',
        startDate: input.resumeDate,
        endDate: addDays(input.resumeDate, RETURN_AT_MINIMUM_DAYS - 1),
      })
    }
  }
  return { ...period, spans }
}

/** Switches a habit in the period to another mode from `fromDate` on. */
export function changeRecoveryMode(
  period: RecoveryPeriod,
  habit: Habit,
  mode: RecoveryMode,
  fromDate: IsoDate,
  newId: () => string,
): RecoveryPeriod {
  if (mode === 'MINIMUM') assertHasMinimum(habit)
  const index = period.spans.findIndex(
    (span) =>
      span.habitId === habit.id &&
      span.startDate <= fromDate &&
      (span.endDate === undefined || span.endDate >= fromDate),
  )
  const running = period.spans[index]
  if (!running) throw new InvalidInputError(`${habit.name} isn't in this recovery period on ${fromDate}.`)
  if (running.mode === mode) return period
  const spans = [...period.spans]
  if (running.startDate === fromDate) {
    spans[index] = { ...running, mode }
  } else {
    spans[index] = { ...running, endDate: addDays(fromDate, -1) }
    const next: RecoveryPeriodSpan = { id: newId(), habitId: habit.id, mode, startDate: fromDate }
    if (running.endDate !== undefined) next.endDate = running.endDate
    spans.push(next)
  }
  return { ...period, spans }
}
