import type { IsoDate, Weekday } from '../domain/date'
import { parseIsoDate } from '../domain/date'
import {
  AREAS,
  isArea,
  MAX_DESCRIPTION_LENGTH,
  MAX_MINIMUM_VERSION_LENGTH,
  MAX_REWARD_LENGTH,
  normalizeActiveDays,
  RECOVERY_MODES,
  supportsMinimum,
  validateActiveDays,
  validateTarget,
  type HabitKind,
  type HabitLog,
  type HabitTarget,
  type LogValue,
  type RecoveryMode,
} from '../domain/habit'
import {
  isFocusDecision,
  isYearMonthText,
  MAX_FOCUS_NOTE_LENGTH,
  type FocusDecisionKind,
  type YearMonthText,
} from '../domain/focus'
import {
  GOAL_DIFFICULTIES,
  isGoalDifficulty,
  isQuarter,
  MAX_GOAL_TEXT_LENGTH,
  MAX_GOAL_TITLE_LENGTH,
  MAX_GOAL_YEAR,
  MAX_RULE_TEXT_LENGTH,
  MIN_GOAL_YEAR,
  type Goal,
  type GoalRule,
} from '../domain/goal'
import {
  MAX_REVIEW_ANSWER_LENGTH,
  REVIEW_QUESTIONS,
  validateReview,
  type WeeklyReview,
} from '../domain/review'
import { isRecoveryMode, MAX_RECOVERY_NOTE_LENGTH } from '../domain/recovery'
import { isTimeOfDay } from '../domain/time'
import type { HabitInput } from './habit-repository'
import type { Preferences, SyncConfig } from './tally-api'

/**
 * Runtime parsers for data crossing a trust boundary (IPC, imported files).
 * Each returns a typed value or throws `InvalidInputError` with a readable message.
 */

export class InvalidInputError extends Error {
  override name = 'InvalidInputError'
}

const MAX_NAME_LENGTH = 80
const MAX_NOTE_LENGTH = 500

function fail(message: string): never {
  throw new InvalidInputError(message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseId(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 64) fail(`${field} must be a string.`)
  return value
}

export function parseDate(value: unknown, field = 'date'): IsoDate {
  if (typeof value !== 'string') fail(`${field} must be a YYYY-MM-DD string.`)
  try {
    parseIsoDate(value)
  } catch {
    fail(`${field} must be a valid YYYY-MM-DD date.`)
  }
  return value as IsoDate
}

function parseKind(value: unknown): HabitKind {
  if (value !== 'BUILD' && value !== 'BREAK') fail('kind must be BUILD or BREAK.')
  return value
}

function parseTarget(value: unknown): HabitTarget {
  if (!isRecord(value)) fail('target must be an object.')
  let target: HabitTarget
  switch (value['type']) {
    case 'DAILY_CHECK':
      target = { type: 'DAILY_CHECK' }
      break
    case 'DAILY_LIMIT':
    case 'WEEKLY_LIMIT':
      target = { type: value['type'], max: value['max'] as number }
      break
    case 'WEEKLY_GOAL':
    case 'MONTHLY_GOAL':
      target = { type: value['type'], min: value['min'] as number }
      break
    case 'TARGET_TIME': {
      target = { type: 'TARGET_TIME', goal: value['goal'] as never }
      const perDay = value['goalByDay']
      if (perDay !== undefined && perDay !== null) {
        if (!isRecord(perDay)) fail('target.goalByDay must be an object.')
        // Validated together with the rest of the target below.
        if (Object.keys(perDay).length > 0) target.goalByDay = perDay as never
      }
      break
    }
    case 'DAILY_SCALE': {
      const rule = value['rule']
      if (rule === undefined || rule === null) {
        target = { type: 'DAILY_SCALE' }
      } else {
        if (!isRecord(rule)) fail('target.rule must be an object.')
        target = { type: 'DAILY_SCALE', rule: { op: rule['op'] as never, value: rule['value'] as never } }
      }
      break
    }
    default:
      fail('target.type is not a known target type.')
  }
  const problems = validateTarget(target)
  if (problems.length > 0) fail(problems.join(' '))
  return target
}

export function parseHabitInput(value: unknown): HabitInput {
  if (!isRecord(value)) fail('Habit must be an object.')
  const name = value['name']
  if (typeof name !== 'string' || name.trim().length === 0) fail('name is required.')
  if (name.trim().length > MAX_NAME_LENGTH) fail(`name must be at most ${MAX_NAME_LENGTH} characters.`)
  const input: HabitInput = {
    name: name.trim(),
    kind: parseKind(value['kind']),
    target: parseTarget(value['target']),
    startDate: parseDate(value['startDate'], 'startDate'),
  }
  const days = value['activeDays']
  if (days !== undefined && days !== null) {
    if (!Array.isArray(days)) fail('activeDays must be a list of days.')
    const problems = validateActiveDays(days)
    if (problems.length > 0) fail(problems.join(' '))
    const normalized = normalizeActiveDays(days as Weekday[])
    if (normalized) input.activeDays = normalized
  }
  const description = value['description']
  if (description !== undefined && description !== null) {
    if (typeof description !== 'string') fail('description must be text.')
    const trimmed = description.trim()
    if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
      fail(`description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`)
    }
    if (trimmed) input.description = trimmed
  }
  const area = value['area']
  if (area !== undefined && area !== null) {
    if (!isArea(area)) fail(`area must be one of ${AREAS.join(', ')}.`)
    input.area = area
  }
  const minimumVersion = value['minimumVersion']
  if (minimumVersion !== undefined && minimumVersion !== null) {
    if (typeof minimumVersion !== 'string') fail('minimumVersion must be text.')
    const trimmed = minimumVersion.trim()
    if (trimmed.length > MAX_MINIMUM_VERSION_LENGTH) {
      fail(`minimumVersion must be at most ${MAX_MINIMUM_VERSION_LENGTH} characters.`)
    }
    if (trimmed) {
      if (!supportsMinimum(input.target.type)) {
        fail('Only daily checks, weekly goals and monthly goals can have a minimum version.')
      }
      input.minimumVersion = trimmed
    }
  }
  const reward = optionalText(value['reward'], 'reward', MAX_REWARD_LENGTH)
  if (reward) input.reward = reward
  if (value['goalId'] !== undefined && value['goalId'] !== null)
    input.goalId = parseId(value['goalId'], 'goalId')
  return input
}

/** Optional text: trimmed, undefined when missing or blank. */
function optionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') fail(`${field} must be text.`)
  const trimmed = value.trim()
  if (trimmed.length > max) fail(`${field} must be at most ${max} characters.`)
  return trimmed || undefined
}

function parseNote(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length > MAX_NOTE_LENGTH) {
    fail(`note must be text of at most ${MAX_NOTE_LENGTH} characters.`)
  }
  return value.trim() || undefined
}

/** Parses the shape of a log value. Whether it fits the habit's target is checked by the store. */
export function parseLogValue(value: unknown): LogValue {
  if (!isRecord(value)) fail('value must be an object.')
  const note = parseNote(value['note'])
  const effort = value['effort']
  if (effort !== undefined && effort !== null && effort !== 'FULL' && effort !== 'MINIMUM') {
    fail('effort must be FULL or MINIMUM.')
  }
  const base = ((): LogValue => {
    switch (value['type']) {
      case 'CHECK':
        if (typeof value['done'] !== 'boolean') fail('done must be true or false.')
        return { type: 'CHECK', done: value['done'] }
      case 'COUNT': {
        const count = value['count']
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > 999) {
          fail('count must be a whole number from 0 to 999.')
        }
        return { type: 'COUNT', count }
      }
      case 'TIME': {
        const time = value['time']
        if (typeof time !== 'string' || !isTimeOfDay(time)) fail('time must be HH:mm.')
        return { type: 'TIME', time }
      }
      case 'SCALE': {
        const level = value['level']
        if (level !== 1 && level !== 2 && level !== 3 && level !== 4 && level !== 5) {
          fail('level must be 1 to 5.')
        }
        return { type: 'SCALE', level }
      }
      default:
        fail('value.type is not a known log value type.')
    }
  })()
  if (note !== undefined) base.note = note
  // Full is the default and is not stored.
  if (effort === 'MINIMUM') base.effort = 'MINIMUM'
  return base
}

export function parseHabitLog(value: unknown): HabitLog {
  if (!isRecord(value)) fail('Log must be an object.')
  return {
    habitId: parseId(value['habitId'], 'habitId'),
    date: parseDate(value['date']),
    value: parseLogValue(value['value']),
  }
}

export function parseBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') fail(`${field} must be true or false.`)
  return value
}

/** Parses a partial preferences change: only known keys, each with the right type. */
export function parsePreferencesChange(value: unknown): Partial<Preferences> {
  if (!isRecord(value)) fail('Preferences must be an object.')
  const change: Partial<Preferences> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'showInMenuBar') change.showInMenuBar = parseBoolean(entry, key)
    else if (key === 'reminderEnabled') change.reminderEnabled = parseBoolean(entry, key)
    else if (key === 'missAlertEnabled') change.missAlertEnabled = parseBoolean(entry, key)
    else if (key === 'reminderTime') {
      if (typeof entry !== 'string' || !isTimeOfDay(entry)) fail('reminderTime must be HH:mm.')
      change.reminderTime = entry
    } else fail(`${key} is not a known preference.`)
  }
  return change
}

/**
 * Parses the Supabase project settings: an https URL (trailing slash dropped) and the anon key.
 * The anon key is public by design (row level security protects the data); the service key
 * must never be used here.
 */
export function parseSyncConfig(value: unknown): SyncConfig {
  if (!isRecord(value)) fail('Sync settings must be an object.')
  const url = typeof value['url'] === 'string' ? value['url'].trim().replace(/\/+$/, '') : ''
  let parsed: URL | null
  try {
    parsed = new URL(url)
  } catch {
    parsed = null
  }
  if (!parsed || parsed.protocol !== 'https:' || parsed.pathname !== '/' || url.length > 200) {
    fail('Project URL must look like https://your-project.supabase.co.')
  }
  const anonKey = typeof value['anonKey'] === 'string' ? value['anonKey'].trim() : ''
  if (anonKey.length < 20 || anonKey.length > 2000 || /\s/.test(anonKey)) {
    fail('Paste the anon (public) key from Supabase: Project Settings → API.')
  }
  return { url, anonKey }
}

/** Parses sign-in credentials: an email address and a password (not trimmed). */
export function parseCredentials(email: unknown, password: unknown): { email: string; password: string } {
  if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) || email.length > 254) {
    fail('Enter a valid email address.')
  }
  if (typeof password !== 'string' || password.length < 6 || password.length > 200) {
    fail('Password must be at least 6 characters.')
  }
  return { email: email.trim(), password }
}

/** An optional short text, e.g. the first-upload confirmation. */
export function parseOptionalText(value: unknown, field: string, max = 100): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > max) fail(`${field} must be a short text.`)
  return value
}

export function parseIdList(value: unknown): string[] {
  if (!Array.isArray(value)) fail('ids must be a list.')
  const ids = value.map((id) => parseId(id))
  if (new Set(ids).size !== ids.length) fail('ids must not repeat.')
  return ids
}

/** Parses a weekly review: a Monday and three answers (missing answers are empty, text is trimmed). */
export function parseWeeklyReview(value: unknown): WeeklyReview {
  if (!isRecord(value)) fail('Review must be an object.')
  const review: WeeklyReview = {
    weekStart: parseDate(value['weekStart'], 'weekStart'),
    committed: '',
    missedTwice: '',
    needsChange: '',
  }
  for (const { field } of REVIEW_QUESTIONS) {
    const answer = value[field]
    if (answer === undefined || answer === null) continue
    if (typeof answer !== 'string')
      fail(`${field} must be text of at most ${MAX_REVIEW_ANSWER_LENGTH} characters.`)
    review[field] = answer.trim()
  }
  const mode = value['mode']
  if (mode === 'RECOVERY') review.mode = 'RECOVERY'
  else if (mode !== undefined && mode !== null && mode !== 'STANDARD')
    fail('mode must be RECOVERY or STANDARD.')
  const problems = validateReview(review)
  if (problems.length > 0) fail(problems.join(' '))
  return review
}

/** The end-of-month decision about the focus habit, from the UI or MCP. */
export interface FocusDecisionInput {
  month: YearMonthText
  decision: FocusDecisionKind
  /** What changes. Required for Adjust. */
  note?: string
  /** Replace: the habit that becomes the new focus. */
  newHabitId?: string
  /** The day the decision is made (today); a Replace starts the new focus on it. */
  date: IsoDate
}

export function parseFocusDecisionInput(value: unknown): FocusDecisionInput {
  if (!isRecord(value)) fail('Decision must be an object.')
  if (!isYearMonthText(value['month'])) fail('month must be YYYY-MM.')
  if (!isFocusDecision(value['decision'])) fail('decision must be KEEP, ADJUST or REPLACE.')
  const input: FocusDecisionInput = {
    month: value['month'],
    decision: value['decision'],
    date: parseDate(value['date']),
  }
  const note = optionalText(value['note'], 'note', MAX_FOCUS_NOTE_LENGTH)
  if (note) input.note = note
  if (input.decision === 'ADJUST' && !note) fail('Say what changes when you adjust the focus habit.')
  if (input.decision === 'REPLACE') input.newHabitId = parseId(value['newHabitId'], 'newHabitId')
  return input
}

/** Fields the user edits on a goal. */
export type GoalInput = Omit<Goal, 'id'>

export function parseGoalInput(value: unknown): GoalInput {
  if (!isRecord(value)) fail('Goal must be an object.')
  const title = optionalText(value['title'], 'title', MAX_GOAL_TITLE_LENGTH)
  if (!title) fail('title is required.')
  if (!isGoalDifficulty(value['difficulty']))
    fail(`difficulty must be one of ${GOAL_DIFFICULTIES.join(', ')}.`)
  const year = value['year']
  if (typeof year !== 'number' || !Number.isInteger(year) || year < MIN_GOAL_YEAR || year > MAX_GOAL_YEAR) {
    fail(`year must be a whole number from ${MIN_GOAL_YEAR} to ${MAX_GOAL_YEAR}.`)
  }
  return {
    title,
    difficulty: value['difficulty'],
    why: optionalText(value['why'], 'why', MAX_GOAL_TEXT_LENGTH) ?? '',
    feeling: optionalText(value['feeling'], 'feeling', MAX_GOAL_TEXT_LENGTH) ?? '',
    year,
    funded: value['funded'] === undefined ? false : parseBoolean(value['funded'], 'funded'),
  }
}

/** Fields of a new if-then rule. */
export type GoalRuleInput = Omit<GoalRule, 'id' | 'goalId'>

export function parseGoalRuleInput(value: unknown): GoalRuleInput {
  if (!isRecord(value)) fail('Rule must be an object.')
  const ifText = optionalText(value['ifText'], 'ifText', MAX_RULE_TEXT_LENGTH)
  const thenText = optionalText(value['thenText'], 'thenText', MAX_RULE_TEXT_LENGTH)
  if (!ifText || !thenText) fail('A rule needs both "If…" and "then I will…".')
  const rule: GoalRuleInput = { ifText, thenText }
  const quarter = value['quarter']
  if (quarter !== undefined && quarter !== null) {
    if (!isQuarter(quarter)) fail('quarter must be 1, 2, 3 or 4.')
    rule.quarter = quarter
  }
  return rule
}

/** A new recovery period: when it starts (and maybe ends), a private note and each habit's mode. */
export interface RecoveryStartInput {
  startDate: IsoDate
  /** Last day of the period, included. Absent: open until habits are brought back. */
  endDate?: IsoDate
  note?: string
  /** The habits in recovery; habits left out carry on as usual. */
  habits: { habitId: string; mode: RecoveryMode }[]
}

export function parseRecoveryStart(value: unknown): RecoveryStartInput {
  if (!isRecord(value)) fail('Recovery must be an object.')
  const startDate = parseDate(value['startDate'], 'startDate')
  const input: RecoveryStartInput = { startDate, habits: [] }
  if (value['endDate'] !== undefined && value['endDate'] !== null) {
    input.endDate = parseDate(value['endDate'], 'endDate')
    if (input.endDate < startDate) fail('The end date must be on or after the start date.')
  }
  const note = optionalText(value['note'], 'note', MAX_RECOVERY_NOTE_LENGTH)
  if (note !== undefined) input.note = note
  const habits = value['habits']
  if (!Array.isArray(habits)) fail('habits must be a list.')
  for (const entry of habits) {
    if (!isRecord(entry)) fail('Each habit must be an object with habitId and mode.')
    const mode = entry['mode'] ?? 'PAUSED'
    if (!isRecoveryMode(mode)) fail(`mode must be one of ${RECOVERY_MODES.join(', ')}.`)
    input.habits.push({ habitId: parseId(entry['habitId'], 'habitId'), mode })
  }
  if (input.habits.length === 0) fail('Choose at least one habit to pause or keep at its minimum.')
  if (new Set(input.habits.map((habit) => habit.habitId)).size !== input.habits.length) {
    fail('A habit can only be listed once.')
  }
  return input
}

/** Bringing habits back from a recovery period. */
export interface RecoveryEndInput {
  periodId: string
  /** First day the habits count again. */
  resumeDate: IsoDate
  /** The habits that return; the others stay in recovery. */
  habitIds: string[]
  /** Returning habits that have a minimum version spend their first week at it. */
  minimumFirstWeek: boolean
}

export function parseRecoveryEnd(value: unknown): RecoveryEndInput {
  if (!isRecord(value)) fail('The end of a recovery must be an object.')
  const habitIds = parseIdList(value['habitIds'])
  if (habitIds.length === 0) fail('Choose at least one habit to bring back.')
  return {
    periodId: parseId(value['periodId'], 'periodId'),
    resumeDate: parseDate(value['resumeDate'], 'resumeDate'),
    habitIds,
    minimumFirstWeek:
      value['minimumFirstWeek'] === undefined
        ? false
        : parseBoolean(value['minimumFirstWeek'], 'minimumFirstWeek'),
  }
}

export function parseRecoveryMode(value: unknown): RecoveryMode {
  if (!isRecoveryMode(value)) fail(`mode must be one of ${RECOVERY_MODES.join(', ')}.`)
  return value
}

/** A recovery note: trimmed, at most MAX_RECOVERY_NOTE_LENGTH characters; empty means none. */
export function parseRecoveryNote(value: unknown): string | undefined {
  return optionalText(value, 'note', MAX_RECOVERY_NOTE_LENGTH)
}
