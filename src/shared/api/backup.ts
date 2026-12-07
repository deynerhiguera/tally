import type { IsoDate } from '../domain/date'
import { validateLogValue, type Habit, type HabitLog } from '../domain/habit'
import type { WeeklyReview } from '../domain/review'
import {
  InvalidInputError,
  parseDate,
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
 * Each version only adds optional fields, so older files import unchanged.
 */
export const BACKUP_SCHEMA_VERSION = 6

/** A complete copy of the user's data. Habits are listed in display order. */
export interface Backup {
  app: 'tally'
  schemaVersion: number
  exportedAt: string
  habits: Habit[]
  logs: HabitLog[]
  /** Weekly reviews. Absent in files from before version 6: importing them keeps the saved reviews. */
  reviews?: WeeklyReview[]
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
}

export function createBackup(
  habits: Habit[],
  logs: HabitLog[],
  now: Date = new Date(),
  reviews: WeeklyReview[] = [],
): Backup {
  return {
    app: 'tally',
    schemaVersion: BACKUP_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    habits,
    logs,
    reviews,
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
  return parsed
}
