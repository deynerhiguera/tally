import { addDays, monthEndOf, weekStartOf, type IsoDate } from '@shared/domain/date'
import { evaluateDay, indexLogs, weekCountThrough } from '@shared/domain/evaluate'
import type { Habit, HabitLog, HabitTargetType } from '@shared/domain/habit'
import { isBehindThisWeek } from '@shared/domain/miss-twice'
import type { TimeOfDay } from '@shared/domain/time'

/** The "never miss twice" notification goes out once each morning at this time. */
export const MISS_ALERT_TIME: TimeOfDay = '06:00'

/** A Mac that wakes up later still gets the morning alert until noon. */
export const MISS_ALERT_CATCH_UP_MINUTES = 6 * 60

/** Good habits only: limits, times and scales never trigger the alert. */
const ALERT_TARGET_TYPES: ReadonlySet<HabitTargetType> = new Set([
  'DAILY_CHECK',
  'WEEKLY_GOAL',
  'MONTHLY_GOAL',
])

/** How many days of logs `missAlertMessage` needs: the month that ended yesterday. */
export const MISS_ALERT_LOG_DAYS = 32

/** "A", "A and B", "A, B and C". */
function listNames(names: string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * The morning "never miss twice" message, or null when there is nothing to say. One message
 * for all habits:
 * - daily checks missed yesterday,
 * - weekly goals whose week ended yesterday below the goal, monthly goals the same per month,
 * - weekly goals behind pace this week (from Thursday on).
 * `logs` must cover at least the last `MISS_ALERT_LOG_DAYS` days.
 */
export function missAlertMessage(habits: Habit[], logs: HabitLog[], today: IsoDate): string | null {
  const yesterday = addDays(today, -1)
  const missed = { yesterday: [] as string[], 'last week': [] as string[], 'last month': [] as string[] }
  const behind: string[] = []

  for (const habit of habits) {
    const target = habit.target
    if (!ALERT_TARGET_TYPES.has(target.type)) continue
    const index = indexLogs(logs.filter((log) => log.habitId === habit.id))
    const missedYesterday = evaluateDay(habit, index, yesterday, today) === 'fail'
    if (target.type === 'DAILY_CHECK') {
      if (missedYesterday) missed.yesterday.push(habit.name)
    } else if (target.type === 'WEEKLY_GOAL') {
      if (missedYesterday && addDays(weekStartOf(yesterday), 6) === yesterday)
        missed['last week'].push(habit.name)
      if (isBehindThisWeek(habit, index, today)) {
        behind.push(`${habit.name} (${weekCountThrough(index, today)} of ${target.min})`)
      }
    } else if (missedYesterday && monthEndOf(yesterday) === yesterday) {
      missed['last month'].push(habit.name)
    }
  }

  const parts = Object.entries(missed).flatMap(([when, names]) =>
    names.length > 0 ? [`You missed ${listNames(names)} ${when}.`] : [],
  )
  if (parts.length > 0) parts.push("Don't miss twice.")
  if (behind.length > 0)
    parts.push(`${listNames(behind)} ${behind.length === 1 ? 'is' : 'are'} behind this week.`)
  return parts.length > 0 ? parts.join(' ') : null
}
