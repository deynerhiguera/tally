import type { IsoDate } from '../domain/date'
import { monthOfDate, type FocusDecision, type FocusPeriod } from '../domain/focus'
import type { Habit } from '../domain/habit'
import type { FocusState } from './habit-repository'
import { InvalidInputError, type FocusDecisionInput } from './parse'

/** Focus periods and decisions, as stored. */
export interface FocusData {
  periods: FocusPeriod[]
  decisions: FocusDecision[]
}

/** Sorted newest first, with the open period as `current`. */
export function toFocusState({ periods, decisions }: FocusData): FocusState {
  return {
    current: periods.find((period) => period.endDate === undefined) ?? null,
    periods: [...periods].sort((a, b) => b.startDate.localeCompare(a.startDate)),
    decisions: [...decisions].sort((a, b) => b.month.localeCompare(a.month)),
  }
}

/**
 * Makes `habitId` the focus from `startDate`. The current focus ends that day; if it started
 * on or after that day, it is removed with its decisions instead (a correction).
 */
export function setFocus(
  data: FocusData,
  habits: readonly Habit[],
  habitId: string,
  startDate: IsoDate,
  newId: string,
): FocusData {
  const habit = habits.find((h) => h.id === habitId)
  if (!habit) throw new InvalidInputError(`Habit ${habitId} does not exist.`)
  if (startDate < habit.startDate) {
    throw new InvalidInputError(
      `"${habit.name}" starts on ${habit.startDate}; the focus can't start before it.`,
    )
  }
  if (habit.archivedDate !== undefined && habit.archivedDate <= startDate) {
    throw new InvalidInputError(`"${habit.name}" is archived. Unarchive it to make it the focus habit.`)
  }
  const current = data.periods.find((period) => period.endDate === undefined)
  let periods = data.periods
  let decisions = data.decisions
  if (current && startDate <= current.startDate) {
    periods = periods.filter((period) => period.id !== current.id)
    decisions = decisions.filter((decision) => decision.focusId !== current.id)
  } else if (current) {
    periods = periods.map((period) => (period.id === current.id ? { ...period, endDate: startDate } : period))
  }
  return { periods: [...periods, { id: newId, habitId, startDate }], decisions }
}

/** Saves the decision for the current focus; Replace also starts the new focus on `input.date`. */
export function decideFocus(
  data: FocusData,
  habits: readonly Habit[],
  input: FocusDecisionInput,
  newId: string,
): FocusData {
  const current = data.periods.find((period) => period.endDate === undefined)
  if (!current) throw new InvalidInputError('There is no focus habit to decide on.')
  if (input.month > monthOfDate(input.date))
    throw new InvalidInputError("You can't decide on a future month.")
  if (input.decision === 'REPLACE' && input.newHabitId === current.habitId) {
    throw new InvalidInputError('Pick a different habit to replace the focus habit.')
  }
  const decision: FocusDecision = {
    focusId: current.id,
    month: input.month,
    decision: input.decision,
    decidedOn: input.date,
  }
  if (input.note !== undefined) decision.note = input.note
  const next: FocusData = {
    periods: data.periods,
    decisions: [
      ...data.decisions.filter((d) => !(d.focusId === current.id && d.month === input.month)),
      decision,
    ],
  }
  if (input.decision !== 'REPLACE') return next
  return setFocus(next, habits, input.newHabitId as string, input.date, newId)
}
