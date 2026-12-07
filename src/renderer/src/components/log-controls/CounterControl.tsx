import { effortOf, withEffort, withNote } from '@shared/domain/habit'
import type { LogControlProps } from './types'

interface CounterControlProps extends LogControlProps {
  /** Weekly limits and goals: total for the week up to the selected day. */
  weekCount?: number
  /** Monthly goals: total for the month up to the selected day. */
  monthCount?: number
}

export function CounterControl({ habit, value, onSet, onClear, weekCount, monthCount }: CounterControlProps) {
  const count = value?.type === 'COUNT' ? value.count : 0
  const target = habit.target
  // The number shown after "of": the limit, or the weekly or monthly goal.
  const max =
    target.type === 'DAILY_LIMIT' || target.type === 'WEEKLY_LIMIT'
      ? target.max
      : target.type === 'WEEKLY_GOAL' || target.type === 'MONTHLY_GOAL'
        ? target.min
        : 0
  const progress =
    monthCount !== undefined
      ? `${monthCount} of ${max} this month`
      : weekCount !== undefined
        ? `${weekCount} of ${max} this week`
        : `of ${max} today`
  // Changing the count keeps the note and the effort; going back to 0 removes the log (and its note).
  const setCount = (next: number) =>
    next <= 0
      ? onClear()
      : onSet(
          withEffort(withNote({ type: 'COUNT', count: next }, value?.note), value ? effortOf(value) : 'FULL'),
        )

  return (
    <div className="counter">
      <button
        type="button"
        className="icon"
        aria-label={`Decrease ${habit.name}`}
        disabled={count === 0}
        onClick={() => setCount(count - 1)}
      >
        −
      </button>
      <output aria-label={`${habit.name} count`} className="counter-value">
        {count}
      </output>
      <button
        type="button"
        className="icon"
        aria-label={`Increase ${habit.name}`}
        onClick={() => setCount(count + 1)}
      >
        +
      </button>
      <span className="muted">{progress}</span>
    </div>
  )
}
