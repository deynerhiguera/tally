import { useEffect, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { GoalsState } from '@shared/api/habit-repository'
import type { IsoDate } from '@shared/domain/date'
import { indexLogs } from '@shared/domain/evaluate'
import {
  defaultGoalYear,
  fundedCount,
  MAX_FUNDED_GOALS_PER_YEAR,
  MAX_RULE_TEXT_LENGTH,
  quarterOf,
  type Goal,
  type GoalRule,
  type Quarter,
} from '@shared/domain/goal'
import type { Habit, HabitLog } from '@shared/domain/habit'
import { currentStreak, streakUnit } from '@shared/domain/stats'
import type { GoalRuleInput } from '@shared/api/parse'
import { useDataVersion } from '../api/data-version'
import { useApi } from '../api/useApi'
import { errorMessage } from '../lib/errors'
import { DIFFICULTY_LABEL, selectedYear } from '../lib/goals'
import { today } from '../lib/today'

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`

/** Yearly goal cards (`?year=YYYY`; next year in December, this year otherwise). */
export function GoalsPage() {
  const api = useApi()
  const dataVersion = useDataVersion()
  const [params, setParams] = useSearchParams()
  const current = today()
  const fallback = defaultGoalYear(current)
  const year = selectedYear(params.get('year'), fallback)
  const [state, setState] = useState<GoalsState | null>(null)
  const [habits, setHabits] = useState<Habit[]>([])
  const [logs, setLogs] = useState<HabitLog[]>([])
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    let active = true
    Promise.all([api.goals.list(), api.habits.list()])
      .then(async ([nextState, nextHabits]) => {
        // Logs of linked habits only, for their current streaks.
        const linked = nextHabits.filter((habit) => habit.goalId !== undefined)
        const first = linked.map((habit) => habit.startDate).sort()[0]
        const nextLogs = first && first <= current ? await api.logs.listRange(first, current) : []
        if (!active) return
        setState(nextState)
        setHabits(nextHabits)
        setLogs(nextLogs)
      })
      .catch((e: unknown) => active && setError(errorMessage(e)))
    return () => {
      active = false
    }
  }, [api, current, refresh, dataVersion])

  const goTo = (next: number) => setParams(next === fallback ? {} : { year: String(next) })
  /** Runs a change, then reloads; shows its error at the top. */
  async function change(work: () => Promise<unknown>) {
    setError(null)
    try {
      await work()
    } catch (e) {
      setError(errorMessage(e))
    }
    setRefresh((n) => n + 1)
  }

  const goals = (state?.goals ?? [])
    .filter((goal) => goal.year === year)
    .sort((a, b) => Number(b.funded) - Number(a.funded))
  const funded = fundedCount(state?.goals ?? [], year)

  return (
    <section>
      <header className="page-header">
        <div>
          <h1>Goals {year}</h1>
          <p className="muted subtitle" aria-label="Funded goals">
            {funded} of {MAX_FUNDED_GOALS_PER_YEAR} funded
          </p>
        </div>
        <nav className="day-nav" aria-label="Year">
          <button type="button" className="icon" aria-label="Previous year" onClick={() => goTo(year - 1)}>
            ‹
          </button>
          {year !== fallback && (
            <button type="button" onClick={() => goTo(fallback)}>
              {fallback}
            </button>
          )}
          <button type="button" className="icon" aria-label="Next year" onClick={() => goTo(year + 1)}>
            ›
          </button>
          <Link to={`/goals/new?year=${year}`} className="button primary">
            New goal
          </Link>
        </nav>
      </header>

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}

      {state === null ? (
        !error && <p className="muted">Loading…</p>
      ) : goals.length === 0 ? (
        <p className="muted empty">
          No goals for {year} yet. Add up to five funded goals, and as many ideas as you like.
        </p>
      ) : (
        <div className="goal-list">
          {goals.map((goal) => (
            <GoalCard
              key={goal.id}
              goal={goal}
              rules={state.rules.filter((rule) => rule.goalId === goal.id)}
              habits={habits.filter((habit) => habit.goalId === goal.id)}
              logs={logs}
              today={current}
              onFund={(fundedNow) =>
                change(() =>
                  api.goals.update(goal.id, {
                    title: goal.title,
                    difficulty: goal.difficulty,
                    why: goal.why,
                    feeling: goal.feeling,
                    year: goal.year,
                    funded: fundedNow,
                  }),
                )
              }
              onDelete={() => change(() => api.goals.delete(goal.id))}
              onAddRule={async (input) => {
                await api.goals.addRule(goal.id, input)
                setRefresh((n) => n + 1)
              }}
              onDeleteRule={(ruleId) => change(() => api.goals.deleteRule(ruleId))}
            />
          ))}
        </div>
      )}
    </section>
  )
}

interface GoalCardProps {
  goal: Goal
  rules: GoalRule[]
  habits: Habit[]
  logs: HabitLog[]
  today: IsoDate
  onFund(funded: boolean): Promise<void>
  onDelete(): Promise<void>
  onAddRule(input: GoalRuleInput): Promise<void>
  onDeleteRule(ruleId: string): Promise<void>
}

function GoalCard({
  goal,
  rules,
  habits,
  logs,
  today,
  onFund,
  onDelete,
  onAddRule,
  onDeleteRule,
}: GoalCardProps) {
  const [confirming, setConfirming] = useState(false)
  return (
    <article className={`panel goal-card${goal.funded ? '' : ' unfunded'}`} aria-label={goal.title}>
      <header className="goal-head">
        <h2>{goal.title}</h2>
        <span className={`badge badge-${goal.difficulty.toLowerCase()}`}>
          {DIFFICULTY_LABEL[goal.difficulty]}
        </span>
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={goal.funded}
            onChange={(e) => void onFund(e.target.checked)}
          />
          <span>Funded</span>
        </label>
      </header>

      {goal.why && (
        <p>
          <strong>Why:</strong> {goal.why}
        </p>
      )}
      {goal.feeling && (
        <p>
          <strong>How it will feel:</strong> {goal.feeling}
        </p>
      )}

      <section aria-label="Linked habits">
        <h3>Habits</h3>
        {habits.length === 0 ? (
          <p className="muted">No habits linked yet. Pick this goal in a habit&apos;s form.</p>
        ) : (
          <ul className="goal-habits">
            {habits.map((habit) => {
              const index = indexLogs(logs.filter((log) => log.habitId === habit.id))
              return (
                <li key={habit.id}>
                  <Link to={`/habits/${habit.id}`}>{habit.name}</Link>
                  <span className="muted">
                    {habit.archivedDate !== undefined
                      ? 'archived'
                      : `streak ${plural(currentStreak(habit, index, today), streakUnit(habit))}`}
                  </span>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section aria-label="If-then rules">
        <h3>If-then rules</h3>
        {rules.length > 0 && (
          <ul className="goal-rules">
            {rules.map((rule) => (
              <li key={rule.id}>
                {rule.quarter !== undefined && <span className="badge quarter">Q{rule.quarter}</span>}
                <span>
                  {rule.ifText}, {rule.thenText}
                </span>
                <button
                  type="button"
                  className="icon"
                  aria-label={`Delete rule: ${rule.ifText}`}
                  onClick={() => void onDeleteRule(rule.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <RuleForm today={today} onAdd={onAddRule} />
      </section>

      <footer className="button-row goal-actions">
        <Link to={`/goals/${goal.id}/edit`} className="button">
          Edit
        </Link>
        {confirming ? (
          <span role="group" aria-label="Confirm delete" className="button-row">
            <span>Delete this goal and its rules? Its habits are kept.</span>
            <button type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" className="danger" onClick={() => void onDelete()}>
              Delete goal
            </button>
          </span>
        ) : (
          <button type="button" onClick={() => setConfirming(true)}>
            Delete
          </button>
        )}
      </footer>
    </article>
  )
}

function RuleForm({ today, onAdd }: { today: IsoDate; onAdd(input: GoalRuleInput): Promise<void> }) {
  const [ifText, setIfText] = useState('')
  const [thenText, setThenText] = useState('')
  const [quarter, setQuarter] = useState<Quarter | ''>(quarterOf(today))
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    try {
      await onAdd({ ifText, thenText, ...(quarter !== '' && { quarter }) })
      setIfText('')
      setThenText('')
      setQuarter(quarterOf(today))
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <form className="rule-form" aria-label="New rule" onSubmit={(event) => void submit(event)}>
      <label className="field">
        <span>If…</span>
        <input
          value={ifText}
          onChange={(e) => setIfText(e.target.value)}
          maxLength={MAX_RULE_TEXT_LENGTH}
          placeholder="If I travel for work"
        />
      </label>
      <label className="field">
        <span>then I will…</span>
        <input
          value={thenText}
          onChange={(e) => setThenText(e.target.value)}
          maxLength={MAX_RULE_TEXT_LENGTH}
          placeholder="then I do 10 cards on the plane"
        />
      </label>
      <label className="field">
        <span>Quarter</span>
        <select
          value={quarter}
          onChange={(e) => setQuarter(e.target.value === '' ? '' : (Number(e.target.value) as Quarter))}
        >
          <option value="">None</option>
          {[1, 2, 3, 4].map((q) => (
            <option key={q} value={q}>
              Q{q}
            </option>
          ))}
        </select>
      </label>
      <button type="submit">Add rule</button>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </form>
  )
}
