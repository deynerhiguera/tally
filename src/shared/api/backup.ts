import type { IsoDate } from '../domain/date'
import { validateLogValue, type Habit, type HabitLog } from '../domain/habit'
import {
  isFocusDecision,
  isYearMonthText,
  MAX_FOCUS_NOTE_LENGTH,
  type FocusDecision,
  type FocusPeriod,
} from '../domain/focus'
import { fundingProblem, type Goal, type GoalRule } from '../domain/goal'
import type { WeeklyReview } from '../domain/review'
import {
  InvalidInputError,
  parseDate,
  parseGoalInput,
  parseGoalRuleInput,
  parseHabitInput,
  parseHabitLog,
  parseId,
  parseWeeklyReview,
} from './parse'

/**
 * Version of the backup file format. Bump it when the shape changes and teach
 * `parseBackup` to read the older versions. An older app refuses a newer file instead of
 * silently dropping fields it does not know.
 *
 * - 1: first format.
 * - 2: optional `note` on every log value (version 1 only had notes on scale logs).
 * - 3: optional `activeDays` on habits and `goalByDay` on target-time targets (schedules).
 * - 4: optional `description` on habits.
 * - 5: optional `area` on habits.
 * - 6: optional `minimumVersion` on habits, `effort: 'MINIMUM'` on check and count logs, and a
 *   `reviews` list (weekly reviews). A file without `reviews` keeps the reviews already saved.
 * - 7: optional `reward` and `goalId` on habits, `focusPeriods` + `focusDecisions` (focus habit
 *   of the month) and `goals` + `goalRules` (yearly goal cards with if-then rules). A file
 *   without focus keeps the saved focus periods whose habit is still there; a file without
 *   goals keeps the saved goals, rules and habit links.
 * Each version only adds optional fields, so older files import unchanged.
 */
export const BACKUP_SCHEMA_VERSION = 7

/**
 * Everything besides habits and logs. On import, a list that is left out (a file from before
 * it existed) keeps what is already saved instead of erasing it.
 */
export interface BackupExtras {
  /** Weekly reviews (version 6). */
  reviews?: WeeklyReview[]
  /** Focus habit periods (version 7). */
  focusPeriods?: FocusPeriod[]
  /** End-of-month focus decisions (version 7), only together with `focusPeriods`. */
  focusDecisions?: FocusDecision[]
  /** Yearly goals (version 7). */
  goals?: Goal[]
  /** If-then rules of the goals (version 7), only together with `goals`. */
  goalRules?: GoalRule[]
}

/** A complete copy of the user's data. Habits are listed in display order. */
export interface Backup extends BackupExtras {
  app: 'tally'
  schemaVersion: number
  exportedAt: string
  habits: Habit[]
  logs: HabitLog[]
}

export interface BackupSummary {
  exportedAt: string
  habits: number
  archivedHabits: number
  logs: number
  /** First and last logged day, or null when there are no logs. */
  firstDate: IsoDate | null
  lastDate: IsoDate | null
  /** Weekly reviews in the file, or null when the file has none (older format): saved reviews are kept. */
  reviews: number | null
  /** Goals in the file, or null when the file has none (older format): saved goals are kept. */
  goals: number | null
}

export function createBackup(
  habits: Habit[],
  logs: HabitLog[],
  now: Date = new Date(),
  extras: BackupExtras = {},
): Backup {
  return {
    app: 'tally',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    habits,
    logs,
    reviews: extras.reviews ?? [],
    focusPeriods: extras.focusPeriods ?? [],
    focusDecisions: extras.focusDecisions ?? [],
    goals: extras.goals ?? [],
    goalRules: extras.goalRules ?? [],
  }
}

export function summarizeBackup(backup: Backup): BackupSummary {
  const dates = backup.logs.map((log) => log.date).sort()
  return {
    exportedAt: backup.exportedAt,
    habits: backup.habits.length,
    archivedHabits: backup.habits.filter((habit) => habit.archivedDate !== undefined).length,
    logs: backup.logs.length,
    firstDate: dates[0] ?? null,
    lastDate: dates.at(-1) ?? null,
    reviews: backup.reviews?.length ?? null,
    goals: backup.goals?.length ?? null,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fail(message: string): never {
  throw new InvalidInputError(message)
}

function parseHabit(value: unknown, position: number): Habit {
  if (!isRecord(value)) fail(`Habit ${position + 1} is not an object.`)
  try {
    const habit: Habit = { id: parseId(value['id']), ...parseHabitInput(value) }
    if (value['archivedDate'] !== undefined && value['archivedDate'] !== null) {
      habit.archivedDate = parseDate(value['archivedDate'], 'archivedDate')
    }
    return habit
  } catch (error) {
    fail(`Habit ${position + 1}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/**
 * Validates an untrusted backup (already JSON-parsed) completely before anything is replaced:
 * format and version, every habit, every log, and that each log matches its habit's target.
 */
export function parseBackup(value: unknown): Backup {
  if (!isRecord(value) || value['app'] !== 'tally') fail('This file is not a Tally backup.')

  const version = value['schemaVersion']
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    fail('The backup has no valid schema version.')
  }
  if (version > BACKUP_SCHEMA_VERSION) {
    fail(`This backup was made by a newer version of Tally (format ${version}). Update the app to import it.`)
  }

  const exportedAt = value['exportedAt']
  if (typeof exportedAt !== 'string' || Number.isNaN(Date.parse(exportedAt))) {
    fail('The backup has no valid export date.')
  }

  if (!Array.isArray(value['habits'])) fail('The backup has no habit list.')
  if (!Array.isArray(value['logs'])) fail('The backup has no log list.')

  const habits = value['habits'].map(parseHabit)
  const byId = new Map(habits.map((habit) => [habit.id, habit]))
  if (byId.size !== habits.length) fail('The backup contains the same habit twice.')

  const seen = new Set<string>()
  const logs = value['logs'].map((raw: unknown, i: number) => {
    let log: HabitLog
    try {
      log = parseHabitLog(raw)
    } catch (error) {
      fail(`Log ${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
    }
    const habit = byId.get(log.habitId) ?? fail(`Log ${i + 1} belongs to a habit that is not in the backup.`)
    const problems = validateLogValue(habit.target, log.value)
    if (problems.length > 0) fail(`Log ${i + 1}: ${problems.join(' ')}`)
    const key = `${log.habitId}|${log.date}`
    if (seen.has(key)) fail(`Log ${i + 1} repeats a habit and day that is already in the backup.`)
    seen.add(key)
    return log
  })

  const parsed: Backup = { app: 'tally', schemaVersion: version, exportedAt, habits, logs }
  const reviews = value['reviews']
  if (reviews !== undefined) {
    if (!Array.isArray(reviews)) fail('The backup review list is not a list.')
    const weeks = new Set<string>()
    parsed.reviews = reviews.map((raw: unknown, i: number) => {
      let review: WeeklyReview
      try {
        review = parseWeeklyReview(raw)
      } catch (error) {
        fail(`Review ${i + 1}: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (weeks.has(review.weekStart)) fail(`Review ${i + 1} repeats a week that is already in the backup.`)
      weeks.add(review.weekStart)
      return review
    })
  }
  const focusPeriods = value['focusPeriods']
  if (focusPeriods !== undefined) {
    if (!Array.isArray(focusPeriods)) fail('The backup focus list is not a list.')
    parsed.focusPeriods = focusPeriods.map((raw: unknown, i: number) => parseFocusPeriod(raw, i, byId))
    const ids = new Set(parsed.focusPeriods.map((period) => period.id))
    if (ids.size !== parsed.focusPeriods.length) fail('The backup contains the same focus period twice.')
    if (parsed.focusPeriods.filter((period) => period.endDate === undefined).length > 1) {
      fail('The backup has more than one current focus habit.')
    }
    const rawDecisions = value['focusDecisions'] ?? []
    if (!Array.isArray(rawDecisions)) fail('The backup focus decision list is not a list.')
    const keys = new Set<string>()
    parsed.focusDecisions = rawDecisions.map((raw: unknown, i: number) => {
      const decision = parseFocusDecision(raw, i, ids)
      const key = `${decision.focusId}|${decision.month}`
      if (keys.has(key)) fail(`Focus decision ${i + 1} repeats a month that is already in the backup.`)
      keys.add(key)
      return decision
    })
  }
  const goals = value['goals']
  if (goals !== undefined) {
    if (!Array.isArray(goals)) fail('The backup goal list is not a list.')
    parsed.goals = []
    for (const [i, raw] of goals.entries()) {
      const goal = parseGoal(raw, i)
      if (parsed.goals.some((g) => g.id === goal.id)) fail('The backup contains the same goal twice.')
      const problem = fundingProblem(parsed.goals, goal)
      if (problem) fail(`Goal ${i + 1}: ${problem}`)
      parsed.goals.push(goal)
    }
    const goalIds = new Set(parsed.goals.map((goal) => goal.id))
    for (const [i, habit] of habits.entries()) {
      if (habit.goalId !== undefined && !goalIds.has(habit.goalId)) {
        fail(`Habit ${i + 1} belongs to a goal that is not in the backup.`)
      }
    }
    const rawRules = value['goalRules'] ?? []
    if (!Array.isArray(rawRules)) fail('The backup goal rule list is not a list.')
    const ruleIds = new Set<string>()
    parsed.goalRules = rawRules.map((raw: unknown, i: number) => {
      const rule = parseGoalRule(raw, i, goalIds)
      if (ruleIds.has(rule.id)) fail('The backup contains the same goal rule twice.')
      ruleIds.add(rule.id)
      return rule
    })
  }
  return parsed
}

/** Runs `parse`, prefixing any error with where it happened. */
function located<T>(where: string, parse: () => T): T {
  try {
    return parse()
  } catch (error) {
    fail(`${where}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function parseGoal(raw: unknown, i: number): Goal {
  const where = `Goal ${i + 1}`
  if (!isRecord(raw)) fail(`${where} is not an object.`)
  return located(where, () => ({ id: parseId(raw['id']), ...parseGoalInput(raw) }))
}

function parseGoalRule(raw: unknown, i: number, goals: ReadonlySet<string>): GoalRule {
  const where = `Goal rule ${i + 1}`
  if (!isRecord(raw)) fail(`${where} is not an object.`)
  if (typeof raw['goalId'] !== 'string' || !goals.has(raw['goalId'])) {
    fail(`${where} belongs to a goal that is not in the backup.`)
  }
  const goalId = raw['goalId']
  return located(where, () => ({ id: parseId(raw['id']), goalId, ...parseGoalRuleInput(raw) }))
}

function parseFocusPeriod(raw: unknown, i: number, habits: ReadonlyMap<string, Habit>): FocusPeriod {
  const where = `Focus period ${i + 1}`
  if (!isRecord(raw)) fail(`${where} is not an object.`)
  try {
    const period: FocusPeriod = {
      id: parseId(raw['id']),
      habitId: parseId(raw['habitId'], 'habitId'),
      startDate: parseDate(raw['startDate'], 'startDate'),
    }
    if (raw['endDate'] !== undefined && raw['endDate'] !== null) {
      period.endDate = parseDate(raw['endDate'], 'endDate')
      if (period.endDate <= period.startDate) fail('endDate must be after startDate.')
    }
    if (!habits.has(period.habitId)) fail('it belongs to a habit that is not in the backup.')
    return period
  } catch (error) {
    fail(`${where}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function parseFocusDecision(raw: unknown, i: number, periods: ReadonlySet<string>): FocusDecision {
  const where = `Focus decision ${i + 1}`
  if (!isRecord(raw)) fail(`${where} is not an object.`)
  if (typeof raw['focusId'] !== 'string' || !periods.has(raw['focusId'])) {
    fail(`${where} belongs to a focus period that is not in the backup.`)
  }
  if (!isYearMonthText(raw['month'])) fail(`${where}: month must be YYYY-MM.`)
  if (!isFocusDecision(raw['decision'])) fail(`${where}: decision must be KEEP, ADJUST or REPLACE.`)
  const decision: FocusDecision = {
    focusId: raw['focusId'],
    month: raw['month'],
    decision: raw['decision'],
    decidedOn: parseDate(raw['decidedOn'], 'decidedOn'),
  }
  const note = raw['note']
  if (note !== undefined && note !== null) {
    if (typeof note !== 'string' || note.length > MAX_FOCUS_NOTE_LENGTH) fail(`${where}: note is too long.`)
    decision.note = note
  }
  return decision
}
