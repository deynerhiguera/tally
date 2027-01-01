import { useEffect, useState, type FormEvent } from 'react'
import type { HabitInput } from '@shared/api/habit-repository'
import { addDays, type IsoDate } from '@shared/domain/date'
import { supportsMinimum, type Habit, type RecoveryMode } from '@shared/domain/habit'
import {
  MAX_RECOVERY_NOTE_LENGTH,
  recoveryEndOf,
  recoveryModeOn,
  type RecoveryPeriod,
} from '@shared/domain/recovery'
import { useDataVersion } from '../api/data-version'
import { useApi } from '../api/useApi'
import { errorMessage } from '../lib/errors'
import { formatShortDate } from '../lib/format'
import { today } from '../lib/today'

const MODE_LABEL: Record<RecoveryMode, string> = { PAUSED: 'Paused', MINIMUM: 'Minimum' }

/** The editable part of a habit, to save a minimum version written here. */
function toInput(habit: Habit): HabitInput {
  const input: HabitInput & Partial<Pick<Habit, 'id' | 'archivedDate' | 'recovery'>> = { ...habit }
  delete input.id
  delete input.archivedDate
  delete input.recovery
  return input
}

const canHaveMinimum = (habit: Habit) => supportsMinimum(habit.target.type)

/** A period is open while a habit is still in it today or later. */
function isOpen(period: RecoveryPeriod, current: IsoDate): boolean {
  const end = recoveryEndOf(period)
  return end === undefined || end >= current
}

function periodRange(period: RecoveryPeriod): string {
  const end = recoveryEndOf(period)
  return end === undefined
    ? `since ${formatShortDate(period.startDate)}`
    : `${formatShortDate(period.startDate)} – ${formatShortDate(end)}`
}

/** Settings → Recovery: start a period when injured or sick, and bring habits back one by one. */
export function RecoverySection() {
  const api = useApi()
  const dataVersion = useDataVersion()
  const current = today()
  const [habits, setHabits] = useState<Habit[] | null>(null)
  const [periods, setPeriods] = useState<RecoveryPeriod[]>([])
  const [error, setError] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let active = true
    Promise.all([api.habits.list(), api.recovery.list()]).then(
      ([nextHabits, nextPeriods]) => {
        if (!active) return
        setHabits(nextHabits)
        setPeriods(nextPeriods)
      },
      (e: unknown) => active && setError(errorMessage(e)),
    )
    return () => {
      active = false
    }
  }, [api, refresh, dataVersion])

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setError(null)
    try {
      await action()
      setRefresh((n) => n + 1)
      return true
    } catch (e) {
      setError(errorMessage(e))
      return false
    }
  }

  const open = periods.find((period) => isOpen(period, current))
  const past = periods.filter((period) => period !== open)

  return (
    <section className="panel" aria-label="Recovery" id="recovery">
      <h2>Recovery mode</h2>
      <p className="muted">
        For when you're injured or sick. Each habit is paused or kept at its minimum version: paused days
        don't break streaks or count as misses, and minimum habits are optional. Nothing restarts until you
        bring it back.
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {habits !== null &&
        (open ? (
          <OpenPeriod
            period={open}
            habits={habits}
            current={current}
            run={run}
            onDelete={() => run(() => api.recovery.delete(open.id))}
          />
        ) : starting ? (
          <StartForm
            habits={habits.filter((habit) => habit.archivedDate === undefined)}
            current={current}
            onCancel={() => setStarting(false)}
            onStart={async (input, minimums) => {
              const ok = await run(async () => {
                for (const [habit, minimumVersion] of minimums) {
                  await api.habits.update(habit.id, { ...toInput(habit), minimumVersion })
                }
                await api.recovery.start(input)
              })
              if (ok) setStarting(false)
            }}
          />
        ) : (
          <div className="button-row">
            <button type="button" onClick={() => setStarting(true)}>
              Start recovery…
            </button>
          </div>
        ))}
      {past.length > 0 && (
        <details className="recovery-past">
          <summary>Past recovery periods ({past.length})</summary>
          <ul className="history">
            {past.map((period) => (
              <li key={period.id}>
                <span>
                  {periodRange(period)} · {period.spans.length}{' '}
                  {period.spans.length === 1 ? 'habit' : 'habits'}
                  {period.note && <span className="muted"> · {period.note}</span>}
                </span>
                <button
                  type="button"
                  className="link danger"
                  onClick={() => {
                    if (window.confirm('Delete this recovery period? Its days will count as usual again.')) {
                      void run(() => api.recovery.delete(period.id))
                    }
                  }}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

interface Choice {
  included: boolean
  mode: RecoveryMode
  /** A minimum version written here, for a habit that has none yet. */
  minimumVersion: string
}

function StartForm({
  habits,
  current,
  onCancel,
  onStart,
}: {
  habits: Habit[]
  current: IsoDate
  onCancel(): void
  onStart(
    input: Parameters<ReturnType<typeof useApi>['recovery']['start']>[0],
    minimums: [Habit, string][],
  ): Promise<void>
}) {
  const [startDate, setStartDate] = useState<string>(current)
  const [endDate, setEndDate] = useState('')
  const [note, setNote] = useState('')
  const [choices, setChoices] = useState<Record<string, Choice>>(() =>
    Object.fromEntries(
      habits.map((habit) => [habit.id, { included: true, mode: 'PAUSED', minimumVersion: '' }]),
    ),
  )
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const choose = (id: string, change: Partial<Choice>) =>
    setChoices((all) => ({ ...all, [id]: { ...(all[id] as Choice), ...change } }))

  async function submit(event: FormEvent) {
    event.preventDefault()
    setProblem(null)
    const chosen = habits.filter((habit) => choices[habit.id]?.included)
    const missing = chosen.find(
      (habit) =>
        choices[habit.id]?.mode === 'MINIMUM' &&
        !habit.minimumVersion &&
        !choices[habit.id]?.minimumVersion.trim(),
    )
    if (missing) {
      setProblem(`Write a minimum version for ${missing.name}, or keep it paused.`)
      return
    }
    const minimums = chosen.flatMap((habit): [Habit, string][] => {
      const written = choices[habit.id]?.minimumVersion.trim() ?? ''
      return choices[habit.id]?.mode === 'MINIMUM' && !habit.minimumVersion ? [[habit, written]] : []
    })
    setBusy(true)
    await onStart(
      {
        startDate: startDate as IsoDate,
        ...(endDate && { endDate: endDate as IsoDate }),
        ...(note.trim() && { note }),
        habits: chosen.map((habit) => ({ habitId: habit.id, mode: choices[habit.id]?.mode ?? 'PAUSED' })),
      },
      minimums,
    )
    setBusy(false)
  }

  return (
    <form className="recovery-form" aria-label="Start recovery" onSubmit={(event) => void submit(event)}>
      <div className="reminder-row">
        <label className="field-inline">
          <span>From</span>
          <input
            type="date"
            value={startDate}
            max={current}
            required
            onChange={(e) => setStartDate(e.target.value)}
          />
        </label>
        <label className="field-inline">
          <span>Until (optional)</span>
          <input type="date" value={endDate} min={startDate} onChange={(e) => setEndDate(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span>Private note (optional)</span>
        <textarea
          value={note}
          rows={2}
          maxLength={MAX_RECOVERY_NOTE_LENGTH}
          placeholder="What happened, what the doctor said…"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
      <ul className="recovery-habits" aria-label="Habits in recovery">
        {habits.map((habit) => {
          const choice = choices[habit.id] as Choice
          return (
            <li key={habit.id}>
              <label className="habit-label">
                <input
                  type="checkbox"
                  checked={choice.included}
                  onChange={(e) => choose(habit.id, { included: e.target.checked })}
                />{' '}
                {habit.name}
              </label>
              <select
                aria-label={`Mode for ${habit.name}`}
                value={choice.mode}
                disabled={!choice.included}
                onChange={(e) => choose(habit.id, { mode: e.target.value as RecoveryMode })}
              >
                <option value="PAUSED">Paused</option>
                <option value="MINIMUM" disabled={!canHaveMinimum(habit)}>
                  Minimum{habit.minimumVersion ? `: ${habit.minimumVersion}` : ''}
                </option>
              </select>
              {choice.included && choice.mode === 'MINIMUM' && !habit.minimumVersion && (
                <input
                  type="text"
                  aria-label={`Minimum version for ${habit.name}`}
                  placeholder="Write a minimum version, e.g. 5 minutes"
                  maxLength={80}
                  value={choice.minimumVersion}
                  onChange={(e) => choose(habit.id, { minimumVersion: e.target.value })}
                />
              )}
            </li>
          )
        })}
      </ul>
      {problem && (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
      <div className="button-row">
        <button type="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="primary" disabled={busy}>
          Start recovery
        </button>
      </div>
    </form>
  )
}

function OpenPeriod({
  period,
  habits,
  current,
  run,
  onDelete,
}: {
  period: RecoveryPeriod
  habits: Habit[]
  current: IsoDate
  run(action: () => Promise<unknown>): Promise<boolean>
  onDelete(): Promise<boolean>
}) {
  const api = useApi()
  const [note, setNote] = useState(period.note ?? '')
  const [resumeDate, setResumeDate] = useState<string>(current)
  const [returning, setReturning] = useState<string[]>([])
  const [minimumFirstWeek, setMinimumFirstWeek] = useState(false)

  const name = (id: string) => habits.find((habit) => habit.id === id)?.name ?? 'Deleted habit'
  // Each habit's latest span in the period: still in recovery if it runs into today or later.
  const latest = new Map(period.spans.map((span) => [span.habitId, span]))
  const inRecovery = [...latest.values()].filter(
    (span) => span.endDate === undefined || span.endDate >= current,
  )
  const back = [...latest.values()].filter((span) => span.endDate !== undefined && span.endDate < current)

  async function bringBack(event: FormEvent) {
    event.preventDefault()
    const ok = await run(() =>
      api.recovery.end({
        periodId: period.id,
        resumeDate: resumeDate as IsoDate,
        habitIds: returning,
        minimumFirstWeek,
      }),
    )
    if (ok) setReturning([])
  }

  return (
    <div className="recovery-open">
      <p>
        <strong>In recovery {periodRange(period)}.</strong>
      </p>
      <label className="field">
        <span>Private note</span>
        <textarea
          value={note}
          rows={2}
          maxLength={MAX_RECOVERY_NOTE_LENGTH}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => {
            if (note !== (period.note ?? '')) void run(() => api.recovery.updateNote(period.id, note))
          }}
        />
      </label>

      <form aria-label="Bring habits back" onSubmit={(event) => void bringBack(event)}>
        <h3>Bring habits back</h3>
        <p className="muted">Choose which habits count again. The others stay in recovery.</p>
        <ul className="recovery-habits">
          {inRecovery.map((span) => {
            const habit = habits.find((h) => h.id === span.habitId)
            const mode = habit ? (recoveryModeOn(habit, current) ?? span.mode) : span.mode
            return (
              <li key={span.habitId}>
                <label className="habit-label">
                  <input
                    type="checkbox"
                    checked={returning.includes(span.habitId)}
                    onChange={(e) =>
                      setReturning((ids) =>
                        e.target.checked ? [...ids, span.habitId] : ids.filter((id) => id !== span.habitId),
                      )
                    }
                  />{' '}
                  {name(span.habitId)}
                  {span.startDate > period.startDate && span.endDate !== undefined && (
                    <span className="muted">
                      {' '}
                      · back at its minimum until {formatShortDate(span.endDate)}
                    </span>
                  )}
                </label>
                <select
                  aria-label={`Mode for ${name(span.habitId)}`}
                  value={mode}
                  onChange={(e) =>
                    void run(() =>
                      api.recovery.changeMode(
                        period.id,
                        span.habitId,
                        e.target.value as RecoveryMode,
                        current,
                      ),
                    )
                  }
                >
                  <option value="PAUSED">{MODE_LABEL.PAUSED}</option>
                  <option value="MINIMUM" disabled={!habit?.minimumVersion || !canHaveMinimum(habit)}>
                    {MODE_LABEL.MINIMUM}
                    {habit?.minimumVersion ? `: ${habit.minimumVersion}` : ' (write one in the habit first)'}
                  </option>
                </select>
              </li>
            )
          })}
        </ul>
        <div className="reminder-row">
          <label className="field-inline">
            <span>Back from</span>
            <input
              type="date"
              value={resumeDate}
              min={period.startDate}
              required
              onChange={(e) => setResumeDate(e.target.value)}
            />
          </label>
          <label className="switch">
            <input
              type="checkbox"
              checked={minimumFirstWeek}
              onChange={(e) => setMinimumFirstWeek(e.target.checked)}
            />
            <span>First week at minimum versions</span>
          </label>
        </div>
        <div className="button-row">
          <button type="submit" className="primary" disabled={returning.length === 0}>
            Bring back {returning.length > 0 ? returning.length : ''}
          </button>
          <button
            type="button"
            className="danger"
            onClick={() => {
              if (window.confirm('Delete this recovery period? Its days will count as usual again.'))
                void onDelete()
            }}
          >
            Delete period
          </button>
        </div>
      </form>
      {back.length > 0 && (
        <p className="muted">
          Back:{' '}
          {back
            .map(
              (span) =>
                `${name(span.habitId)} (from ${formatShortDate(addDays(span.endDate as IsoDate, 1))})`,
            )
            .join(', ')}
        </p>
      )}
    </div>
  )
}
