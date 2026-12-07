import { useState, type FormEvent } from 'react'
import type { FocusState } from '@shared/api/habit-repository'
import { addDays, type IsoDate } from '@shared/domain/date'
import { indexLogs } from '@shared/domain/evaluate'
import { FOCUS_GOAL_DAYS, focusProgress } from '@shared/domain/focus'
import type { Habit, HabitLog } from '@shared/domain/habit'
import { errorMessage } from '../lib/errors'
import { formatDayTitle, formatMonthName } from '../lib/format'

const DECISION_LABEL = { KEEP: 'Kept', ADJUST: 'Adjusted', REPLACE: 'Replaced' } as const

interface FocusPanelProps {
  habit: Habit
  /** Every habit, to name the current focus. */
  habits: Habit[]
  logs: HabitLog[]
  focus: FocusState
  today: IsoDate
  onSet(startDate: IsoDate): Promise<void>
}

/** On a habit's page: its focus progress and decisions, or a button to make it the focus habit. */
export function FocusPanel({ habit, habits, logs, focus, today, onSet }: FocusPanelProps) {
  const [startDate, setStartDate] = useState<string>(today)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const periods = focus.periods.filter((period) => period.habitId === habit.id)
  const isFocus = focus.current?.habitId === habit.id
  const currentName = habits.find((h) => h.id === focus.current?.habitId)?.name
  const ids = new Set(periods.map((period) => period.id))
  const decisions = focus.decisions.filter((decision) => ids.has(decision.focusId))
  const progress =
    isFocus && focus.current ? focusProgress(habit, indexLogs(logs), focus.current, today) : null

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await onSet(startDate as IsoDate)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (habit.archivedDate !== undefined && periods.length === 0) return null

  return (
    <section className="panel" aria-label="Focus">
      <h2>Focus</h2>
      {progress && focus.current ? (
        <p>
          Your focus habit since {formatDayTitle(focus.current.startDate)}: day {progress.day},{' '}
          <strong>{progress.doneDays}</strong> of {FOCUS_GOAL_DAYS} days done.
        </p>
      ) : (
        habit.archivedDate === undefined && (
          <form className="focus-set" onSubmit={(event) => void submit(event)}>
            <p className="muted">
              {currentName
                ? `Replaces ${currentName} as the focus habit.`
                : 'Give this habit extra attention: a 30-day bar on Today and a 66-day goal.'}
            </p>
            <label className="field-inline">
              <span>Start date</span>
              <input
                type="date"
                value={startDate}
                max={today}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </label>
            <button type="submit" disabled={busy || startDate === ''}>
              Make focus habit
            </button>
          </form>
        )
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {(periods.some((period) => period.endDate !== undefined) || decisions.length > 0) && (
        <ul className="focus-history" aria-label="Focus history">
          {periods
            .filter((period) => period.endDate !== undefined)
            .map((period) => (
              <li key={period.id}>
                Focus from {formatDayTitle(period.startDate)} to{' '}
                {formatDayTitle(addDays(period.endDate as IsoDate, -1))}
              </li>
            ))}
          {decisions.map((decision) => (
            <li key={`${decision.focusId}-${decision.month}`}>
              {formatMonthName(decision.month)}: {DECISION_LABEL[decision.decision]}
              {decision.note && <span className="muted"> — {decision.note}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
