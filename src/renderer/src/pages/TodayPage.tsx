import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { addDays, parseIsoDate, type IsoDate } from '@shared/domain/date'
import {
  evaluateDay,
  indexLogs,
  isActiveOn,
  monthCountThrough,
  weekCountThrough,
  type DayStatus,
} from '@shared/domain/evaluate'
import { supportsMinimum, type Habit, type HabitLog, type LogValue } from '@shared/domain/habit'
import { MISS_LOOKBACK_DAYS, missState, type MissState } from '@shared/domain/miss-twice'
import type { FocusState } from '@shared/api/habit-repository'
import { pendingFocusDecision } from '@shared/domain/focus'
import { recoveryModeOn } from '@shared/domain/recovery'
import { useDataVersion } from '../api/data-version'
import { useApi } from '../api/useApi'
import { FocusCard } from '../components/FocusCard'
import { StatusPill } from '../components/StatusPill'
import { CheckControl } from '../components/log-controls/CheckControl'
import { EffortToggle } from '../components/log-controls/EffortToggle'
import { NoteField } from '../components/log-controls/NoteField'
import { CounterControl } from '../components/log-controls/CounterControl'
import { ScaleControl } from '../components/log-controls/ScaleControl'
import { TimeControl } from '../components/log-controls/TimeControl'
import type { LogControlProps } from '../components/log-controls/types'
import { withAreaHeadings } from '../lib/areas'
import { errorMessage } from '../lib/errors'
import { describeTarget, formatDayTitle } from '../lib/format'
import { today } from '../lib/today'

/** The `?date=` search param, if it is a valid date that is not in the future. */
function selectedDate(param: string | null, current: IsoDate): IsoDate {
  if (!param) return current
  try {
    parseIsoDate(param)
  } catch {
    return current
  }
  return param > current ? current : (param as IsoDate)
}

function LogControl({
  weekCount,
  monthCount,
  ...props
}: LogControlProps & { weekCount: number; monthCount: number }) {
  switch (props.habit.target.type) {
    case 'DAILY_CHECK':
      return <CheckControl {...props} />
    case 'DAILY_LIMIT':
      return <CounterControl {...props} />
    case 'WEEKLY_LIMIT':
    case 'WEEKLY_GOAL':
      return <CounterControl {...props} weekCount={weekCount} />
    case 'MONTHLY_GOAL':
      return <CounterControl {...props} monthCount={monthCount} />
    case 'TARGET_TIME':
      return <TimeControl {...props} />
    case 'DAILY_SCALE':
      return <ScaleControl {...props} />
  }
}

/** Habits that show the Full / Minimum switch. */
const hasMinimum = (habit: Habit) => habit.minimumVersion !== undefined && supportsMinimum(habit.target.type)

interface Row {
  habit: Habit
  value: LogValue | undefined
  status: DayStatus
  weekCount: number
  monthCount: number
  miss: MissState
}

const MISS_BADGE: Record<Exclude<MissState, 'ok'>, { text: string; title: string }> = {
  'missed-once': {
    text: "Don't miss twice",
    title: 'Missed last time. Doing it today keeps it to a single miss.',
  },
  'missed-twice': { text: 'Missed twice', title: 'Missed two times in a row. Get back on track today.' },
  behind: {
    text: 'Behind this week',
    title: 'Below pace for this week, or the goal can no longer be reached.',
  },
}

/** Log every habit for one day (today by default; `?date=YYYY-MM-DD` for past days). */
export function TodayPage() {
  const api = useApi()
  const dataVersion = useDataVersion()
  const [params, setParams] = useSearchParams()
  const current = today()
  const date = selectedDate(params.get('date'), current)
  // Enough history for the week's totals and for "never miss twice".
  const from = addDays(date, -MISS_LOOKBACK_DAYS)
  const [habits, setHabits] = useState<Habit[] | null>(null)
  const [logs, setLogs] = useState<HabitLog[]>([])
  const [error, setError] = useState<string | null>(null)
  const [focus, setFocus] = useState<{ state: FocusState; logs: HabitLog[] } | null>(null)

  const [refresh, setRefresh] = useState(0)

  // The focus habit: its whole history since the focus started, for the 30-day bar and 66-day goal.
  useEffect(() => {
    let active = true
    api.focus
      .get()
      .then(async (state) => {
        const focusLogs = state.current ? await api.logs.listForHabit(state.current.habitId) : []
        if (active) setFocus({ state, logs: focusLogs })
      })
      .catch((e: unknown) => active && setError(errorMessage(e)))
    return () => {
      active = false
    }
  }, [api, refresh, dataVersion])

  useEffect(() => {
    let active = true
    Promise.all([api.habits.list(), api.logs.listRange(from, date)]).then(
      ([nextHabits, nextLogs]) => {
        if (!active) return
        setHabits(nextHabits)
        setLogs(nextLogs)
      },
      (e: unknown) => active && setError(errorMessage(e)),
    )
    return () => {
      active = false
    }
  }, [api, from, date, refresh, dataVersion])

  async function write(action: () => Promise<void>) {
    setError(null)
    try {
      await action()
    } catch (e) {
      setError(errorMessage(e))
    }
    setRefresh((n) => n + 1)
  }

  const goTo = (next: IsoDate) => setParams(next === current ? {} : { date: next })

  const active = (habits ?? []).filter((habit) => isActiveOn(habit, date))
  // Recovery: paused habits leave the list; habits at their minimum stay, gently.
  const paused = active.filter((habit) => recoveryModeOn(habit, date) === 'PAUSED')
  const atMinimum = active.filter((habit) => recoveryModeOn(habit, date) === 'MINIMUM')
  const rows: Row[] = active
    .filter((habit) => recoveryModeOn(habit, date) !== 'PAUSED')
    .map((habit) => {
      const index = indexLogs(logs.filter((log) => log.habitId === habit.id))
      return {
        habit,
        value: index.get(date),
        status: evaluateDay(habit, index, date, current),
        weekCount: weekCountThrough(index, date),
        monthCount: monthCountThrough(index, date),
        // Only today: on a past day, "yesterday" means something else.
        miss: date === current ? missState(habit, index, current) : 'ok',
      }
    })
  const count = (status: DayStatus) => rows.filter((row) => row.status === status).length

  function renderRecovery() {
    if (paused.length === 0 && atMinimum.length === 0) return null
    return (
      <section className="recovery-banner" aria-label="Recovery mode">
        <p>
          <strong>Recovery mode.</strong> Take care of yourself first.{' '}
          {atMinimum.length > 0
            ? 'Only these minimum versions are on today, and skipping them is fine:'
            : 'Every habit is resting today.'}
        </p>
        {atMinimum.length > 0 && (
          <ul>
            {atMinimum.map((habit) => (
              <li key={habit.id}>
                <strong>{habit.name}</strong>
                <span className="muted"> · {habit.minimumVersion}</span>
              </li>
            ))}
          </ul>
        )}
        {paused.length > 0 && (
          <p className="muted">
            {paused.length} {paused.length === 1 ? 'habit is' : 'habits are'} paused.{' '}
            <Link to="/settings#recovery">Manage recovery</Link>
          </p>
        )}
      </section>
    )
  }

  function renderFocus() {
    const currentFocus = focus?.state.current
    const focusHabit = currentFocus && habits?.find((habit) => habit.id === currentFocus.habitId)
    if (!focus || !currentFocus || !focusHabit) return null
    return (
      <FocusCard
        habit={focusHabit}
        focus={currentFocus}
        logs={focus.logs}
        today={current}
        pendingMonth={pendingFocusDecision(currentFocus, focus.state.decisions, current)}
        candidates={(habits ?? []).filter(
          (habit) => habit.id !== focusHabit.id && isActiveOn(habit, current),
        )}
        onDecide={async (input) => {
          await api.focus.decide(input)
          setRefresh((n) => n + 1)
        }}
      />
    )
  }

  const renderRow = ({ habit, value, status, weekCount, monthCount, miss }: Row) => (
    <li key={habit.id} className={`today-row row-${status} ${miss === 'ok' ? '' : `row-${miss}`}`}>
      <div className="today-habit">
        <span className="habit-title">
          <Link to={`/habits/${habit.id}`} className="habit-name">
            {habit.name}
          </Link>
          {miss !== 'ok' && (
            <span className={`miss-badge miss-${miss}`} title={MISS_BADGE[miss].title}>
              {MISS_BADGE[miss].text}
            </span>
          )}
        </span>
        <span className="muted">{describeTarget(habit.target)}</span>
        {hasMinimum(habit) && <span className="muted minimum-version">Minimum: {habit.minimumVersion}</span>}
        {value?.note && habit.target.type !== 'DAILY_SCALE' && (
          <span className="row-note">“{value.note}”</span>
        )}
      </div>
      <div className="control-with-note">
        {hasMinimum(habit) && (
          <EffortToggle
            habit={habit}
            value={value}
            onSet={(next) => void write(() => api.logs.set({ habitId: habit.id, date, value: next }))}
          />
        )}
        <LogControl
          habit={habit}
          date={date}
          value={value}
          weekCount={weekCount}
          monthCount={monthCount}
          onSet={(next) => void write(() => api.logs.set({ habitId: habit.id, date, value: next }))}
          onClear={() => void write(() => api.logs.clear(habit.id, date))}
        />
        {habit.target.type !== 'DAILY_SCALE' && (
          <NoteField
            habitName={habit.name}
            value={value}
            onSet={(next) => void write(() => api.logs.set({ habitId: habit.id, date, value: next }))}
          />
        )}
      </div>
      <StatusPill target={habit.target} status={status} />
    </li>
  )

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>{date === current ? 'Today' : formatDayTitle(date)}</h1>
          <p className="muted subtitle">{date === current ? formatDayTitle(date) : 'Editing a past day'}</p>
        </div>
        <nav className="day-nav" aria-label="Day">
          <button
            type="button"
            className="icon"
            aria-label="Previous day"
            onClick={() => goTo(addDays(date, -1))}
          >
            ‹
          </button>
          {date !== current && (
            <button type="button" onClick={() => goTo(current)}>
              Back to today
            </button>
          )}
          <button
            type="button"
            className="icon"
            aria-label="Next day"
            disabled={date >= current}
            onClick={() => goTo(addDays(date, 1))}
          >
            ›
          </button>
        </nav>
      </header>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {habits === null ? (
        <p className="muted">Loading…</p>
      ) : rows.length === 0 && paused.length === 0 ? (
        <div className="empty">
          <p>No habits to log on this day.</p>
          <Link to="/habits/new">Create a habit</Link>
        </div>
      ) : (
        <>
          {renderRecovery()}
          {date === current && renderFocus()}
          <p className="summary" aria-label="Summary">
            <strong>{count('success')}</strong> done · <strong>{count('pending')}</strong> to do ·{' '}
            <strong>{count('fail')}</strong> missed
            {count('rest') > 0 && (
              <>
                {' '}
                · <strong>{count('rest')}</strong> optional
              </>
            )}
          </p>
          <ul className="today-list" aria-label="Habits for the day">
            {withAreaHeadings(rows, (row) => row.habit.area).map((entry) =>
              'heading' in entry ? (
                <li key={`area-${entry.heading}`} className="area-row" role="presentation">
                  <h2>{entry.heading}</h2>
                </li>
              ) : (
                renderRow(entry.item)
              ),
            )}
          </ul>
        </>
      )}
    </section>
  )
}
