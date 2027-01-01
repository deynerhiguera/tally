import { useState } from 'react'
import { Link } from 'react-router'
import type { FocusDecisionInput } from '@shared/api/parse'
import type { IsoDate } from '@shared/domain/date'
import { indexLogs } from '@shared/domain/evaluate'
import {
  FOCUS_FIRST_DAYS,
  FOCUS_GOAL_DAYS,
  focusProgress,
  type FocusDayMark,
  type FocusPeriod,
  type YearMonthText,
} from '@shared/domain/focus'
import type { Habit, HabitLog } from '@shared/domain/habit'
import { errorMessage } from '../lib/errors'
import { formatDayTitle, formatMonthName } from '../lib/format'

const MARK_LABEL: Record<FocusDayMark, string> = {
  done: 'done',
  missed: 'missed',
  open: 'today, not done yet',
  rest: 'optional during recovery, not done',
  future: 'to come',
}

interface FocusCardProps {
  habit: Habit
  focus: FocusPeriod
  /** Every log of the focus habit. */
  logs: HabitLog[]
  today: IsoDate
  /** The month whose Keep / Adjust / Replace decision is due, if any. */
  pendingMonth: YearMonthText | null
  /** Habits that can become the new focus on Replace. */
  candidates: Habit[]
  onDecide(input: FocusDecisionInput): Promise<void>
}

/** The focus habit at the top of Today: a bar of the first 30 days, days done toward 66, and the reward. */
export function FocusCard({ habit, focus, logs, today, pendingMonth, candidates, onDecide }: FocusCardProps) {
  const progress = focusProgress(habit, indexLogs(logs), focus, today)
  return (
    <section className="focus-card" aria-label="Focus habit">
      <div className="focus-head">
        <span className="focus-label">Focus habit</span>
        <Link to={`/habits/${habit.id}`} className="focus-name">
          {habit.name}
        </Link>
        <span className="muted">
          {progress.day <= FOCUS_FIRST_DAYS
            ? `Day ${progress.day} of ${FOCUS_FIRST_DAYS}`
            : `Day ${progress.day} · since ${formatDayTitle(focus.startDate)}`}
        </span>
      </div>
      <ol
        className="focus-days"
        aria-label={`First ${FOCUS_FIRST_DAYS} days: ${progress.doneFirstDays} done`}
      >
        {progress.firstDays.map((mark, i) => (
          <li key={i} className={`focus-day ${mark}`} title={`Day ${i + 1}: ${MARK_LABEL[mark]}`} />
        ))}
      </ol>
      <div className="focus-goal">
        <progress
          max={FOCUS_GOAL_DAYS}
          value={Math.min(progress.doneDays, FOCUS_GOAL_DAYS)}
          aria-label={`Days done toward ${FOCUS_GOAL_DAYS}`}
        />
        <span>
          <strong>{progress.doneDays}</strong> of {FOCUS_GOAL_DAYS} days done
        </span>
      </div>
      {habit.reward && <p className="focus-reward">Earn it: {habit.reward}</p>}
      {pendingMonth && (
        <FocusDecisionPrompt
          habit={habit}
          month={pendingMonth}
          today={today}
          candidates={candidates}
          onDecide={onDecide}
        />
      )}
    </section>
  )
}

interface PromptProps {
  habit: Habit
  month: YearMonthText
  today: IsoDate
  candidates: Habit[]
  onDecide(input: FocusDecisionInput): Promise<void>
}

/** End of month: Keep, Adjust (say what changes) or Replace (pick the next focus habit). */
function FocusDecisionPrompt({ habit, month, today, candidates, onDecide }: PromptProps) {
  const [mode, setMode] = useState<'choose' | 'ADJUST' | 'REPLACE'>('choose')
  const [note, setNote] = useState('')
  const [newHabitId, setNewHabitId] = useState(candidates[0]?.id ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function decide(input: Omit<FocusDecisionInput, 'month' | 'date'>) {
    setBusy(true)
    setError(null)
    try {
      await onDecide({ ...input, month, date: today })
    } catch (e) {
      setError(errorMessage(e))
      setBusy(false)
    }
  }

  return (
    <div className="focus-decision" role="group" aria-label="Focus decision">
      <p>
        <strong>End of {formatMonthName(month)}.</strong> Keep {habit.name} as your focus habit, adjust it, or
        replace it?
      </p>
      {mode === 'choose' && (
        <div className="button-row">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={() => void decide({ decision: 'KEEP' })}
          >
            Keep
          </button>
          <button type="button" onClick={() => setMode('ADJUST')}>
            Adjust
          </button>
          <button type="button" onClick={() => setMode('REPLACE')} disabled={candidates.length === 0}>
            Replace
          </button>
        </div>
      )}
      {mode === 'ADJUST' && (
        <form
          className="focus-decision-form"
          onSubmit={(event) => {
            event.preventDefault()
            void decide({ decision: 'ADJUST', note })
          }}
        >
          <label className="field">
            <span>What changes?</span>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              maxLength={500}
              placeholder="e.g. Read in the morning instead of at night"
            />
          </label>
          <div className="button-row">
            <button type="button" onClick={() => setMode('choose')}>
              Back
            </button>
            <button type="submit" className="primary" disabled={busy}>
              Save adjustment
            </button>
          </div>
        </form>
      )}
      {mode === 'REPLACE' && (
        <form
          className="focus-decision-form"
          onSubmit={(event) => {
            event.preventDefault()
            void decide({ decision: 'REPLACE', newHabitId })
          }}
        >
          <label className="field">
            <span>New focus habit</span>
            <select value={newHabitId} onChange={(e) => setNewHabitId(e.target.value)}>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </option>
              ))}
            </select>
          </label>
          <div className="button-row">
            <button type="button" onClick={() => setMode('choose')}>
              Back
            </button>
            <button type="submit" className="primary" disabled={busy}>
              Replace focus habit
            </button>
          </div>
        </form>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </div>
  )
}
