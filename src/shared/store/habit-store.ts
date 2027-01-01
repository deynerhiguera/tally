import type { SqlDriver } from './sql-driver'
import type { HabitInput } from '../api/habit-repository'
import type { BackupExtras } from '../api/backup'
import { decideFocus, setFocus, toFocusState, type FocusData } from '../api/focus-changes'
import {
  InvalidInputError,
  type FocusDecisionInput,
  type RecoveryEndInput,
  type RecoveryStartInput,
} from '../api/parse'
import type { FocusState, GoalsState } from '../api/habit-repository'
import type { GoalInput, GoalRuleInput } from '../api/parse'
import { fundingProblem, type Goal, type GoalRule, type Quarter } from '../domain/goal'
import type { FocusDecision, FocusPeriod } from '../domain/focus'
import { addDays, type IsoDate, type Weekday } from '../domain/date'
import {
  supportsMinimum,
  validateLogValue,
  type Area,
  type Habit,
  type HabitLog,
  type LogValue,
  type RecoveryMode,
  type RecoverySpan,
} from '../domain/habit'
import {
  findOverlap,
  recoveryEndOf,
  RETURN_AT_MINIMUM_DAYS,
  type RecoveryPeriod,
  type RecoveryPeriodSpan,
} from '../domain/recovery'
import { isEmptyReview, type WeeklyReview } from '../domain/review'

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
  mode: 'RECOVERY' | null
}

function toReview(row: ReviewRow): WeeklyReview {
  const review: WeeklyReview = {
    weekStart: row.week_start,
    committed: row.committed,
    missedTwice: row.missed_twice,
    needsChange: row.needs_change,
  }
  if (row.mode === 'RECOVERY') review.mode = 'RECOVERY'
  return review
}

const REVIEW_COLUMNS = 'week_start, committed, missed_twice, needs_change, mode'

interface SpanRow {
  id: string
  period_id: string
  habit_id: string
  mode: RecoveryMode
  start_date: IsoDate
  end_date: IsoDate | null
}

function toPeriodSpan(row: SpanRow): RecoveryPeriodSpan {
  const span: RecoveryPeriodSpan = {
    id: row.id,
    habitId: row.habit_id,
    mode: row.mode,
    startDate: row.start_date,
  }
  if (row.end_date !== null) span.endDate = row.end_date
  return span
}

/** Spans of live periods only: deleting a period takes its spans with it. */
const LIVE_SPANS = `SELECT s.id, s.period_id, s.habit_id, s.mode, s.start_date, s.end_date
  FROM recovery_spans s JOIN recovery_periods p ON p.id = s.period_id JOIN habits h ON h.id = s.habit_id
  WHERE s.deleted_at IS NULL AND p.deleted_at IS NULL`

/** Spans in time order, then in the habits' display order. */
const SPAN_ORDER = ' ORDER BY s.start_date, h.position, s.id'

function toLog(row: LogRow): HabitLog {
  return { habitId: row.habit_id, date: row.date, value: JSON.parse(row.value) as LogValue }
}

const HABIT_COLUMNS =
  'id, name, kind, target, start_date, archived_date, active_days, description, area, minimum_version, reward, goal_id'

const daysColumn = (days: Weekday[] | undefined) => (days ? JSON.stringify(days) : null)

const randomUUID = (): string => crypto.randomUUID()

function assertHasMinimum(habit: Habit): void {
  if (!supportsMinimum(habit.target.type)) {
    throw new InvalidInputError(`${habit.name} can't have a minimum version. Keep it paused.`)
  }
  if (!habit.minimumVersion) {
    throw new InvalidInputError(`${habit.name} has no minimum version yet. Write one, or keep it paused.`)
  }
}

function withRecovery(habit: Habit, spans: ReadonlyMap<string, RecoverySpan[]>): Habit {
  const recovery = spans.get(habit.id)
  if (recovery) habit.recovery = recovery
  return habit
}

/**
 * SQLite storage for habits, logs, reviews, focus and goals, on any platform (`SqlDriver`).
 * Inputs are expected to be parsed already (see `../api/parse`); this class enforces the rules
 * that need the database, such as "a log must match its habit's target". Every method that
 * runs more than one statement does it in a transaction, so it sees and leaves consistent data.
 *
 * Rows are never deleted: a deletion sets `deleted_at` (a tombstone that syncs to other
 * devices) and every read skips tombstones. Triggers from migration 9 stamp each write for sync.
 */
export class HabitStore {
  constructor(
    private readonly db: SqlDriver,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Every habit in display order, each with its recovery spans (`habit.recovery`). */
  listHabits(q: SqlDriver = this.db): Promise<Habit[]> {
    return q.transaction(async (tx) => {
      const rows = await tx.all<HabitRow>(
        `SELECT ${HABIT_COLUMNS} FROM habits WHERE deleted_at IS NULL ORDER BY position, created_at`,
      )
      const spans = await this.spansByHabit(tx)
      return rows.map((row) => withRecovery(toHabit(row), spans))
    })
  }

  getHabit(id: string, q: SqlDriver = this.db): Promise<Habit> {
    return q.transaction(async (tx) => {
      const row = await tx.get<HabitRow>(
        `SELECT ${HABIT_COLUMNS} FROM habits WHERE id = ? AND deleted_at IS NULL`,
        [id],
      )
      if (!row) throw new InvalidInputError(`Habit ${id} does not exist.`)
      return withRecovery(toHabit(row), await this.spansByHabit(tx, id))
    })
  }

  private async spansByHabit(q: SqlDriver, habitId?: string): Promise<Map<string, RecoverySpan[]>> {
    const rows = await q.all<SpanRow>(
      `${LIVE_SPANS}${habitId === undefined ? '' : ' AND s.habit_id = ?'}${SPAN_ORDER}`,
      habitId === undefined ? [] : [habitId],
    )
    const byHabit = new Map<string, RecoverySpan[]>()
    for (const row of rows) {
      const span: RecoverySpan = { periodId: row.period_id, mode: row.mode, startDate: row.start_date }
      if (row.end_date !== null) span.endDate = row.end_date
      byHabit.set(row.habit_id, [...(byHabit.get(row.habit_id) ?? []), span])
    }
    return byHabit
  }

  createHabit(input: HabitInput): Promise<Habit> {
    return this.db.transaction(async (tx) => {
      await this.assertGoal(input.goalId, tx)
      const id = randomUUID()
      const timestamp = this.now().toISOString()
      const next = await nextPosition(tx, 'habits')
      await tx.run(
        `INSERT INTO habits
           (id, name, kind, target, start_date, active_days, description, area, minimum_version, reward,
            goal_id, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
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
        ],
      )
      return this.getHabit(id, tx)
    })
  }

  updateHabit(id: string, input: HabitInput): Promise<Habit> {
    return this.db.transaction(async (tx) => {
      const existing = await this.getHabit(id, tx)
      await this.assertGoal(input.goalId, tx)
      if (existing.target.type !== input.target.type) {
        throw new InvalidInputError(
          "A habit's target type can't change. Archive it and create a new habit instead.",
        )
      }
      await tx.run(
        `UPDATE habits SET name = ?, kind = ?, target = ?, start_date = ?, active_days = ?, description = ?,
           area = ?, minimum_version = ?, reward = ?, goal_id = ?, updated_at = ?
         WHERE id = ?`,
        [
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
        ],
      )
      return this.getHabit(id, tx)
    })
  }

  archiveHabit(id: string, date: IsoDate): Promise<Habit> {
    return this.db.transaction(async (tx) => {
      await this.getHabit(id, tx)
      await tx.run('UPDATE habits SET archived_date = ?, updated_at = ? WHERE id = ?', [
        date,
        this.now().toISOString(),
        id,
      ])
      return this.getHabit(id, tx)
    })
  }

  unarchiveHabit(id: string): Promise<Habit> {
    return this.db.transaction(async (tx) => {
      await this.getHabit(id, tx)
      await tx.run('UPDATE habits SET archived_date = NULL, updated_at = ? WHERE id = ?', [
        this.now().toISOString(),
        id,
      ])
      return this.getHabit(id, tx)
    })
  }

  reorderHabits(ids: string[]): Promise<void> {
    return this.db.transaction(async (tx) => {
      const existing = (await this.listHabits(tx)).map((habit) => habit.id)
      const sameSet = ids.length === existing.length && existing.every((id) => ids.includes(id))
      if (!sameSet) throw new InvalidInputError('Reorder must list every habit exactly once.')
      for (const [position, id] of ids.entries()) {
        await tx.run('UPDATE habits SET position = ? WHERE id = ?', [position, id])
      }
    })
  }

  async listLogsInRange(from: IsoDate, to: IsoDate): Promise<HabitLog[]> {
    const rows = await this.db.all<LogRow>(
      'SELECT habit_id, date, value FROM logs WHERE date BETWEEN ? AND ? AND deleted_at IS NULL ORDER BY date, habit_id',
      [from, to],
    )
    return rows.map(toLog)
  }

  async listLogsForHabit(habitId: string): Promise<HabitLog[]> {
    const rows = await this.db.all<LogRow>(
      'SELECT habit_id, date, value FROM logs WHERE habit_id = ? AND deleted_at IS NULL ORDER BY date',
      [habitId],
    )
    return rows.map(toLog)
  }

  setLog(log: HabitLog): Promise<void> {
    return this.db.transaction(async (tx) => {
      const habit = await this.getHabit(log.habitId, tx)
      const problems = validateLogValue(habit.target, log.value)
      if (problems.length > 0) throw new InvalidInputError(problems.join(' '))
      await tx.run(UPSERT_LOG, [log.habitId, log.date, JSON.stringify(log.value), this.now().toISOString()])
    })
  }

  async clearLog(habitId: string, date: IsoDate): Promise<void> {
    await this.db.run(
      'UPDATE logs SET deleted_at = ? WHERE habit_id = ? AND date = ? AND deleted_at IS NULL',
      [this.nowMs(), habitId, date],
    )
  }

  /** Every weekly review, newest week first. */
  async listReviews(): Promise<WeeklyReview[]> {
    const rows = await this.db.all<ReviewRow>(
      `SELECT ${REVIEW_COLUMNS} FROM weekly_reviews WHERE deleted_at IS NULL ORDER BY week_start DESC`,
    )
    return rows.map(toReview)
  }

  /** Creates or replaces the review of a week; a review with no answers is removed instead. */
  async saveReview(review: WeeklyReview, q: SqlDriver = this.db): Promise<void> {
    if (isEmptyReview(review)) {
      await q.run('UPDATE weekly_reviews SET deleted_at = ? WHERE week_start = ? AND deleted_at IS NULL', [
        this.nowMs(),
        review.weekStart,
      ])
      return
    }
    const timestamp = this.now().toISOString()
    await q.run(
      `INSERT INTO weekly_reviews (week_start, committed, missed_twice, needs_change, mode, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (week_start) DO UPDATE SET committed = excluded.committed,
         missed_twice = excluded.missed_twice, needs_change = excluded.needs_change, mode = excluded.mode,
         updated_at = excluded.updated_at, deleted_at = NULL`,
      [
        review.weekStart,
        review.committed,
        review.missedTwice,
        review.needsChange,
        review.mode ?? null,
        timestamp,
        timestamp,
      ],
    )
  }

  /** Every goal (newest year first, then creation order) and every if-then rule. */
  listGoals(q: SqlDriver = this.db): Promise<GoalsState> {
    return q.transaction(async (tx) => {
      const goals = (
        await tx.all<Omit<Goal, 'funded'> & { funded: number }>(
          `SELECT id, title, difficulty, why, feeling, year, funded FROM goals
           WHERE deleted_at IS NULL ORDER BY year DESC, position`,
        )
      ).map((row): Goal => ({ ...row, funded: row.funded === 1 }))
      const rules = (
        await tx.all<{
          id: string
          goal_id: string
          if_text: string
          then_text: string
          quarter: Quarter | null
        }>(
          'SELECT id, goal_id, if_text, then_text, quarter FROM goal_rules WHERE deleted_at IS NULL ORDER BY position',
        )
      ).map((row): GoalRule => {
        const rule: GoalRule = {
          id: row.id,
          goalId: row.goal_id,
          ifText: row.if_text,
          thenText: row.then_text,
        }
        if (row.quarter !== null) rule.quarter = row.quarter
        return rule
      })
      return { goals, rules }
    })
  }

  private async getGoal(id: string, q: SqlDriver): Promise<Goal> {
    const goal = (await this.listGoals(q)).goals.find((g) => g.id === id)
    if (!goal) throw new InvalidInputError(`Goal ${id} does not exist.`)
    return goal
  }

  private async assertGoal(goalId: string | undefined, q: SqlDriver): Promise<void> {
    if (goalId !== undefined) await this.getGoal(goalId, q)
  }

  private async assertFunding(goal: Pick<Goal, 'id' | 'year' | 'funded'>, q: SqlDriver): Promise<void> {
    const problem = fundingProblem((await this.listGoals(q)).goals, goal)
    if (problem) throw new InvalidInputError(problem)
  }

  /** Creates a goal; a 6th funded goal in the same year is refused. */
  createGoal(input: GoalInput): Promise<Goal> {
    return this.db.transaction(async (tx) => {
      const id = randomUUID()
      await this.assertFunding({ id, year: input.year, funded: input.funded }, tx)
      await this.insertGoal({ id, ...input }, tx)
      return this.getGoal(id, tx)
    })
  }

  updateGoal(id: string, input: GoalInput): Promise<Goal> {
    return this.db.transaction(async (tx) => {
      await this.getGoal(id, tx)
      await this.assertFunding({ id, year: input.year, funded: input.funded }, tx)
      await tx.run(
        `UPDATE goals SET title = ?, difficulty = ?, why = ?, feeling = ?, year = ?, funded = ?, updated_at = ?
         WHERE id = ?`,
        [
          input.title,
          input.difficulty,
          input.why,
          input.feeling,
          input.year,
          input.funded ? 1 : 0,
          this.now().toISOString(),
          id,
        ],
      )
      return this.getGoal(id, tx)
    })
  }

  /** Deletes a goal and its rules. Its habits are kept and unlinked. */
  deleteGoal(id: string): Promise<void> {
    return this.db.transaction(async (tx) => {
      await this.getGoal(id, tx)
      const deletedAt = this.nowMs()
      await tx.run('UPDATE goal_rules SET deleted_at = ? WHERE goal_id = ? AND deleted_at IS NULL', [
        deletedAt,
        id,
      ])
      await tx.run('UPDATE goals SET deleted_at = ? WHERE id = ?', [deletedAt, id])
      await tx.run('UPDATE habits SET goal_id = NULL, updated_at = ? WHERE goal_id = ?', [
        this.now().toISOString(),
        id,
      ])
    })
  }

  addGoalRule(goalId: string, input: GoalRuleInput): Promise<GoalRule> {
    return this.db.transaction(async (tx) => {
      await this.getGoal(goalId, tx)
      const rule: GoalRule = { id: randomUUID(), goalId, ...input }
      await this.insertRule(rule, tx)
      return rule
    })
  }

  async deleteGoalRule(ruleId: string): Promise<void> {
    const { changes } = await this.db.run(
      'UPDATE goal_rules SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL',
      [this.nowMs(), ruleId],
    )
    if (changes === 0) throw new InvalidInputError(`Rule ${ruleId} does not exist.`)
  }

  private async insertGoal(goal: Goal, q: SqlDriver): Promise<void> {
    const timestamp = this.now().toISOString()
    const next = await nextPosition(q, 'goals')
    await q.run(
      `INSERT INTO goals (id, title, difficulty, why, feeling, year, funded, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET title = excluded.title, difficulty = excluded.difficulty,
         why = excluded.why, feeling = excluded.feeling, year = excluded.year, funded = excluded.funded,
         position = excluded.position, updated_at = excluded.updated_at, deleted_at = NULL`,
      [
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
      ],
    )
  }

  private async insertRule(rule: GoalRule, q: SqlDriver): Promise<void> {
    const next = await nextPosition(q, 'goal_rules')
    await q.run(
      `INSERT INTO goal_rules (id, goal_id, if_text, then_text, quarter, position, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET goal_id = excluded.goal_id, if_text = excluded.if_text,
         then_text = excluded.then_text, quarter = excluded.quarter, position = excluded.position,
         deleted_at = NULL`,
      [
        rule.id,
        rule.goalId,
        rule.ifText,
        rule.thenText,
        rule.quarter ?? null,
        next,
        this.now().toISOString(),
      ],
    )
  }

  /** The current focus, every focus period and every decision, newest first. */
  async getFocus(q: SqlDriver = this.db): Promise<FocusState> {
    return toFocusState(await this.focusData(q))
  }

  setFocus(habitId: string, startDate: IsoDate): Promise<void> {
    return this.db.transaction(async (tx) =>
      this.writeFocus(
        setFocus(await this.focusData(tx), await this.listHabits(tx), habitId, startDate, randomUUID()),
        tx,
      ),
    )
  }

  decideFocus(input: FocusDecisionInput): Promise<void> {
    return this.db.transaction(async (tx) =>
      this.writeFocus(
        decideFocus(await this.focusData(tx), await this.listHabits(tx), input, randomUUID()),
        tx,
      ),
    )
  }

  private focusData(q: SqlDriver): Promise<FocusData> {
    return q.transaction(async (tx) => {
      const periods = (
        await tx.all<{ id: string; habit_id: string; start_date: IsoDate; end_date: IsoDate | null }>(
          'SELECT id, habit_id, start_date, end_date FROM focus_periods WHERE deleted_at IS NULL',
        )
      ).map((row): FocusPeriod => {
        const period: FocusPeriod = { id: row.id, habitId: row.habit_id, startDate: row.start_date }
        if (row.end_date !== null) period.endDate = row.end_date
        return period
      })
      const decisions = (
        await tx.all<{
          focus_id: string
          month: FocusDecision['month']
          decision: FocusDecision['decision']
          note: string | null
          decided_on: IsoDate
        }>('SELECT focus_id, month, decision, note, decided_on FROM focus_decisions WHERE deleted_at IS NULL')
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
    })
  }

  /**
   * Makes the stored focus periods and decisions match `data`; call inside a transaction.
   * Only rows that change are written, and removed ones become tombstones, so sync sends
   * just what changed.
   */
  private async writeFocus({ periods, decisions }: FocusData, tx: SqlDriver): Promise<void> {
    const deletedAt = this.nowMs()
    const saved = await this.focusData(tx)
    const keptPeriods = new Set(periods.map((period) => period.id))
    const decisionKey = (d: Pick<FocusDecision, 'focusId' | 'month'>) => `${d.focusId}|${d.month}`
    const keptDecisions = new Set(decisions.map(decisionKey))
    for (const d of saved.decisions) {
      if (!keptDecisions.has(decisionKey(d))) {
        await tx.run('UPDATE focus_decisions SET deleted_at = ? WHERE focus_id = ? AND month = ?', [
          deletedAt,
          d.focusId,
          d.month,
        ])
      }
    }
    for (const period of saved.periods) {
      if (!keptPeriods.has(period.id)) {
        await tx.run('UPDATE focus_periods SET deleted_at = ? WHERE id = ?', [deletedAt, period.id])
      }
    }
    // Ended periods first, so the "one open focus" index never sees two open ones mid-way.
    for (const period of [...periods].sort(
      (a, b) => Number(a.endDate === undefined) - Number(b.endDate === undefined),
    )) {
      await tx.run(
        `INSERT INTO focus_periods (id, habit_id, start_date, end_date) VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET habit_id = excluded.habit_id, start_date = excluded.start_date,
           end_date = excluded.end_date, deleted_at = NULL
         WHERE habit_id IS NOT excluded.habit_id OR start_date IS NOT excluded.start_date
           OR end_date IS NOT excluded.end_date OR deleted_at IS NOT NULL`,
        [period.id, period.habitId, period.startDate, period.endDate ?? null],
      )
    }
    for (const d of decisions) {
      await tx.run(
        `INSERT INTO focus_decisions (focus_id, month, decision, note, decided_on) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (focus_id, month) DO UPDATE SET decision = excluded.decision, note = excluded.note,
           decided_on = excluded.decided_on, deleted_at = NULL
         WHERE decision IS NOT excluded.decision OR note IS NOT excluded.note
           OR decided_on IS NOT excluded.decided_on OR deleted_at IS NOT NULL`,
        [d.focusId, d.month, d.decision, d.note ?? null, d.decidedOn],
      )
    }
  }

  /** Every habit (display order), every log, weekly review and focus period, for backups. */
  exportAll(): Promise<{ habits: Habit[]; logs: HabitLog[] } & Required<BackupExtras>> {
    return this.db.transaction(async (tx) => {
      const rows = await tx.all<LogRow>(
        'SELECT habit_id, date, value FROM logs WHERE deleted_at IS NULL ORDER BY date, habit_id',
      )
      const focus = await this.getFocus(tx)
      const goals = await this.listGoals(tx)
      const recoveryPeriods = await this.listRecoveries(tx)
      const reviews = await tx.all<ReviewRow>(
        `SELECT ${REVIEW_COLUMNS} FROM weekly_reviews WHERE deleted_at IS NULL ORDER BY week_start DESC`,
      )
      return {
        habits: await this.listHabits(tx),
        logs: rows.map(toLog),
        reviews: reviews.map(toReview),
        focusPeriods: focus.periods,
        focusDecisions: focus.decisions,
        goals: goals.goals,
        goalRules: goals.rules,
        recoveryPeriods,
      }
    })
  }

  /**
   * Replaces all data with a validated backup, in one transaction: if anything fails,
   * the previous data stays untouched. Habit ids and display order are kept.
   * A list left out of `extras` (a backup from before it existed) keeps what is saved: reviews
   * as they are, focus periods whose habit is still there, goals with their rules and the
   * goal links of habits that are still there.
   */
  replaceAll(habits: Habit[], logs: HabitLog[], extras: BackupExtras = {}): Promise<void> {
    const timestamp = this.now().toISOString()
    const deletedAt = this.nowMs()
    const { reviews } = extras
    return this.db.transaction(async (tx) => {
      const savedFocus = await this.focusData(tx)
      const savedGoalLinks = new Map(
        (
          await tx.all<{ id: string; goal_id: string }>(
            'SELECT id, goal_id FROM habits WHERE goal_id IS NOT NULL AND deleted_at IS NULL',
          )
        ).map((row) => [row.id, row.goal_id]),
      )
      // Goals first: habits point at them. Left out of an older backup, the saved goals stay.
      if (extras.goals) {
        await tombstoneAll(tx, 'goal_rules', deletedAt)
        await tombstoneAll(tx, 'goals', deletedAt)
        for (const goal of extras.goals) await this.insertGoal(goal, tx)
        for (const rule of extras.goalRules ?? []) await this.insertRule(rule, tx)
      }
      await tombstoneAll(tx, 'logs', deletedAt)
      await tombstoneAll(tx, 'habits', deletedAt)
      for (const [position, habit] of habits.entries()) {
        await tx.run(
          `INSERT INTO habits
             (id, name, kind, target, start_date, archived_date, active_days, description, area,
              minimum_version, reward, goal_id, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET name = excluded.name, kind = excluded.kind, target = excluded.target,
             start_date = excluded.start_date, archived_date = excluded.archived_date,
             active_days = excluded.active_days, description = excluded.description, area = excluded.area,
             minimum_version = excluded.minimum_version, reward = excluded.reward, goal_id = excluded.goal_id,
             position = excluded.position, updated_at = excluded.updated_at, deleted_at = NULL`,
          [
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
          ],
        )
      }
      for (const log of logs) {
        await tx.run(UPSERT_LOG, [log.habitId, log.date, JSON.stringify(log.value), timestamp])
      }
      if (reviews) {
        await tombstoneAll(tx, 'weekly_reviews', deletedAt)
        for (const review of reviews) await this.saveReview(review, tx)
      }
      // Left out of an older backup, the saved recovery periods stay.
      if (extras.recoveryPeriods) {
        await tombstoneAll(tx, 'recovery_spans', deletedAt)
        await tombstoneAll(tx, 'recovery_periods', deletedAt)
        for (const period of extras.recoveryPeriods) await this.insertRecovery(period, tx)
      }
      if (extras.focusPeriods) {
        await this.writeFocus({ periods: extras.focusPeriods, decisions: extras.focusDecisions ?? [] }, tx)
      } else {
        const ids = new Set(habits.map((habit) => habit.id))
        const periods = savedFocus.periods.filter((period) => ids.has(period.habitId))
        const kept = new Set(periods.map((period) => period.id))
        await this.writeFocus(
          { periods, decisions: savedFocus.decisions.filter((d) => kept.has(d.focusId)) },
          tx,
        )
      }
    })
  }

  /** Every recovery period with its spans, newest start first. */
  listRecoveries(q: SqlDriver = this.db): Promise<RecoveryPeriod[]> {
    return q.transaction(async (tx) => {
      const periods = await tx.all<{ id: string; start_date: IsoDate; note: string | null }>(
        'SELECT id, start_date, note FROM recovery_periods WHERE deleted_at IS NULL ORDER BY start_date DESC, id',
      )
      const spans = await tx.all<SpanRow>(`${LIVE_SPANS}${SPAN_ORDER}`)
      return periods.map((row) => {
        const period: RecoveryPeriod = {
          id: row.id,
          startDate: row.start_date,
          spans: spans.filter((span) => span.period_id === row.id).map(toPeriodSpan),
        }
        if (row.note !== null) period.note = row.note
        return period
      })
    })
  }

  private async getRecovery(id: string, q: SqlDriver): Promise<RecoveryPeriod> {
    const period = (await this.listRecoveries(q)).find((p) => p.id === id)
    if (!period) throw new InvalidInputError(`Recovery period ${id} does not exist.`)
    return period
  }

  /**
   * Starts a recovery period: each listed habit is paused or kept at its minimum version from
   * the start date (which can be in the past) until the end date, or until it is brought back.
   * Refused when it overlaps another period, for an archived habit, or for Minimum on a habit
   * with no minimum version.
   */
  startRecovery(input: RecoveryStartInput): Promise<RecoveryPeriod> {
    return this.db.transaction(async (tx) => {
      const overlap = findOverlap(await this.listRecoveries(tx), input.startDate, input.endDate)
      if (overlap) {
        const end = recoveryEndOf(overlap)
        throw new InvalidInputError(
          end === undefined
            ? `A recovery period is already open since ${overlap.startDate}. Bring its habits back first, or change it.`
            : `This overlaps the recovery period from ${overlap.startDate} to ${end}.`,
        )
      }
      for (const { habitId, mode } of input.habits) {
        const habit = await this.getHabit(habitId, tx)
        if (habit.archivedDate !== undefined && habit.archivedDate <= input.startDate) {
          throw new InvalidInputError(`${habit.name} is archived. Bring it back first, or leave it out.`)
        }
        if (mode === 'MINIMUM') assertHasMinimum(habit)
      }
      const id = randomUUID()
      const timestamp = this.now().toISOString()
      await tx.run(
        'INSERT INTO recovery_periods (id, start_date, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        [id, input.startDate, input.note ?? null, timestamp, timestamp],
      )
      for (const { habitId, mode } of input.habits) {
        await this.insertSpan(tx, {
          periodId: id,
          habitId,
          mode,
          startDate: input.startDate,
          endDate: input.endDate,
        })
      }
      return this.getRecovery(id, tx)
    })
  }

  /**
   * Brings habits back from a recovery period: they count again from `resumeDate`. With
   * `minimumFirstWeek`, the ones that have a minimum version spend their first week at it.
   * Habits left out stay in recovery: nothing restarts without being chosen.
   */
  endRecovery(input: RecoveryEndInput): Promise<RecoveryPeriod> {
    return this.db.transaction(async (tx) => {
      const period = await this.getRecovery(input.periodId, tx)
      for (const habitId of input.habitIds) {
        const habit = await this.getHabit(habitId, tx)
        const running = period.spans.find(
          (span) =>
            span.habitId === habitId && (span.endDate === undefined || span.endDate >= input.resumeDate),
        )
        if (!running)
          throw new InvalidInputError(`${habit.name} isn't in this recovery period, or is already back.`)
        if (input.resumeDate <= running.startDate) {
          throw new InvalidInputError(`${habit.name} can come back from ${addDays(running.startDate, 1)} on.`)
        }
        await this.closeSpan(tx, running.id, addDays(input.resumeDate, -1))
        if (input.minimumFirstWeek && supportsMinimum(habit.target.type) && habit.minimumVersion) {
          await this.insertSpan(tx, {
            periodId: period.id,
            habitId,
            mode: 'MINIMUM',
            startDate: input.resumeDate,
            endDate: addDays(input.resumeDate, RETURN_AT_MINIMUM_DAYS - 1),
          })
        }
      }
      return this.getRecovery(period.id, tx)
    })
  }

  /** Switches a habit in a recovery period to another mode from `fromDate` on. */
  changeRecoveryMode(
    periodId: string,
    habitId: string,
    mode: RecoveryMode,
    fromDate: IsoDate,
  ): Promise<RecoveryPeriod> {
    return this.db.transaction(async (tx) => {
      const period = await this.getRecovery(periodId, tx)
      const habit = await this.getHabit(habitId, tx)
      if (mode === 'MINIMUM') assertHasMinimum(habit)
      const running = period.spans.find(
        (span) =>
          span.habitId === habitId &&
          span.startDate <= fromDate &&
          (span.endDate === undefined || span.endDate >= fromDate),
      )
      if (!running) throw new InvalidInputError(`${habit.name} isn't in this recovery period on ${fromDate}.`)
      if (running.mode !== mode) {
        if (running.startDate === fromDate) {
          await tx.run('UPDATE recovery_spans SET mode = ?, updated_at = ? WHERE id = ?', [
            mode,
            this.now().toISOString(),
            running.id,
          ])
        } else {
          await this.closeSpan(tx, running.id, addDays(fromDate, -1))
          await this.insertSpan(tx, {
            periodId,
            habitId,
            mode,
            startDate: fromDate,
            endDate: running.endDate,
          })
        }
      }
      return this.getRecovery(periodId, tx)
    })
  }

  /** Changes a period's private note; an empty note removes it. */
  updateRecoveryNote(periodId: string, note: string | undefined): Promise<RecoveryPeriod> {
    return this.db.transaction(async (tx) => {
      await this.getRecovery(periodId, tx)
      await tx.run('UPDATE recovery_periods SET note = ?, updated_at = ? WHERE id = ?', [
        note ?? null,
        this.now().toISOString(),
        periodId,
      ])
      return this.getRecovery(periodId, tx)
    })
  }

  /** Deletes a period and its spans (a mistake): its days count as usual again. */
  deleteRecovery(periodId: string): Promise<void> {
    return this.db.transaction(async (tx) => {
      await this.getRecovery(periodId, tx)
      const at = this.nowMs()
      await tx.run('UPDATE recovery_spans SET deleted_at = ? WHERE period_id = ? AND deleted_at IS NULL', [
        at,
        periodId,
      ])
      await tx.run('UPDATE recovery_periods SET deleted_at = ? WHERE id = ?', [at, periodId])
    })
  }

  private async insertRecovery(period: RecoveryPeriod, q: SqlDriver): Promise<void> {
    const timestamp = this.now().toISOString()
    await q.run(
      `INSERT INTO recovery_periods (id, start_date, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET start_date = excluded.start_date, note = excluded.note,
         updated_at = excluded.updated_at, deleted_at = NULL`,
      [period.id, period.startDate, period.note ?? null, timestamp, timestamp],
    )
    for (const span of period.spans) {
      await q.run(
        `INSERT INTO recovery_spans (id, period_id, habit_id, mode, start_date, end_date, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET period_id = excluded.period_id, habit_id = excluded.habit_id,
           mode = excluded.mode, start_date = excluded.start_date, end_date = excluded.end_date,
           updated_at = excluded.updated_at, deleted_at = NULL`,
        [
          span.id,
          period.id,
          span.habitId,
          span.mode,
          span.startDate,
          span.endDate ?? null,
          timestamp,
          timestamp,
        ],
      )
    }
  }

  private async insertSpan(
    q: SqlDriver,
    span: {
      periodId: string
      habitId: string
      mode: RecoveryMode
      startDate: IsoDate
      endDate: IsoDate | undefined
    },
  ): Promise<void> {
    const timestamp = this.now().toISOString()
    await q.run(
      `INSERT INTO recovery_spans (id, period_id, habit_id, mode, start_date, end_date, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        randomUUID(),
        span.periodId,
        span.habitId,
        span.mode,
        span.startDate,
        span.endDate ?? null,
        timestamp,
        timestamp,
      ],
    )
  }

  private async closeSpan(q: SqlDriver, spanId: string, endDate: IsoDate): Promise<void> {
    await q.run('UPDATE recovery_spans SET end_date = ?, updated_at = ? WHERE id = ?', [
      endDate,
      this.now().toISOString(),
      spanId,
    ])
  }

  private nowMs(): number {
    return this.now().getTime()
  }
}

const UPSERT_LOG = `INSERT INTO logs (habit_id, date, value, updated_at) VALUES (?, ?, ?, ?)
  ON CONFLICT (habit_id, date) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at,
    deleted_at = NULL`

async function nextPosition(q: SqlDriver, table: 'habits' | 'goals' | 'goal_rules'): Promise<number> {
  const row = await q.get<{ next: number }>(`SELECT COALESCE(MAX(position), -1) + 1 AS next FROM ${table}`)
  return row?.next ?? 0
}

/** Marks every row of a table deleted; an upsert of the same key brings a row back. */
async function tombstoneAll(
  q: SqlDriver,
  table:
    'habits' | 'logs' | 'weekly_reviews' | 'goals' | 'goal_rules' | 'recovery_periods' | 'recovery_spans',
  at: number,
): Promise<void> {
  await q.run(`UPDATE ${table} SET deleted_at = ? WHERE deleted_at IS NULL`, [at])
}
