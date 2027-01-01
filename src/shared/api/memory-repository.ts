import type { IsoDate } from '../domain/date'
import { validateLogValue, type Habit, type HabitLog } from '../domain/habit'
import { isEmptyReview, type WeeklyReview } from '../domain/review'
import type { FocusDecision, FocusPeriod } from '../domain/focus'
import { fundingProblem, type Goal, type GoalRule } from '../domain/goal'
import type { RecoveryPeriod } from '../domain/recovery'
import { decideFocus, setFocus, toFocusState, type FocusData } from './focus-changes'
import { changeRecoveryMode, endRecovery, startRecovery } from './recovery-changes'
import type { HabitInput, HabitRepository } from './habit-repository'
import {
  InvalidInputError,
  parseDate,
  parseFocusDecisionInput,
  parseGoalInput,
  parseGoalRuleInput,
  parseHabitInput,
  parseHabitLog,
  parseId,
  parseRecoveryEnd,
  parseRecoveryMode,
  parseRecoveryNote,
  parseRecoveryStart,
  parseWeeklyReview,
} from './parse'

/**
 * In-memory `HabitRepository` with the same rules as the SQLite store.
 * Used by UI tests today; a browser build could use it as a starting point.
 */
export function createMemoryRepository(
  seed: {
    habits?: Habit[]
    logs?: HabitLog[]
    reviews?: WeeklyReview[]
    focusPeriods?: FocusPeriod[]
    focusDecisions?: FocusDecision[]
    goals?: Goal[]
    goalRules?: GoalRule[]
    recoveryPeriods?: RecoveryPeriod[]
  } = {},
): HabitRepository {
  let recoveries: RecoveryPeriod[] = structuredClone(seed.recoveryPeriods ?? [])
  let nextRecoveryId = 1
  const newRecoveryId = () => `recovery-${nextRecoveryId++}`
  let habits: Habit[] = structuredClone(seed.habits ?? [])
  let logs: HabitLog[] = structuredClone(seed.logs ?? [])
  let reviews: WeeklyReview[] = structuredClone(seed.reviews ?? [])
  let focus: FocusData = structuredClone({
    periods: seed.focusPeriods ?? [],
    decisions: seed.focusDecisions ?? [],
  })
  let nextFocusId = focus.periods.length + 1
  let nextId = habits.length + 1
  let goals: Goal[] = structuredClone(seed.goals ?? [])
  let rules: GoalRule[] = structuredClone(seed.goalRules ?? [])
  let nextGoalId = goals.length + 1
  let nextRuleId = rules.length + 1

  const copy = <T>(value: T): Promise<T> => Promise.resolve(structuredClone(value))

  function find(id: string): Habit {
    const habit = habits.find((h) => h.id === id)
    if (!habit) throw new InvalidInputError(`Habit ${id} does not exist.`)
    return habit
  }

  /** Habits as the store reads them: with the spans of their recovery periods. */
  function withRecovery(list: readonly Habit[]): Habit[] {
    return list.map((habit) => {
      const spans = recoveries
        .flatMap((period) =>
          period.spans
            .filter((span) => span.habitId === habit.id)
            .map(({ mode, startDate, endDate }) => ({
              periodId: period.id,
              mode,
              startDate,
              ...(endDate === undefined ? {} : { endDate }),
            })),
        )
        .sort((a, b) => a.startDate.localeCompare(b.startDate))
      return spans.length > 0 ? { ...habit, recovery: spans } : habit
    })
  }

  function findRecovery(id: string): RecoveryPeriod {
    const period = recoveries.find((p) => p.id === id)
    if (!period) throw new InvalidInputError(`Recovery period ${id} does not exist.`)
    return period
  }

  function saveRecovery(period: RecoveryPeriod): Promise<RecoveryPeriod> {
    recoveries = [...recoveries.filter((p) => p.id !== period.id), period]
    return copy(period)
  }

  function findGoal(id: string): Goal {
    const goal = goals.find((g) => g.id === id)
    if (!goal) throw new InvalidInputError(`Goal ${id} does not exist.`)
    return goal
  }

  function parseHabit(input: unknown): HabitInput {
    const parsed = parseHabitInput(input)
    if (parsed.goalId !== undefined) findGoal(parsed.goalId)
    return parsed
  }

  function assertFunding(goal: Goal): void {
    const problem = fundingProblem(goals, goal)
    if (problem) throw new InvalidInputError(problem)
  }

  function replace(id: string, change: (habit: Habit) => Habit): Promise<Habit> {
    const updated = change(find(id))
    habits = habits.map((h) => (h.id === id ? updated : h))
    return copy(updated)
  }

  return {
    habits: {
      list: () => copy(withRecovery(habits)),
      async create(input: HabitInput) {
        const habit: Habit = { id: `habit-${nextId++}`, ...parseHabit(input) }
        habits = [...habits, habit]
        return copy(habit)
      },
      async update(id, input) {
        const parsed = parseHabit(input)
        return replace(id, (habit) => {
          if (habit.target.type !== parsed.target.type) {
            throw new InvalidInputError("A habit's target type can't change.")
          }
          // Rebuild from the parsed input, so optional fields removed in the edit are removed here too.
          const updated: Habit = { id: habit.id, ...parsed }
          if (habit.archivedDate !== undefined) updated.archivedDate = habit.archivedDate
          return updated
        })
      },
      archive: async (id, date: IsoDate) => replace(id, (habit) => ({ ...habit, archivedDate: date })),
      unarchive: async (id) =>
        replace(id, (habit) => {
          const rest = { ...habit }
          delete rest.archivedDate
          return rest
        }),
      async reorder(ids) {
        if (ids.length !== habits.length || !habits.every((h) => ids.includes(h.id))) {
          throw new InvalidInputError('Reorder must list every habit exactly once.')
        }
        habits = ids.map((id) => find(id))
      },
    },
    logs: {
      listRange: (from, to) => copy(logs.filter((log) => log.date >= from && log.date <= to)),
      listForHabit: (habitId) =>
        copy(logs.filter((log) => log.habitId === habitId).sort((a, b) => a.date.localeCompare(b.date))),
      async set(input) {
        const log = parseHabitLog(input)
        const problems = validateLogValue(find(log.habitId).target, log.value)
        if (problems.length > 0) throw new InvalidInputError(problems.join(' '))
        logs = [...logs.filter((l) => !(l.habitId === log.habitId && l.date === log.date)), log]
      },
      async clear(habitId, date) {
        logs = logs.filter((log) => !(log.habitId === habitId && log.date === date))
      },
    },
    focus: {
      get: () => copy(toFocusState(focus)),
      async set(habitId, startDate) {
        focus = setFocus(focus, habits, parseId(habitId), parseDate(startDate), `focus-${nextFocusId++}`)
      },
      async decide(input) {
        focus = decideFocus(focus, habits, parseFocusDecisionInput(input), `focus-${nextFocusId++}`)
      },
    },
    goals: {
      list: () =>
        copy({
          goals: [...goals].sort((a, b) => b.year - a.year),
          rules,
        }),
      async create(input) {
        const goal: Goal = { id: `goal-${nextGoalId++}`, ...parseGoalInput(input) }
        assertFunding(goal)
        goals = [...goals, goal]
        return copy(goal)
      },
      async update(id, input) {
        findGoal(id)
        const goal: Goal = { id, ...parseGoalInput(input) }
        assertFunding(goal)
        goals = goals.map((g) => (g.id === id ? goal : g))
        return copy(goal)
      },
      async delete(id) {
        findGoal(id)
        goals = goals.filter((g) => g.id !== id)
        rules = rules.filter((rule) => rule.goalId !== id)
        habits = habits.map((habit) => {
          if (habit.goalId !== id) return habit
          const unlinked = { ...habit }
          delete unlinked.goalId
          return unlinked
        })
      },
      async addRule(goalId, input) {
        findGoal(goalId)
        const rule: GoalRule = { id: `rule-${nextRuleId++}`, goalId, ...parseGoalRuleInput(input) }
        rules = [...rules, rule]
        return copy(rule)
      },
      async deleteRule(ruleId) {
        if (!rules.some((rule) => rule.id === ruleId))
          throw new InvalidInputError(`Rule ${ruleId} does not exist.`)
        rules = rules.filter((rule) => rule.id !== ruleId)
      },
    },
    reviews: {
      list: () => copy([...reviews].sort((a, b) => b.weekStart.localeCompare(a.weekStart))),
      async save(input) {
        const review = parseWeeklyReview(input)
        reviews = reviews.filter((r) => r.weekStart !== review.weekStart)
        if (!isEmptyReview(review)) reviews.push(review)
      },
    },
    recovery: {
      list: () => copy([...recoveries].sort((a, b) => b.startDate.localeCompare(a.startDate))),
      start: async (input) =>
        saveRecovery(startRecovery(recoveries, habits, parseRecoveryStart(input), newRecoveryId)),
      end: async (input) => {
        const parsed = parseRecoveryEnd(input)
        return saveRecovery(endRecovery(findRecovery(parsed.periodId), habits, parsed, newRecoveryId))
      },
      changeMode: async (periodId, habitId, mode, fromDate) =>
        saveRecovery(
          changeRecoveryMode(
            findRecovery(periodId),
            find(habitId),
            parseRecoveryMode(mode),
            parseDate(fromDate),
            newRecoveryId,
          ),
        ),
      updateNote: async (periodId, note) => {
        const period = { ...findRecovery(periodId) }
        const parsed = parseRecoveryNote(note)
        if (parsed === undefined) delete period.note
        else period.note = parsed
        return saveRecovery(period)
      },
      delete: async (periodId) => {
        findRecovery(periodId)
        recoveries = recoveries.filter((p) => p.id !== periodId)
      },
    },
  }
}
