import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { parseGoalInput, type GoalInput } from '@shared/api/parse'
import {
  defaultGoalYear,
  GOAL_DIFFICULTIES,
  MAX_GOAL_TEXT_LENGTH,
  MAX_GOAL_TITLE_LENGTH,
  type GoalDifficulty,
} from '@shared/domain/goal'
import { useApi } from '../api/useApi'
import { errorMessage } from '../lib/errors'
import { DIFFICULTY_LABEL, selectedYear } from '../lib/goals'
import { today } from '../lib/today'

interface FormState {
  title: string
  difficulty: GoalDifficulty
  why: string
  feeling: string
  year: string
  funded: boolean
}

/** Create (`/goals/new?year=`) or edit (`/goals/:goalId/edit`) a goal. */
export function GoalFormPage() {
  const { goalId } = useParams()
  const isEdit = goalId !== undefined
  const [params] = useSearchParams()
  const api = useApi()
  const navigate = useNavigate()
  const [form, setForm] = useState<FormState | null>(
    isEdit
      ? null
      : {
          title: '',
          difficulty: 'HARD',
          why: '',
          feeling: '',
          year: String(selectedYear(params.get('year'), defaultGoalYear(today()))),
          funded: false,
        },
  )
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!isEdit) return
    api.goals.list().then(
      ({ goals }) => {
        const goal = goals.find((g) => g.id === goalId)
        if (goal) setForm({ ...goal, year: String(goal.year) })
        else setError('This goal does not exist.')
      },
      (e: unknown) => setError(errorMessage(e)),
    )
  }, [api, goalId, isEdit])

  if (!form) {
    return error ? (
      <p role="alert" className="error">
        {error}
      </p>
    ) : (
      <p className="muted">Loading…</p>
    )
  }

  const update = (change: Partial<FormState>) => setForm({ ...form, ...change })

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!form) return
    setError(null)
    setSaving(true)
    try {
      const input: GoalInput = parseGoalInput({ ...form, year: Number(form.year) })
      if (goalId) await api.goals.update(goalId, input)
      else await api.goals.create(input)
      navigate(`/goals?year=${input.year}`)
    } catch (e) {
      setError(errorMessage(e))
      setSaving(false)
    }
  }

  return (
    <section>
      <header className="page-header">
        <h1>{isEdit ? 'Edit goal' : 'New goal'}</h1>
      </header>
      <form className="habit-form" onSubmit={(event) => void submit(event)}>
        <label className="field">
          <span>Title</span>
          <input
            value={form.title}
            onChange={(e) => update({ title: e.target.value })}
            maxLength={MAX_GOAL_TITLE_LENGTH}
            placeholder="e.g. Reach C1 English"
            autoFocus
          />
        </label>
        <label className="field">
          <span>Difficulty</span>
          <select
            value={form.difficulty}
            onChange={(e) => update({ difficulty: e.target.value as GoalDifficulty })}
          >
            {GOAL_DIFFICULTIES.map((difficulty) => (
              <option key={difficulty} value={difficulty}>
                {DIFFICULTY_LABEL[difficulty]}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Why it matters</span>
          <textarea
            value={form.why}
            onChange={(e) => update({ why: e.target.value })}
            maxLength={MAX_GOAL_TEXT_LENGTH}
            rows={3}
          />
        </label>
        <label className="field">
          <span>How it will feel</span>
          <textarea
            value={form.feeling}
            onChange={(e) => update({ feeling: e.target.value })}
            maxLength={MAX_GOAL_TEXT_LENGTH}
            rows={2}
          />
        </label>
        <label className="field">
          <span>Year</span>
          <input
            type="number"
            min={2000}
            max={2100}
            value={form.year}
            onChange={(e) => update({ year: e.target.value })}
          />
        </label>
        <label className="switch">
          <input
            type="checkbox"
            role="switch"
            checked={form.funded}
            onChange={(e) => update({ funded: e.target.checked })}
          />
          <span>Funded (at most 5 per year)</span>
        </label>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <div className="form-actions">
          <Link className="button" to={`/goals?year=${form.year}`}>
            Cancel
          </Link>
          <button type="submit" className="primary" disabled={saving}>
            {isEdit ? 'Save changes' : 'Create goal'}
          </button>
        </div>
      </form>
    </section>
  )
}
