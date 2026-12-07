import {
  effortOf,
  isDoneValue,
  withEffort,
  type Effort,
  type Habit,
  type LogValue,
} from '@shared/domain/habit'

interface EffortToggleProps {
  habit: Habit
  /** The value logged on the selected day, if any. */
  value: LogValue | undefined
  onSet(value: LogValue): void
}

const EFFORTS: { effort: Effort; label: string }[] = [
  { effort: 'FULL', label: 'Full' },
  { effort: 'MINIMUM', label: 'Minimum' },
]

/**
 * Full / Minimum switch for habits with a minimum version. A daily check can be logged as
 * Minimum straight away; a count needs a count first. Both count as done.
 */
export function EffortToggle({ habit, value, onSet }: EffortToggleProps) {
  const done = value !== undefined && isDoneValue(value)
  const current = done ? effortOf(value) : null
  const canStartWithIt = habit.target.type === 'DAILY_CHECK'

  function choose(effort: Effort) {
    if (done) {
      if (effort !== current) onSet(withEffort(value, effort))
    } else if (canStartWithIt) {
      onSet(withEffort({ type: 'CHECK', done: true }, effort))
    }
  }

  return (
    <div
      className="segmented-buttons effort-toggle"
      role="group"
      aria-label={`${habit.name} effort`}
      title={`Minimum: ${habit.minimumVersion ?? ''}`}
    >
      {EFFORTS.map(({ effort, label }) => (
        <button
          key={effort}
          type="button"
          aria-pressed={current === effort}
          className={current === effort ? 'on' : ''}
          disabled={!done && !canStartWithIt}
          onClick={() => choose(effort)}
        >
          {label}
        </button>
      ))}
    </div>
  )
}
