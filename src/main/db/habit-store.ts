import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { HabitInput } from '@shared/api/habit-repository'
import type { BackupExtras } from '@shared/api/backup'
import { decideFocus, setFocus, toFocusState, type FocusData } from '@shared/api/focus-changes'
import { InvalidInputError, type FocusDecisionInput } from '@shared/api/parse'
import type { FocusState, GoalsState } from '@shared/api/habit-repository'
import type { GoalInput, GoalRuleInput } from '@shared/api/parse'
import { fundingProblem, type Goal, type GoalRule, type Quarter } from '@shared/domain/goal'
import type { FocusDecision, FocusPeriod } from '@shared/domain/focus'
import type { IsoDate, Weekday } from '@shared/domain/date'
import { validateLogValue, type Area, type Habit, type HabitLog, type LogValue } from '@shared/domain/habit'
import { isEmptyReview, type WeeklyReview } from '@shared/domain/review'

interface HabitRow {
  id: string
  name: string
  kind: Habit['kind']
  target: string
  start_date: IsoDate
  archived_date: IsoDate | null
  active_days: string | null
  description: string | null
  area: Area | null
  minimum_version: string | null
  reward: string | null
  goal_id: string | null
}

interface LogRow {
  habit_id: string
  date: IsoDate
  value: string
}

function toHabit(row: HabitRow): Habit {
  const habit: Habit = {
    id: row.id,
    name: row.name,
    kind: row.kind,
    target: JSON.parse(row.target) as Habit['target'],
    startDate: row.start_date,
  }
  if (row.archived_date !== null) habit.archivedDate = row.archived_date
  if (row.active_days !== null) habit.activeDays = JSON.parse(row.active_days) as Weekday[]
  if (row.description !== null) habit.description = row.description
  if (row.area !== null) habit.area = row.area
  if (row.minimum_version !== null) habit.minimumVersion = row.minimum_version
  if (row.reward !== null) habit.reward = row.reward
  if (row.goal_id !== null) habit.goalId = row.goal_id
  return habit
}

interface ReviewRow {
  week_start: IsoDate
  committed: string
  missed_twice: string
  needs_change: string
}

function toReview(row: ReviewRow): WeeklyReview {
  return {
    weekStart: row.week_start,
    committed: row.committed,
    missedTwice: row.missed_twice,
    needsChange: row.needs_change,
  }
}

function toLog(row: LogRow): HabitLog {
  return { habitId: row.habit_id, date: row.date, value: JSON.parse(row.value) as LogValue }
}

const HABIT_COLUMNS =
  'id, name, kind, target, start_date, archived_date, active_days, description, area, minimum_version, reward, goal_id'

const daysColumn = (days: Weekday[] | undefined) => (days ? JSON.stringify(days) : null)

/**
 * Synchronous SQLite storage for habits and logs. Runs in the main process only.
 * Inputs are expected to be parsed already (see `@shared/api/parse`); this class enforces
 * the rules that need the database, such as "a log must match its habit's target".
 */
export class HabitStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => Date = () => new Date(),
  ) {}

  listHabits(): Habit[] {
    const rows = this.db.prepare(`SELECT ${HABIT_COLUMNS} FROM habits ORDER BY position, created_at`).all()
    return (rows as unknown as HabitRow[]).map(toHabit)
  }

  getHabit(id: string): Habit {
    const row = this.db.prepare(`SELECT ${HABIT_COLUMNS} FROM habits WHERE id = ?`).get(id)
    if (!row) throw new InvalidInputError(`Habit ${id} does not exist.`)
    return toHabit(row as unknown as HabitRow)
  }

  createHabit(input: HabitInput): Habit {
    this.assertGoal(input.goalId)
    const id = randomUUID()
    const timestamp = this.now().toISOString()
    const { next } = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM habits').get() as {
      next: number
    }
    this.db
      .prepare(
        `INSERT INTO habits
           (id, name, kind, target, start_date, active_days, description, area, minimum_version, reward,
            goal_id, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.name,
        input.kind,
        JSON.stringify(input.target),
        input.startDate,
        daysColumn(input.activeDays),
        input.description ?? null,
        input.area ?? null,
        input.minimumVersion ?? null,
        input.reward ?? null,
        input.goalId ?? null,
        next,
        timestamp,
        timestamp,
      )
    return this.getHabit(id)
  }

  updateHabit(id: string, input: HabitInput): Habit {
    const existing = this.getHabit(id)
    this.assertGoal(input.goalId)
    if (existing.target.type !== input.target.type) {
      throw new InvalidInputError(
        "A habit's target type can't change. Archive it and create a new habit instead.",
      )
    }
    this.db
      .prepare(
        `UPDATE habits SET name = ?, kind = ?, target = ?, start_date = ?, active_days = ?, description = ?,
           area = ?, minimum_version = ?, reward = ?, goal_id = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.name,
        input.kind,
        JSON.stringify(input.target),
        input.startDate,
        daysColumn(input.activeDays),
        input.description ?? null,
        input.area ?? null,
        input.minimumVersion ?? null,
        input.reward ?? null,
        input.goalId ?? null,
        this.now().toISOString(),
        id,
      )
    return this.getHabit(id)
  }

  archiveHabit(id: string, date: IsoDate): Habit {
    this.getHabit(id)
    this.db
      .prepare('UPDATE habits SET archived_date = ?, updated_at = ? WHERE id = ?')
      .run(date, this.now().toISOString(), id)
    return this.getHabit(id)
  }

  unarchiveHabit(id: string): Habit {
    this.getHabit(id)
    this.db
      .prepare('UPDATE habits SET archived_date = NULL, updated_at = ? WHERE id = ?')
      .run(this.now().toISOString(), id)
    return this.getHabit(id)
  }

  reorderHabits(ids: string[]): void {
    const existing = this.listHabits().map((habit) => habit.id)
    const sameSet = ids.length === existing.length && existing.every((id) => ids.includes(id))
    if (!sameSet) throw new InvalidInputError('Reorder must list every habit exactly once.')
    this.transaction(() => {
      const update = this.db.prepare('UPDATE habits SET position = ? WHERE id = ?')
      ids.forEach((id, position) => update.run(position, id))
    })
  }

  listLogsInRange(from: IsoDate, to: IsoDate): HabitLog[] {
    const rows = this.db
      .prepare('SELECT habit_id, date, value FROM logs WHERE date BETWEEN ? AND ? ORDER BY date, habit_id')
      .all(from, to)
    return (rows as unknown as LogRow[]).map(toLog)
  }

  listLogsForHabit(habitId: string): HabitLog[] {
    const rows = this.db
      .prepare('SELECT habit_id, date, value FROM logs WHERE habit_id = ? ORDER BY date')
      .all(habitId)
    return (rows as unknown as LogRow[]).map(toLog)
  }

  setLog(log: HabitLog): void {
    const habit = this.getHabit(log.habitId)
    const problems = validateLogValue(habit.target, log.value)
    if (problems.length > 0) throw new InvalidInputError(problems.join(' '))
    this.db
      .prepare(
        `INSERT INTO logs (habit_id, date, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (habit_id, date) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(log.habitId, log.date, JSON.stringify(log.value), this.now().toISOString())
  }

  clearLog(habitId: string, date: IsoDate): void {
    this.db.prepare('DELETE FROM logs WHERE habit_id = ? AND date = ?').run(habitId, date)
  }

  /** Every weekly review, newest week first. */
  listReviews(): WeeklyReview[] {
    const rows = this.db
      .prepare(
        'SELECT week_start, committed, missed_twice, needs_change FROM weekly_reviews ORDER BY week_start DESC',
      )
      .all()
    return (rows as unknown as ReviewRow[]).map(toReview)
  }

  /** Creates or replaces the review of a week; a review with no answers is removed instead. */
  saveReview(review: WeeklyReview): void {
    if (isEmptyReview(review)) {
      this.db.prepare('DELETE FROM weekly_reviews WHERE week_start = ?').run(review.weekStart)
      return
    }
    const timestamp = this.now().toISOString()
    this.db
      .prepare(
        `INSERT INTO weekly_reviews (week_start, committed, missed_twice, needs_change, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (week_start) DO UPDATE SET committed = excluded.committed,
           missed_twice = excluded.missed_twice, needs_change = excluded.needs_change,
           updated_at = excluded.updated_at`,
      )
      .run(review.weekStart, review.committed, review.missedTwice, review.needsChange, timestamp, timestamp)
  }

  /** Every goal (newest year first, then creation order) and every if-then rule. */
  listGoals(): GoalsState {
    const goals = (
      this.db
        .prepare(
          'SELECT id, title, difficulty, why, feeling, year, funded FROM goals ORDER BY year DESC, position',
        )
        .all() as unknown as (Omit<Goal, 'funded'> & { funded: number })[]
    ).map((row): Goal => ({ ...row, funded: row.funded === 1 }))
    const rules = (
      this.db
        .prepare('SELECT id, goal_id, if_text, then_text, quarter FROM goal_rules ORDER BY position')
        .all() as unknown as {
        id: string
        goal_id: string
        if_text: string
        then_text: string
        quarter: Quarter | null
      }[]
    ).map((row): GoalRule => {
      const rule: GoalRule = { id: row.id, goalId: row.goal_id, ifText: row.if_text, thenText: row.then_text }
      if (row.quarter !== null) rule.quarter = row.quarter
      return rule
    })
    return { goals, rules }
  }

  private getGoal(id: string): Goal {
    const goal = this.listGoals().goals.find((g) => g.id === id)
    if (!goal) throw new InvalidInputError(`Goal ${id} does not exist.`)
    return goal
  }

  private assertGoal(goalId: string | undefined): void {
    if (goalId !== undefined) this.getGoal(goalId)
  }

  private assertFunding(goal: Pick<Goal, 'id' | 'year' | 'funded'>): void {
    const problem = fundingProblem(this.listGoals().goals, goal)
    if (problem) throw new InvalidInputError(problem)
  }

  /** Creates a goal; a 6th funded goal in the same year is refused. */
  createGoal(input: GoalInput): Goal {
    const id = randomUUID()
    this.assertFunding({ id, year: input.year, funded: input.funded })
    this.insertGoal({ id, ...input })
    return this.getGoal(id)
  }

  updateGoal(id: string, input: GoalInput): Goal {
    this.getGoal(id)
    this.assertFunding({ id, year: input.year, funded: input.funded })
    this.db
      .prepare(
        `UPDATE goals SET title = ?, difficulty = ?, why = ?, feeling = ?, year = ?, funded = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.title,
        input.difficulty,
        input.why,
        input.feeling,
        input.year,
        input.funded ? 1 : 0,
        this.now().toISOString(),
        id,
      )
    return this.getGoal(id)
  }

  /** Deletes a goal and its rules. Its habits are kept and unlinked. */
  deleteGoal(id: string): void {
    this.getGoal(id)
    this.db.prepare('DELETE FROM goals WHERE id = ?').run(id)
  }

  addGoalRule(goalId: string, input: GoalRuleInput): GoalRule {
    this.getGoal(goalId)
    const rule: GoalRule = { id: randomUUID(), goalId, ...input }
    this.insertRule(rule)
    return rule
  }

  deleteGoalRule(ruleId: string): void {
    const { changes } = this.db.prepare('DELETE FROM goal_rules WHERE id = ?').run(ruleId)
    if (changes === 0) throw new InvalidInputError(`Rule ${ruleId} does not exist.`)
  }

  private insertGoal(goal: Goal): void {
    const timestamp = this.now().toISOString()
    const { next } = this.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM goals').get() as {
      next: number
    }
    this.db
      .prepare(
        `INSERT INTO goals (id, title, difficulty, why, feeling, year, funded, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        goal.id,
        goal.title,
        goal.difficulty,
        goal.why,
        goal.feeling,
        goal.year,
        goal.funded ? 1 : 0,
        next,
        timestamp,
        timestamp,
      )
  }

  private insertRule(rule: GoalRule): void {
    const { next } = this.db
      .prepare('SELECT COALESCE(MAX(position), -1) + 1 AS next FROM goal_rules')
      .get() as {
      next: number
    }
    this.db
      .prepare(
        `INSERT INTO goal_rules (id, goal_id, if_text, then_text, quarter, position, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rule.id,
        rule.goalId,
        rule.ifText,
        rule.thenText,
        rule.quarter ?? null,
        next,
        this.now().toISOString(),
      )
  }

  /** The current focus, every focus period and every decision, newest first. */
  getFocus(): FocusState {
    return toFocusState(this.focusData())
  }

  setFocus(habitId: string, startDate: IsoDate): void {
    this.transaction(() =>
      this.writeFocus(setFocus(this.focusData(), this.listHabits(), habitId, startDate, randomUUID())),
    )
  }

  decideFocus(input: FocusDecisionInput): void {
    this.transaction(() =>
      this.writeFocus(decideFocus(this.focusData(), this.listHabits(), input, randomUUID())),
    )
  }

  private focusData(): FocusData {
    const periods = (
      this.db.prepare('SELECT id, habit_id, start_date, end_date FROM focus_periods').all() as unknown as {
        id: string
        habit_id: string
        start_date: IsoDate
        end_date: IsoDate | null
      }[]
    ).map((row): FocusPeriod => {
      const period: FocusPeriod = { id: row.id, habitId: row.habit_id, startDate: row.start_date }
      if (row.end_date !== null) period.endDate = row.end_date
      return period
    })
    const decisions = (
      this.db
        .prepare('SELECT focus_id, month, decision, note, decided_on FROM focus_decisions')
        .all() as unknown as {
        focus_id: string
        month: FocusDecision['month']
        decision: FocusDecision['decision']
        note: string | null
        decided_on: IsoDate
      }[]
    ).map((row): FocusDecision => {
      const decision: FocusDecision = {
        focusId: row.focus_id,
        month: row.month,
        decision: row.decision,
        decidedOn: row.decided_on,
      }
      if (row.note !== null) decision.note = row.note
      return decision
    })
    return { periods, decisions }
  }

  /** Replaces every focus period and decision (they're small); call inside a transaction. */
  private writeFocus({ periods, decisions }: FocusData): void {
    this.db.exec('DELETE FROM focus_decisions; DELETE FROM focus_periods;')
    const insertPeriod = this.db.prepare(
      'INSERT INTO focus_periods (id, habit_id, start_date, end_date) VALUES (?, ?, ?, ?)',
    )
    // Ended periods first, so the "one open focus" index never sees two open ones mid-way.
    for (const period of [...periods].sort(
      (a, b) => Number(a.endDate === undefined) - Number(b.endDate === undefined),
    )) {
      insertPeriod.run(period.id, period.habitId, period.startDate, period.endDate ?? null)
    }
    const insertDecision = this.db.prepare(
      'INSERT INTO focus_decisions (focus_id, month, decision, note, decided_on) VALUES (?, ?, ?, ?, ?)',
    )
    for (const d of decisions) insertDecision.run(d.focusId, d.month, d.decision, d.note ?? null, d.decidedOn)
  }

  /** Every habit (display order), every log, weekly review and focus period, for backups. */
  exportAll(): { habits: Habit[]; logs: HabitLog[] } & Required<BackupExtras> {
    const rows = this.db.prepare('SELECT habit_id, date, value FROM logs ORDER BY date, habit_id').all()
    const focus = this.getFocus()
    const goals = this.listGoals()
    return {
      habits: this.listHabits(),
      logs: (rows as unknown as LogRow[]).map(toLog),
      reviews: this.listReviews(),
      focusPeriods: focus.periods,
      focusDecisions: focus.decisions,
      goals: goals.goals,
      goalRules: goals.rules,
    }
  }

  /**
   * Replaces all data with a validated backup, in one transaction: if anything fails,
   * the previous data stays untouched. Habit ids and display order are kept.
   * A list left out of `extras` (a backup from before it existed) keeps what is saved: reviews
   * as they are, focus periods whose habit is still there, goals with their rules and the
   * goal links of habits that are still there.
   */
  replaceAll(habits: Habit[], logs: HabitLog[], extras: BackupExtras = {}): void {
    const timestamp = this.now().toISOString()
    const { reviews } = extras
    this.transaction(() => {
      const savedFocus = this.focusData()
      const savedGoalLinks = new Map(
        (
          this.db.prepare('SELECT id, goal_id FROM habits WHERE goal_id IS NOT NULL').all() as {
            id: string
            goal_id: string
          }[]
        ).map((row) => [row.id, row.goal_id]),
      )
      // Goals first: habits point at them. Left out of an older backup, the saved goals stay.
      if (extras.goals) {
        this.db.exec('DELETE FROM goal_rules; DELETE FROM goals;')
        for (const goal of extras.goals) this.insertGoal(goal)
        for (const rule of extras.goalRules ?? []) this.insertRule(rule)
      }
      this.db.exec('DELETE FROM logs; DELETE FROM habits;')
      const insertHabit = this.db.prepare(
        `INSERT INTO habits
           (id, name, kind, target, start_date, archived_date, active_days, description, area,
            minimum_version, reward, goal_id, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      habits.forEach((habit, position) =>
        insertHabit.run(
          habit.id,
          habit.name,
          habit.kind,
          JSON.stringify(habit.target),
          habit.startDate,
          habit.archivedDate ?? null,
          daysColumn(habit.activeDays),
          habit.description ?? null,
          habit.area ?? null,
          habit.minimumVersion ?? null,
          habit.reward ?? null,
          (extras.goals ? habit.goalId : savedGoalLinks.get(habit.id)) ?? null,
          position,
          timestamp,
          timestamp,
        ),
      )
      const insertLog = this.db.prepare(
        'INSERT INTO logs (habit_id, date, value, updated_at) VALUES (?, ?, ?, ?)',
      )
      for (const log of logs) insertLog.run(log.habitId, log.date, JSON.stringify(log.value), timestamp)
      if (reviews) {
        this.db.exec('DELETE FROM weekly_reviews')
        for (const review of reviews) this.saveReview(review)
      }
      if (extras.focusPeriods) {
        this.writeFocus({ periods: extras.focusPeriods, decisions: extras.focusDecisions ?? [] })
      } else {
        const ids = new Set(habits.map((habit) => habit.id))
        const periods = savedFocus.periods.filter((period) => ids.has(period.habitId))
        const kept = new Set(periods.map((period) => period.id))
        this.writeFocus({ periods, decisions: savedFocus.decisions.filter((d) => kept.has(d.focusId)) })
      }
    })
  }

  private transaction(work: () => void): void {
    this.db.exec('BEGIN')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
