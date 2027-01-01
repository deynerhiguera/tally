import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import { addDays, parseIsoDate, weekStartOf, type IsoDate } from '@shared/domain/date'
import type { Habit, HabitLog } from '@shared/domain/habit'
import { recoveryModeOn } from '@shared/domain/recovery'
import {
  MAX_REVIEW_ANSWER_LENGTH,
  reviewQuestions,
  summarizeWeek,
  type HabitWeek,
  type WeeklyReview,
} from '@shared/domain/review'
import { useDataVersion } from '../api/data-version'
import { useApi } from '../api/useApi'
import { errorMessage } from '../lib/errors'
import { formatShortDate } from '../lib/format'
import { today } from '../lib/today'

/** The `?week=` param as the Monday of its week; anything invalid or in the future gives this week. */
function selectedWeek(param: string | null, currentWeek: IsoDate): IsoDate {
  if (!param) return currentWeek
  try {
    parseIsoDate(param)
  } catch {
    return currentWeek
  }
  const week = weekStartOf(param as IsoDate)
  return week > currentWeek ? currentWeek : week
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`

/** "Nov 23 – 29" or "Nov 30 – Dec 6". */
function formatWeek(weekStart: IsoDate): string {
  const end = addDays(weekStart, 6)
  const endText =
    end.slice(5, 7) === weekStart.slice(5, 7) ? String(Number(end.slice(8))) : formatShortDate(end)
  return `${formatShortDate(weekStart)} – ${endText}`
}

const MISSED_TWICE_TEXT = {
  'this-week': 'Yes',
  'still-open': 'Still open from last week',
  none: 'No',
} as const

function resultText(week: HabitWeek): string {
  const target = week.habit.target
  if (target.type === 'WEEKLY_GOAL') return `${week.weekTotal ?? 0} of ${target.min} this week`
  if (target.type === 'DAILY_SCALE' && !target.rule) return 'Trend only'
  if (week.scored === 0) return 'Still open'
  return `${week.successes} of ${plural(week.scored, week.unit)}`
}

const emptyReview = (weekStart: IsoDate): WeeklyReview => ({
  weekStart,
  committed: '',
  missedTwice: '',
  needsChange: '',
})

/** Sunday review: the week's stats, three questions, and past reviews (`?week=YYYY-MM-DD`). */
export function ReviewPage() {
  const api = useApi()
  const dataVersion = useDataVersion()
  const [params, setParams] = useSearchParams()
  const current = today()
  const currentWeek = weekStartOf(current)
  const weekStart = selectedWeek(params.get('week'), currentWeek)
  const [habits, setHabits] = useState<Habit[] | null>(null)
  const [logs, setLogs] = useState<HabitLog[]>([])
  const [reviews, setReviews] = useState<WeeklyReview[]>([])
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let active = true
    Promise.all([api.habits.list(), api.reviews.list()])
      .then(async ([nextHabits, nextReviews]) => {
        // Whole history up to today: comebacks and runs of misses look back before the week.
        const first = nextHabits.map((habit) => habit.startDate).sort()[0] ?? current
        const nextLogs = await api.logs.listRange(first, current)
        if (!active) return
        setHabits(nextHabits)
        setReviews(nextReviews)
        setLogs(nextLogs)
      })
      .catch((e: unknown) => active && setError(errorMessage(e)))
    return () => {
      active = false
    }
  }, [api, current, refresh, dataVersion])

  const goTo = (week: IsoDate) => setParams(week === currentWeek ? {} : { week })
  const saved = reviews.find((review) => review.weekStart === weekStart)
  const weeks = habits ? summarizeWeek(habits, logs, weekStart, current) : []
  const namesWhere = (state: HabitWeek['missedTwice']) =>
    weeks.filter((week) => week.missedTwice === state).map((week) => week.habit.name)
  const missedTwice = { thisWeek: namesWhere('this-week'), stillOpen: namesWhere('still-open') }
  // A week with recovery days gets the recovery questions (a saved review keeps the ones it was written with).
  const recoveryWeek = (habits ?? []).some((habit) =>
    [0, 1, 2, 3, 4, 5, 6].some((i) => recoveryModeOn(habit, addDays(weekStart, i)) !== null),
  )
  const initial: WeeklyReview = saved ?? {
    ...emptyReview(weekStart),
    ...(recoveryWeek && { mode: 'RECOVERY' as const }),
  }
  const recovery = initial.mode === 'RECOVERY'

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>Weekly review</h1>
          <p className="muted subtitle">Week of {formatWeek(weekStart)}</p>
        </div>
        <nav className="day-nav" aria-label="Week">
          <button
            type="button"
            className="icon"
            aria-label="Previous week"
            onClick={() => goTo(addDays(weekStart, -7))}
          >
            ‹
          </button>
          {weekStart !== currentWeek && (
            <button type="button" onClick={() => goTo(currentWeek)}>
              This week
            </button>
          )}
          <button
            type="button"
            className="icon"
            aria-label="Next week"
            disabled={weekStart >= currentWeek}
            onClick={() => goTo(addDays(weekStart, 7))}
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
        !error && <p className="muted">Loading…</p>
      ) : (
        <>
          <WeekStats weeks={weeks} recovery={recovery} />
          <ReviewForm
            key={`${weekStart}-${initial.mode ?? 'standard'}`}
            initial={initial}
            missedTwice={missedTwice}
            onSave={async (review) => {
              await api.reviews.save(review)
              setRefresh((n) => n + 1)
            }}
          />
          <ReviewHistory reviews={reviews} selected={weekStart} />
        </>
      )}
    </section>
  )
}

function WeekStats({ weeks, recovery }: { weeks: HabitWeek[]; recovery: boolean }) {
  return (
    <section className="panel" aria-label="Week stats">
      <h2>How the week went</h2>
      {recovery && <p className="muted">A recovery week: resting days don't count against you.</p>}
      {weeks.length === 0 ? (
        <p className="muted">No habits were active this week.</p>
      ) : (
        <div className="grid-scroll">
          <table className="review-table">
            <thead>
              <tr>
                <th scope="col">Habit</th>
                <th scope="col">Result</th>
                <th scope="col">Full / minimum</th>
                {!recovery && <th scope="col">Missed twice</th>}
                <th scope="col">Comebacks</th>
              </tr>
            </thead>
            <tbody>
              {weeks.map((week) => (
                <tr key={week.habit.id} className={!recovery && week.missedTwice ? 'missed-twice' : ''}>
                  <th scope="row">
                    <Link to={`/habits/${week.habit.id}`} className="habit-name">
                      {week.habit.name}
                    </Link>
                  </th>
                  <td>{resultText(week)}</td>
                  <td>{week.efforts ? `${week.efforts.full} / ${week.efforts.minimum}` : '–'}</td>
                  {!recovery && <td>{MISSED_TWICE_TEXT[week.missedTwice ?? 'none']}</td>}
                  <td>{week.comebacks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

interface ReviewFormProps {
  initial: WeeklyReview
  /** Habits missed twice this week, or still in a run of misses from last week: a hint for the second question. */
  missedTwice: { thisWeek: string[]; stillOpen: string[] }
  onSave(review: WeeklyReview): Promise<void>
}

function ReviewForm({ initial, missedTwice, onSave }: ReviewFormProps) {
  const [draft, setDraft] = useState(initial)
  const [status, setStatus] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setSaving(true)
    setError(null)
    setStatus(null)
    try {
      await onSave(draft)
      setStatus('Review saved.')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const parts = [
    missedTwice.thisWeek.length > 0 && `Missed twice this week: ${missedTwice.thisWeek.join(', ')}.`,
    missedTwice.stillOpen.length > 0 && `Still open from last week: ${missedTwice.stillOpen.join(', ')}.`,
  ].filter((part) => part !== false)
  const hint = parts.length > 0 ? parts.join(' ') : 'Nothing was missed twice this week.'
  const recovery = initial.mode === 'RECOVERY'

  return (
    <form className="panel review-form" aria-label="Review" onSubmit={(event) => void submit(event)}>
      {recovery && <h2>Recovery review</h2>}
      {reviewQuestions(initial).map(({ field, label }) => (
        <label key={field} className="field">
          <span>{label}</span>
          <textarea
            value={draft[field]}
            onChange={(e) => {
              setStatus(null)
              setDraft({ ...draft, [field]: e.target.value })
            }}
            maxLength={MAX_REVIEW_ANSWER_LENGTH}
            rows={3}
            placeholder={field === 'missedTwice' && !recovery ? hint : undefined}
          />
        </label>
      ))}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="form-actions">
        {status && (
          <span role="status" className="muted">
            {status}
          </span>
        )}
        <button type="submit" className="primary" disabled={saving}>
          Save review
        </button>
      </div>
    </form>
  )
}

function ReviewHistory({ reviews, selected }: { reviews: WeeklyReview[]; selected: IsoDate }) {
  return (
    <section className="panel" aria-label="Past reviews">
      <h2>Past reviews</h2>
      {reviews.length === 0 ? (
        <p className="muted">No reviews saved yet. Your first one will show up here.</p>
      ) : (
        <ul className="history review-history">
          {reviews.map((review) => (
            <li key={review.weekStart} aria-current={review.weekStart === selected ? 'true' : undefined}>
              <Link to={`/review?week=${review.weekStart}`}>Week of {formatWeek(review.weekStart)}</Link>
              <span className="muted review-excerpt">
                {review.committed || review.needsChange || review.missedTwice}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
