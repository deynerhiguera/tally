import { z } from 'zod'
import type { HabitInput } from '@shared/api/habit-repository'
import {
  InvalidInputError,
  parseDate,
  parseHabitInput,
  parseFocusDecisionInput,
  parseGoalInput,
  parseGoalRuleInput,
  parseLogValue,
  parseRecoveryEnd,
  parseRecoveryStart,
  parseWeeklyReview,
} from '@shared/api/parse'
import { addDays, logicalDateOf, weekStartOf, WEEKDAYS, type IsoDate } from '@shared/domain/date'
import {
  MAX_RECOVERY_NOTE_LENGTH,
  recoveryEndOf,
  recoveryModeOn,
  type RecoveryPeriod,
} from '@shared/domain/recovery'
import {
  isEmptyReview,
  MAX_REVIEW_ANSWER_LENGTH,
  summarizeWeek,
  type WeeklyReview,
} from '@shared/domain/review'
import {
  evaluateDay,
  indexLogs,
  isActiveOn,
  monthCountThrough,
  weekCountThrough,
  type DayStatus,
} from '@shared/domain/evaluate'
import {
  AREAS,
  goalOn,
  LOG_VALUE_TYPE,
  supportsMinimum,
  type Habit,
  type HabitLog,
  type LogValue,
} from '@shared/domain/habit'
import {
  FOCUS_DECISIONS,
  FOCUS_FIRST_DAYS,
  FOCUS_GOAL_DAYS,
  focusProgress,
  pendingFocusDecision,
} from '@shared/domain/focus'
import {
  defaultGoalYear,
  fundedCount,
  MAX_FUNDED_GOALS_PER_YEAR,
  quarterOf,
  type Goal,
  type GoalRule,
} from '@shared/domain/goal'
import { comebacks, missedTwiceRuns, missState, missUnit } from '@shared/domain/miss-twice'
import { bestStreak, currentStreak, effortBreakdown, streakUnit, successRate } from '@shared/domain/stats'
import { formatMinutesFromGoal, minutesFromGoal } from '@shared/domain/time'
import type { HabitStore } from '@shared/store/habit-store'
import type { DataSourceName, WithStore } from './store-access'

/** One MCP tool: its schema, how Claude should treat it, and what it does. */
export interface TallyTool {
  name: string
  title: string
  description: string
  inputSchema: z.ZodRawShape
  /** True when the tool only reads data. */
  readOnly: boolean
  run(args: Record<string, unknown>): Promise<unknown>
}

const dateArg = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe('YYYY-MM-DD. Defaults to the current habit day (before 04:00 counts as the previous day).')
const habitArg = z
  .string()
  .min(1)
  .describe('Habit id, or its name (case-insensitive; a unique part of the name also works).')

const targetSchema = z
  .discriminatedUnion('type', [
    z.object({ type: z.literal('DAILY_CHECK') }),
    z.object({ type: z.literal('DAILY_LIMIT'), max: z.number().int().min(0) }),
    z.object({ type: z.literal('WEEKLY_LIMIT'), max: z.number().int().min(0) }),
    z.object({ type: z.literal('WEEKLY_GOAL'), min: z.number().int().min(1) }),
    z.object({ type: z.literal('MONTHLY_GOAL'), min: z.number().int().min(1) }),
    z.object({
      type: z.literal('TARGET_TIME'),
      goal: z.string().describe('HH:mm, success at or before it'),
      goalByDay: z
        .record(z.enum(WEEKDAYS), z.string())
        .optional()
        .describe('Different goal on some weekdays'),
    }),
    z.object({
      type: z.literal('DAILY_SCALE'),
      rule: z
        .object({ op: z.enum(['lte', 'gte']), value: z.number().int().min(1).max(5) })
        .optional()
        .describe('Good day when the level is ≤ or ≥ value. Without a rule the habit only tracks a trend.'),
    }),
  ])
  .describe('What the habit measures. The target type cannot change after the habit is created.')

const habitFields = {
  kind: z
    .enum(['BUILD', 'BREAK'])
    .describe('BUILD: something to do. BREAK: something to keep inside a limit.'),
  activeDays: z
    .array(z.enum(WEEKDAYS))
    .nullable()
    .describe('Weekdays the habit applies to. null or all seven days means every day.'),
  description: z
    .string()
    .max(1000)
    .nullable()
    .describe('Free text shown on the habit page. null removes it.'),
  area: z.enum(AREAS).nullable().describe('Life area used to group habits. null removes it.'),
  minimumVersion: z
    .string()
    .max(80)
    .nullable()
    .describe(
      'Smallest version that still counts, e.g. "10 minutes" or "1 page". Only daily checks, weekly goals and monthly goals. null removes it.',
    ),
  reward: z.string().max(200).nullable().describe('"Earn it" reward for the habit. null removes it.'),
}

const STATUS_TEXT: Record<DayStatus, string> = {
  success: 'success',
  fail: 'fail',
  pending: 'pending (still open)',
  partial:
    'partial period: below the goal but not scored (the habit started or was archived mid-period, or had recovery days)',
  paused: 'paused for recovery (neutral: not a miss, not counted)',
  rest: 'at its minimum version for recovery and not done (optional: never a miss)',
  tracked: 'logged (trend only)',
  untracked: 'not logged (trend only)',
  inactive: 'not active that day',
  future: 'future',
}

/** Finds a habit by id, exact name, or a unique part of its name. Prefers habits that aren't archived. */
export function resolveHabit(habits: readonly Habit[], query: string): Habit {
  const byId = habits.find((habit) => habit.id === query)
  if (byId) return byId
  const needle = query.trim().toLowerCase()
  const pick = (matches: Habit[]): Habit | undefined => {
    const live = matches.filter((habit) => habit.archivedDate === undefined)
    if (live.length === 1) return live[0]
    if (live.length === 0 && matches.length === 1) return matches[0]
    return undefined
  }
  const exact = habits.filter((habit) => habit.name.toLowerCase() === needle)
  const partial = habits.filter((habit) => habit.name.toLowerCase().includes(needle))
  const found = pick(exact) ?? pick(partial)
  if (found) return found
  if (partial.length === 0) {
    throw new InvalidInputError(`No habit matches "${query}". Use tally_list_habits to see the names.`)
  }
  const names = partial.map((habit) => `"${habit.name}" (${habit.id})`).join(', ')
  throw new InvalidInputError(`"${query}" matches several habits: ${names}. Use the id.`)
}

function describeTarget(habit: Habit): string {
  const target = habit.target
  switch (target.type) {
    case 'DAILY_CHECK':
      return 'daily check'
    case 'DAILY_LIMIT':
      return `at most ${target.max} per day`
    case 'WEEKLY_LIMIT':
      return `at most ${target.max} per week`
    case 'WEEKLY_GOAL':
      return `at least ${target.min} per week`
    case 'MONTHLY_GOAL':
      return `at least ${target.min} per month`
    case 'TARGET_TIME':
      return `by ${target.goal}${target.goalByDay ? ` (per day: ${JSON.stringify(target.goalByDay)})` : ''}`
    case 'DAILY_SCALE':
      return target.rule
        ? `scale 1–5, good if ${target.rule.op === 'lte' ? '≤' : '≥'} ${target.rule.value}`
        : 'scale 1–5'
  }
}

function summarizeHabit(habit: Habit, current?: IsoDate) {
  const recoveryToday = current === undefined ? null : recoveryModeOn(habit, current)
  return {
    id: habit.id,
    name: habit.name,
    kind: habit.kind,
    target: habit.target,
    targetText: describeTarget(habit),
    logValue: LOG_VALUE_TYPE[habit.target.type],
    startDate: habit.startDate,
    ...(habit.archivedDate !== undefined && { archivedDate: habit.archivedDate }),
    ...(habit.activeDays !== undefined && { activeDays: habit.activeDays }),
    ...(habit.area !== undefined && { area: habit.area }),
    ...(habit.description !== undefined && { description: habit.description }),
    ...(habit.minimumVersion !== undefined && { minimumVersion: habit.minimumVersion }),
    ...(habit.reward !== undefined && { reward: habit.reward }),
    ...(habit.goalId !== undefined && { goalId: habit.goalId }),
    ...(recoveryToday !== null && { recoveryToday }),
  }
}

/** A recovery period with habit names, as the recovery tools return it. */
function describeRecovery(period: RecoveryPeriod, habits: readonly Habit[], current: IsoDate) {
  const end = recoveryEndOf(period)
  const name = (id: string) => habits.find((habit) => habit.id === id)?.name ?? id
  return {
    id: period.id,
    startDate: period.startDate,
    ...(end !== undefined && { endDate: end }),
    open: end === undefined || end >= current,
    ...(period.note !== undefined && { note: period.note }),
    habits: period.spans.map((span) => ({
      habitId: span.habitId,
      habit: name(span.habitId),
      mode: span.mode,
      startDate: span.startDate,
      ...(span.endDate !== undefined && { endDate: span.endDate }),
    })),
  }
}

/** Progress text for a day, like "2 of 3 this week" or "12 min late". */
function progressOn(habit: Habit, logs: ReturnType<typeof indexLogs>, date: IsoDate): string | undefined {
  const target = habit.target
  const value = logs.get(date)
  switch (target.type) {
    case 'DAILY_LIMIT':
      return `${value?.type === 'COUNT' ? value.count : 0} of ${target.max} today`
    case 'WEEKLY_LIMIT':
      return `${weekCountThrough(logs, date)} of ${target.max} this week`
    case 'WEEKLY_GOAL':
      return `${weekCountThrough(logs, date)} of ${target.min} this week`
    case 'MONTHLY_GOAL':
      return `${monthCountThrough(logs, date)} of ${target.min} this month`
    case 'TARGET_TIME':
      return value?.type === 'TIME'
        ? formatMinutesFromGoal(minutesFromGoal(value.time, goalOn(target, date)))
        : undefined
    default:
      return undefined
  }
}

/** Turns the friendly log arguments into a log value for this habit's target type. */
function logValueFor(habit: Habit, args: Record<string, unknown>): LogValue {
  const type = LOG_VALUE_TYPE[habit.target.type]
  const field = { CHECK: 'done', COUNT: 'count', TIME: 'time', SCALE: 'level' }[type]
  const given = args[field] ?? (type === 'CHECK' ? true : undefined)
  if (given === undefined) {
    throw new InvalidInputError(`"${habit.name}" is ${describeTarget(habit)}: pass "${field}".`)
  }
  const effort = args['effort'] === 'minimum' ? 'MINIMUM' : undefined
  if (effort && !supportsMinimum(habit.target.type)) {
    throw new InvalidInputError(
      `"${habit.name}" is ${describeTarget(habit)}: only daily checks, weekly goals and monthly goals can be logged as minimum.`,
    )
  }
  return parseLogValue({ type, [field]: given, note: args['note'], effort })
}

function habitInputFrom(habit: Habit): HabitInput {
  return {
    name: habit.name,
    kind: habit.kind,
    target: habit.target,
    startDate: habit.startDate,
    ...(habit.activeDays !== undefined && { activeDays: habit.activeDays }),
    ...(habit.description !== undefined && { description: habit.description }),
    ...(habit.area !== undefined && { area: habit.area }),
    ...(habit.minimumVersion !== undefined && { minimumVersion: habit.minimumVersion }),
    ...(habit.reward !== undefined && { reward: habit.reward }),
    ...(habit.goalId !== undefined && { goalId: habit.goalId }),
  }
}

/** Finds a goal by id, exact title or a unique part of its title. */
export function resolveGoal(goals: readonly Goal[], query: string): Goal {
  const byId = goals.find((goal) => goal.id === query)
  if (byId) return byId
  const needle = query.trim().toLowerCase()
  const exact = goals.filter((goal) => goal.title.toLowerCase() === needle)
  const partial = goals.filter((goal) => goal.title.toLowerCase().includes(needle))
  const found = exact.length === 1 ? exact[0] : partial.length === 1 ? partial[0] : undefined
  if (found) return found
  if (partial.length === 0) {
    throw new InvalidInputError(`No goal matches "${query}". Use tally_list_goals to see the titles.`)
  }
  const titles = partial.map((goal) => `"${goal.title}" ${goal.year} (${goal.id})`).join(', ')
  throw new InvalidInputError(`"${query}" matches several goals: ${titles}. Use the id.`)
}

/** A rule as the tools show it: its goal is already the context. */
const ruleSummary = (rule: GoalRule) => ({
  id: rule.id,
  if: rule.ifText,
  then: rule.thenText,
  ...(rule.quarter !== undefined && { quarter: rule.quarter }),
})

const DIFFICULTY_ARG = z.enum(['easy', 'hard', 'impossible'])
const goalFields = {
  title: z.string().min(1).max(120),
  difficulty: DIFFICULTY_ARG.describe('easy, hard or impossible.'),
  why: z.string().max(1000).describe('Why the goal matters.'),
  feeling: z.string().max(1000).describe('How it will feel to reach it.'),
  year: z.number().int().min(2000).max(2100),
  funded: z
    .boolean()
    .describe('Funded goals are the ones worked on this year: at most 5 per year. Unfunded = off the table.'),
}

/** A saved review with the stats of its week, as the Review screen shows them. */
function withWeekStats(review: WeeklyReview, habits: Habit[], logs: HabitLog[], today: IsoDate) {
  return {
    ...review,
    weekEnd: addDays(review.weekStart, 6),
    stats: summarizeWeek(habits, logs, review.weekStart, today).map((week) => ({
      habit: week.habit.name,
      unit: week.unit,
      successes: week.successes,
      scored: week.scored,
      ...(week.weekTotal !== undefined && { weekTotal: week.weekTotal }),
      ...(week.efforts !== undefined && { fullVsMinimum: week.efforts }),
      missedTwice: week.missedTwice,
      comebacks: week.comebacks,
    })),
  }
}

/** Errors go back to Claude as a tool error with the message, never as a crash. */
export async function toToolResult(tool: TallyTool, args: Record<string, unknown>) {
  try {
    const result = await tool.run(args)
    return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { content: [{ type: 'text' as const, text: message }], isError: true }
  }
}

/** The tools the Tally MCP server offers. `withStore` opens the right database for each call. */
export function createTallyTools(withStore: WithStore, now: () => Date = () => new Date()): TallyTool[] {
  const today = () => logicalDateOf(now())
  const dateOr = (value: unknown) => (value === undefined ? today() : parseDate(value))
  const read = <T>(fn: (store: HabitStore, source: DataSourceName) => Promise<T>) =>
    withStore(async (store, source) => ({ dataSource: source, ...(await fn(store, source)) }))
  const find = async (store: HabitStore, query: unknown) =>
    resolveHabit(await store.listHabits(), String(query))

  return [
    {
      name: 'tally_get_day',
      title: 'Habits for a day',
      description:
        "Every habit active on a day (today by default) with its status, what was logged, and progress such as '2 of 3 this week'. Use it to answer 'how am I doing today' or before logging.",
      inputSchema: { date: dateArg.optional() },
      readOnly: true,
      run: (args) =>
        read(async (store) => {
          const date = dateOr(args['date'])
          const current = today()
          const logs = await store.listLogsInRange(addDays(date, -31), date)
          const habits = (await store.listHabits())
            .filter((habit) => isActiveOn(habit, date))
            .map((habit) => {
              const index = indexLogs(logs.filter((log) => log.habitId === habit.id))
              const status = evaluateDay(habit, index, date, current)
              const value = index.get(date)
              const progress = progressOn(habit, index, date)
              return {
                id: habit.id,
                name: habit.name,
                ...(habit.area !== undefined && { area: habit.area }),
                kind: habit.kind,
                targetText: describeTarget(habit),
                ...(habit.minimumVersion !== undefined && { minimumVersion: habit.minimumVersion }),
                status: STATUS_TEXT[status],
                ...(value !== undefined && { logged: value }),
                ...(progress !== undefined && { progress }),
              }
            })
          const count = (status: string) => habits.filter((habit) => habit.status === status).length
          return {
            date,
            isToday: date === current,
            summary: { success: count('success'), fail: count('fail'), pending: count(STATUS_TEXT.pending) },
            habits,
          }
        }),
    },
    {
      name: 'tally_list_habits',
      title: 'List habits',
      description:
        'All habits in display order with their target, schedule, area, description and minimum version.',
      inputSchema: {
        includeArchived: z.boolean().optional().describe('Also list archived habits. Default false.'),
      },
      readOnly: true,
      run: (args) =>
        read(async (store) => ({
          habits: (await store.listHabits())
            .filter((habit) => args['includeArchived'] === true || habit.archivedDate === undefined)
            .map((habit) => summarizeHabit(habit, today())),
        })),
    },
    {
      name: 'tally_get_habit_stats',
      title: 'Habit stats',
      description:
        'Streaks, success rates (last 30 days and all time) and recent logs for one habit. Weekly goals count weeks, monthly goals months, other habits days.',
      inputSchema: {
        habit: habitArg,
        days: z
          .number()
          .int()
          .min(1)
          .max(366)
          .optional()
          .describe('How many recent days of logs to include. Default 14.'),
      },
      readOnly: true,
      run: (args) =>
        read(async (store) => {
          const habit = await find(store, args['habit'])
          const current = today()
          const end =
            habit.archivedDate !== undefined && habit.archivedDate <= current
              ? addDays(habit.archivedDate, -1)
              : current
          const logs = await store.listLogsForHabit(habit.id)
          const index = indexLogs(logs)
          const days = typeof args['days'] === 'number' ? args['days'] : 14
          const since = addDays(end, -(days - 1))
          return {
            habit: summarizeHabit(habit, today()),
            unit: streakUnit(habit),
            currentStreak: currentStreak(habit, index, current),
            bestStreak: bestStreak(habit, index, current),
            last30Days: successRate(habit, index, addDays(end, -29), end, current),
            allTime: successRate(habit, index, habit.startDate, end, current),
            ...(supportsMinimum(habit.target.type) && {
              fullVsMinimumLast30Days: effortBreakdown(index, addDays(end, -29), end),
            }),
            recentLogs: logs.filter((log) => log.date >= since).map(({ date, value }) => ({ date, value })),
          }
        }),
    },
    {
      name: 'tally_get_logs',
      title: 'Logs in a date range',
      description:
        'Every log from one date to another (inclusive), optionally for one habit only. At most 366 days.',
      inputSchema: { from: dateArg, to: dateArg, habit: habitArg.optional() },
      readOnly: true,
      run: (args) =>
        read(async (store) => {
          const from = parseDate(args['from'], 'from')
          const to = parseDate(args['to'], 'to')
          if (from > to) throw new InvalidInputError('from must be on or before to.')
          if (addDays(from, 365) < to) throw new InvalidInputError('Ask for at most 366 days at a time.')
          const habits = await store.listHabits()
          const only = args['habit'] === undefined ? undefined : resolveHabit(habits, String(args['habit']))
          const names = new Map(habits.map((habit) => [habit.id, habit.name]))
          const logs: HabitLog[] = (await store.listLogsInRange(from, to)).filter(
            (log) => only === undefined || log.habitId === only.id,
          )
          return { from, to, logs: logs.map((log) => ({ ...log, habit: names.get(log.habitId) })) }
        }),
    },
    {
      name: 'tally_get_missed_twice',
      title: 'Never miss twice',
      description:
        "Habits missed two or more times in a row (days; weeks for weekly goals and weekly limits, months for monthly goals) in a date range, the last 30 days by default. Also gives each habit's comebacks in the range (done right after a single miss) and which habits need attention today: missed once, missed twice, or a weekly goal behind pace from Thursday on. Archived habits are left out.",
      inputSchema: {
        from: dateArg.optional().describe('YYYY-MM-DD. Default: 29 days before `to`.'),
        to: dateArg.optional().describe('YYYY-MM-DD. Default: today.'),
      },
      readOnly: true,
      run: (args) =>
        read(async (store) => {
          const current = today()
          const to = args['to'] === undefined ? current : parseDate(args['to'], 'to')
          const from = args['from'] === undefined ? addDays(to, -29) : parseDate(args['from'], 'from')
          if (from > to) throw new InvalidInputError('from must be on or before to.')
          if (addDays(from, 365) < to) throw new InvalidInputError('Ask for at most 366 days at a time.')
          const scored = (await store.listHabits()).filter(
            (habit) =>
              habit.archivedDate === undefined &&
              habit.startDate <= to &&
              !(habit.target.type === 'DAILY_SCALE' && !habit.target.rule),
          )
          const results = []
          for (const habit of scored) {
            const index = indexLogs(await store.listLogsForHabit(habit.id))
            results.push({
              habit,
              runs: missedTwiceRuns(habit, index, from, to, current),
              comebacks: comebacks(habit, index, from, to, current),
              state: missState(habit, index, current),
            })
          }
          return {
            from,
            to,
            missedTwice: results
              .filter((result) => result.runs.length > 0)
              .map(({ habit, runs, comebacks }) => ({
                habit: habit.name,
                id: habit.id,
                unit: missUnit(habit),
                runs: runs.map(({ start, end, misses }) => ({ start, end, misses })),
                comebacks,
              })),
            comebacks: results.map(({ habit, comebacks }) => ({
              habit: habit.name,
              unit: missUnit(habit),
              count: comebacks,
            })),
            needsAttentionToday: results
              .filter((result) => result.state !== 'ok')
              .map(({ habit, state }) => ({ habit: habit.name, state })),
          }
        }),
    },
    {
      name: 'tally_log',
      title: 'Log a habit',
      description:
        "Logs a habit for a day (today by default), replacing what was logged that day. Pass the field that matches the habit: done (daily check, default true), count (limits and goals: the day's total, not an increment), time (HH:mm, target time; before 04:00 belongs to the previous day), level (1–5, scale). A note is optional. effort 'minimum' records that only the habit's minimum version was done (daily checks, weekly and monthly goals); it still counts as done. Default 'full'.",
      inputSchema: {
        habit: habitArg,
        date: dateArg.optional(),
        done: z.boolean().optional(),
        count: z.number().int().min(0).max(999).optional(),
        time: z.string().optional().describe('HH:mm'),
        level: z.number().int().min(1).max(5).optional(),
        note: z.string().max(500).optional(),
        effort: z
          .enum(['full', 'minimum'])
          .optional()
          .describe('full (default) or minimum: only the minimum version was done. Both count as done.'),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const habit = await find(store, args['habit'])
          const date = dateOr(args['date'])
          if (date > today()) throw new InvalidInputError('You can only log today or past days.')
          if (!isActiveOn(habit, date)) {
            throw new InvalidInputError(
              `"${habit.name}" is not active on ${date} (start date, archive or schedule).`,
            )
          }
          const value = logValueFor(habit, args)
          await store.setLog({ habitId: habit.id, date, value })
          const index = indexLogs(await store.listLogsForHabit(habit.id))
          const progress = progressOn(habit, index, date)
          return {
            dataSource: source,
            habit: habit.name,
            date,
            logged: value,
            status: STATUS_TEXT[evaluateDay(habit, index, date, today())],
            ...(progress !== undefined && { progress }),
          }
        }),
    },
    {
      name: 'tally_clear_log',
      title: 'Clear a log',
      description: 'Removes what was logged for a habit on a day (today by default), with its note.',
      inputSchema: { habit: habitArg, date: dateArg.optional() },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const habit = await find(store, args['habit'])
          const date = dateOr(args['date'])
          await store.clearLog(habit.id, date)
          return { dataSource: source, habit: habit.name, date, cleared: true }
        }),
    },
    {
      name: 'tally_create_habit',
      title: 'Create a habit',
      description:
        'Creates a habit. Pick the target carefully: its type cannot change later (archive and create a new habit instead).',
      inputSchema: {
        name: z.string().min(1).max(80),
        target: targetSchema,
        startDate: dateArg.optional(),
        kind: habitFields.kind
          .optional()
          .describe('Defaults to BREAK for limits and BUILD for everything else.'),
        activeDays: habitFields.activeDays.optional(),
        description: habitFields.description.optional(),
        area: habitFields.area.optional(),
        minimumVersion: habitFields.minimumVersion.optional(),
        reward: habitFields.reward.optional(),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const target = args['target'] as { type?: string } | undefined
          const kind = args['kind'] ?? (target?.type?.endsWith('_LIMIT') ? 'BREAK' : 'BUILD')
          const input = parseHabitInput({ ...args, kind, startDate: args['startDate'] ?? today() })
          return { dataSource: source, created: summarizeHabit(await store.createHabit(input)) }
        }),
    },
    {
      name: 'tally_update_habit',
      title: 'Edit a habit',
      description:
        'Changes some fields of a habit; fields left out keep their value. The target can be edited (e.g. a new limit) but not its type. Changing a target re-scores past days too.',
      inputSchema: {
        habit: habitArg,
        name: z.string().min(1).max(80).optional(),
        target: targetSchema.optional(),
        startDate: dateArg.optional(),
        kind: habitFields.kind.optional(),
        activeDays: habitFields.activeDays.optional(),
        description: habitFields.description.optional(),
        area: habitFields.area.optional(),
        minimumVersion: habitFields.minimumVersion.optional(),
        reward: habitFields.reward.optional(),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const habit = await find(store, args['habit'])
          const changes = Object.fromEntries(
            [
              'name',
              'target',
              'startDate',
              'kind',
              'activeDays',
              'description',
              'area',
              'minimumVersion',
              'reward',
            ].flatMap((key) => (args[key] === undefined ? [] : [[key, args[key]]])),
          )
          const input = parseHabitInput({ ...habitInputFrom(habit), ...changes })
          return { dataSource: source, updated: summarizeHabit(await store.updateHabit(habit.id, input)) }
        }),
    },
    {
      name: 'tally_save_review',
      title: 'Save a weekly review',
      description:
        "Saves the Sunday review of a week: answers to 'What did I commit to?' (committed), 'What did I miss twice?' (missedTwice) and 'What needs to change?' (needsChange). Any date picks its Monday–Sunday week (this week by default). Answers left out keep their saved value; an empty string clears one. A review with no answers left is deleted.",
      inputSchema: {
        week: dateArg.optional().describe('Any date in the week. Default: this week.'),
        committed: z.string().max(MAX_REVIEW_ANSWER_LENGTH).optional(),
        missedTwice: z.string().max(MAX_REVIEW_ANSWER_LENGTH).optional(),
        needsChange: z.string().max(MAX_REVIEW_ANSWER_LENGTH).optional(),
        mode: z
          .enum(['RECOVERY', 'STANDARD'])
          .optional()
          .describe(
            "RECOVERY asks instead: 'How am I?' (committed), 'What is my one non-negotiable?' (missedTwice), 'What do I need?' (needsChange). Default: the saved review's mode.",
          ),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const weekStart = weekStartOf(dateOr(args['week']))
          if (weekStart > weekStartOf(today()))
            throw new InvalidInputError('You can only review this week or past weeks.')
          const saved = (await store.listReviews()).find((review) => review.weekStart === weekStart)
          const changes = Object.fromEntries(
            ['committed', 'missedTwice', 'needsChange', 'mode'].flatMap((key) =>
              args[key] === undefined ? [] : [[key, args[key]]],
            ),
          )
          const review = parseWeeklyReview({ ...saved, weekStart, ...changes })
          await store.saveReview(review)
          return isEmptyReview(review)
            ? { dataSource: source, weekStart, deleted: true }
            : { dataSource: source, saved: review }
        }),
    },
    {
      name: 'tally_list_recoveries',
      title: 'Recovery periods',
      description:
        "Recovery periods (injury or illness), newest first: start, end (absent while any habit is still in recovery), the private note, and each habit's mode: PAUSED (neutral days: no streak change, left out of rates and missed twice) or MINIMUM (only the minimum version, optional: not logging is never a miss). Stats tools already take them into account.",
      inputSchema: {},
      readOnly: true,
      run: () =>
        read(async (store) => {
          const habits = await store.listHabits()
          const current = today()
          return {
            recoveries: (await store.listRecoveries()).map((p) => describeRecovery(p, habits, current)),
          }
        }),
    },
    {
      name: 'tally_start_recovery',
      title: 'Start a recovery period',
      description:
        'Starts a recovery period for injury or illness. Each listed habit is PAUSED (default) or kept at its MINIMUM version (only habits that have one; ask the user to write one first otherwise). The start can be in the past; without an end date the habits stay in recovery until tally_end_recovery brings them back. Refused when it overlaps another period or for archived habits.',
      inputSchema: {
        startDate: dateArg.optional().describe('First day of recovery. Default: today.'),
        endDate: dateArg.optional().describe('Last day of recovery, included. Omit to end it later.'),
        note: z
          .string()
          .max(MAX_RECOVERY_NOTE_LENGTH)
          .optional()
          .describe('Private note, e.g. what happened.'),
        habits: z
          .array(z.object({ habit: habitArg, mode: z.enum(['PAUSED', 'MINIMUM']).optional() }))
          .min(1)
          .describe('The habits in recovery, each with its mode (PAUSED by default).'),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const listed = Array.isArray(args['habits'])
            ? (args['habits'] as { habit: unknown; mode?: unknown }[])
            : []
          const habits = []
          for (const item of listed) {
            const habit = await find(store, item.habit)
            habits.push({ habitId: habit.id, ...(item.mode !== undefined && { mode: item.mode }) })
          }
          const period = await store.startRecovery(
            parseRecoveryStart({
              startDate: dateOr(args['startDate']),
              endDate: args['endDate'],
              note: args['note'],
              habits,
            }),
          )
          return { dataSource: source, started: describeRecovery(period, await store.listHabits(), today()) }
        }),
    },
    {
      name: 'tally_end_recovery',
      title: 'Bring habits back from recovery',
      description:
        'Brings the chosen habits back from the open recovery period (or the one given): they count again from resumeDate (today by default). Only bring back the habits the user says yes to; the others stay in recovery. minimumFirstWeek keeps the returning habits that have a minimum version at it for their first 7 days.',
      inputSchema: {
        habits: z.array(habitArg).min(1).describe('The habits that come back.'),
        resumeDate: dateArg.optional().describe('First day they count again. Default: today.'),
        minimumFirstWeek: z
          .boolean()
          .optional()
          .describe('A first week at the minimum version. Default false.'),
        periodId: z.string().min(1).optional().describe('Default: the open recovery period.'),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const current = today()
          const periods = await store.listRecoveries()
          const period =
            args['periodId'] === undefined
              ? periods.find((p) => {
                  const end = recoveryEndOf(p)
                  return end === undefined || end >= current
                })
              : periods.find((p) => p.id === args['periodId'])
          if (!period)
            throw new InvalidInputError('There is no open recovery period. Pass periodId to pick one.')
          const habitIds = []
          for (const query of Array.isArray(args['habits']) ? args['habits'] : []) {
            habitIds.push((await find(store, query)).id)
          }
          const after = await store.endRecovery(
            parseRecoveryEnd({
              periodId: period.id,
              resumeDate: dateOr(args['resumeDate']),
              habitIds,
              minimumFirstWeek: args['minimumFirstWeek'] === true,
            }),
          )
          return { dataSource: source, recovery: describeRecovery(after, await store.listHabits(), current) }
        }),
    },
    {
      name: 'tally_get_reviews',
      title: 'Weekly reviews',
      description:
        "Saved weekly reviews, newest first, each with that week's stats per habit (result, full vs minimum, missed twice, comebacks). missedTwice is this-week (a run of misses touching the week), still-open (a run from before the week that nothing in it has broken yet, as Today shows it) or null. Optionally only weeks from one date to another.",
      inputSchema: {
        from: dateArg.optional().describe('Only weeks that end on or after this date.'),
        to: dateArg.optional().describe('Only weeks that start on or before this date.'),
        limit: z.number().int().min(1).max(52).optional().describe('At most this many reviews. Default 8.'),
      },
      readOnly: true,
      run: (args) =>
        read(async (store) => {
          const from = args['from'] === undefined ? undefined : parseDate(args['from'], 'from')
          const to = args['to'] === undefined ? undefined : parseDate(args['to'], 'to')
          const limit = typeof args['limit'] === 'number' ? args['limit'] : 8
          const reviews = (await store.listReviews())
            .filter(
              (review) =>
                (from === undefined || addDays(review.weekStart, 6) >= from) &&
                (to === undefined || review.weekStart <= to),
            )
            .slice(0, limit)
          const habits = await store.listHabits()
          const first = habits.map((habit) => habit.startDate).sort()[0]
          const logs = first === undefined ? [] : await store.listLogsInRange(first, today())
          return { reviews: reviews.map((review) => withWeekStats(review, habits, logs, today())) }
        }),
    },
    {
      name: 'tally_get_focus',
      title: 'Focus habit',
      description:
        'The focus habit of the month: its progress (day number, days done in the first 30, days done toward the 66-day goal; Minimum logs count as done), its reward, whether a Keep / Adjust / Replace decision is due, and the history of focus habits and decisions.',
      inputSchema: {},
      readOnly: true,
      run: () =>
        read(async (store) => {
          const state = await store.getFocus()
          const current = today()
          const habits = await store.listHabits()
          const name = (id: string | undefined) => habits.find((habit) => habit.id === id)?.name ?? null
          const focusHabit = habits.find((habit) => habit.id === state.current?.habitId)
          let focus = null
          if (state.current && focusHabit) {
            const index = indexLogs(await store.listLogsForHabit(focusHabit.id))
            const progress = focusProgress(focusHabit, index, state.current, current)
            focus = {
              habit: focusHabit.name,
              startDate: state.current.startDate,
              day: progress.day,
              doneInFirst30Days: progress.doneFirstDays,
              firstDays: FOCUS_FIRST_DAYS,
              doneDays: progress.doneDays,
              goalDays: FOCUS_GOAL_DAYS,
              ...(focusHabit.reward !== undefined && { reward: focusHabit.reward }),
            }
          }
          const periods = new Map(state.periods.map((period) => [period.id, period]))
          return {
            current: focus,
            decisionDueFor: state.current
              ? pendingFocusDecision(state.current, state.decisions, current)
              : null,
            history: state.periods.map((period) => ({
              habit: name(period.habitId),
              startDate: period.startDate,
              ...(period.endDate !== undefined && { endedOn: period.endDate }),
            })),
            decisions: state.decisions.map(({ focusId, ...decision }) => ({
              habit: name(periods.get(focusId)?.habitId),
              ...decision,
            })),
          }
        }),
    },
    {
      name: 'tally_set_focus',
      title: 'Set the focus habit',
      description:
        'Makes a habit the focus habit from a start date (today by default). Only one focus habit at a time: the current one ends that day. A start on or before the current focus start replaces it as a correction (its decisions are dropped).',
      inputSchema: { habit: habitArg, startDate: dateArg.optional() },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const habit = await find(store, args['habit'])
          const startDate = dateOr(args['startDate'])
          if (startDate > today()) throw new InvalidInputError('The focus can start today at the latest.')
          await store.setFocus(habit.id, startDate)
          return { dataSource: source, focus: { habit: habit.name, startDate } }
        }),
    },
    {
      name: 'tally_decide_focus',
      title: 'Decide on the focus habit',
      description:
        'Saves the end-of-month decision for the focus habit: keep it, adjust it (note required: what changes), or replace it (newHabit required; it becomes the focus from today). The month defaults to the one whose decision is due (see tally_get_focus).',
      inputSchema: {
        decision: z.enum(['keep', 'adjust', 'replace']),
        note: z.string().max(500).optional(),
        newHabit: habitArg.optional().describe('Replace only: the next focus habit.'),
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional()
          .describe('YYYY-MM. Default: the month whose decision is due.'),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const current = today()
          const state = await store.getFocus()
          const due = state.current ? pendingFocusDecision(state.current, state.decisions, current) : null
          const month = args['month'] ?? due
          if (month === null) {
            throw new InvalidInputError('No focus decision is due. Pass month to decide on a month anyway.')
          }
          const decision = String(args['decision']).toUpperCase()
          const input = parseFocusDecisionInput({
            month,
            decision: FOCUS_DECISIONS.find((d) => d === decision),
            note: args['note'],
            date: current,
            ...(args['newHabit'] !== undefined && { newHabitId: (await find(store, args['newHabit'])).id }),
          })
          await store.decideFocus(input)
          const next = (await store.getFocus()).current
          return {
            dataSource: source,
            decided: {
              month: input.month,
              decision: input.decision,
              ...(input.note && { note: input.note }),
            },
            focusHabit: (await store.listHabits()).find((habit) => habit.id === next?.habitId)?.name ?? null,
          }
        }),
    },
    {
      name: 'tally_list_goals',
      title: 'Goal cards',
      description:
        'The goals of a year (by default next year in December, this year otherwise): title, difficulty, why, feeling, funded or not (at most 5 funded per year), linked habits with their current streak, and the if-then rules with their quarter.',
      inputSchema: { year: goalFields.year.optional() },
      readOnly: true,
      run: (args) =>
        read(async (store) => {
          const current = today()
          const year = (args['year'] as number | undefined) ?? defaultGoalYear(current)
          const { goals, rules } = await store.listGoals()
          const habits = await store.listHabits()
          const logsOf = new Map<string, HabitLog[]>()
          for (const habit of habits) {
            if (habit.goalId !== undefined) logsOf.set(habit.id, await store.listLogsForHabit(habit.id))
          }
          return {
            year,
            funded: `${fundedCount(goals, year)} of ${MAX_FUNDED_GOALS_PER_YEAR}`,
            goals: goals
              .filter((goal) => goal.year === year)
              .map((goal) => ({
                ...goal,
                habits: habits
                  .filter((habit) => habit.goalId === goal.id)
                  .map((habit) => {
                    const index = indexLogs(logsOf.get(habit.id) ?? [])
                    return {
                      name: habit.name,
                      ...(habit.archivedDate !== undefined
                        ? { archived: true }
                        : { currentStreak: currentStreak(habit, index, current), unit: streakUnit(habit) }),
                    }
                  }),
                rules: rules.filter((rule) => rule.goalId === goal.id).map(ruleSummary),
              })),
          }
        }),
    },
    {
      name: 'tally_create_goal',
      title: 'Create a goal',
      description:
        'Creates a yearly goal card. A 6th funded goal in the same year is refused: unfund one first, or create it unfunded.',
      inputSchema: {
        ...goalFields,
        why: goalFields.why.optional(),
        feeling: goalFields.feeling.optional(),
        year: goalFields.year.optional().describe('Default: next year in December, this year otherwise.'),
        funded: goalFields.funded.optional().describe('Default false. At most 5 funded goals per year.'),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const input = parseGoalInput({
            ...args,
            difficulty: String(args['difficulty']).toUpperCase(),
            year: args['year'] ?? defaultGoalYear(today()),
          })
          return { dataSource: source, created: await store.createGoal(input) }
        }),
    },
    {
      name: 'tally_update_goal',
      title: 'Update a goal',
      description:
        'Changes fields of a goal (by id, title or part of the title); fields left out keep their value. Funding a 6th goal in a year is refused.',
      inputSchema: {
        goal: z.string().min(1).describe('Goal id, title or a unique part of the title.'),
        title: goalFields.title.optional(),
        difficulty: goalFields.difficulty.optional(),
        why: goalFields.why.optional(),
        feeling: goalFields.feeling.optional(),
        year: goalFields.year.optional(),
        funded: goalFields.funded.optional(),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const { id, ...saved } = resolveGoal((await store.listGoals()).goals, String(args['goal']))
          const changes = Object.fromEntries(
            ['title', 'why', 'feeling', 'year', 'funded'].flatMap((key) =>
              args[key] === undefined ? [] : [[key, args[key]]],
            ),
          )
          const difficulty =
            args['difficulty'] === undefined ? saved.difficulty : String(args['difficulty']).toUpperCase()
          const input = parseGoalInput({ ...saved, ...changes, difficulty })
          return { dataSource: source, updated: await store.updateGoal(id, input) }
        }),
    },
    {
      name: 'tally_delete_goal',
      title: 'Delete a goal',
      description:
        'Deletes a goal and its if-then rules. Its habits are kept, just unlinked. To keep a goal around without working on it, unfund it instead.',
      inputSchema: { goal: z.string().min(1).describe('Goal id, title or a unique part of the title.') },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const goal = resolveGoal((await store.listGoals()).goals, String(args['goal']))
          await store.deleteGoal(goal.id)
          return { dataSource: source, deleted: { id: goal.id, title: goal.title, year: goal.year } }
        }),
    },
    {
      name: 'tally_link_habit',
      title: 'Link a habit to a goal',
      description:
        'Links a habit to a goal (a habit belongs to at most one goal, so this replaces any earlier link), or unlinks it with goal: null.',
      inputSchema: {
        habit: habitArg,
        goal: z
          .string()
          .min(1)
          .nullable()
          .describe('Goal id, title or a unique part of the title; null unlinks.'),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const habit = await find(store, args['habit'])
          const goal =
            args['goal'] === null ? null : resolveGoal((await store.listGoals()).goals, String(args['goal']))
          const input = parseHabitInput({ ...habitInputFrom(habit), goalId: goal?.id ?? null })
          await store.updateHabit(habit.id, input)
          return { dataSource: source, habit: habit.name, goal: goal ? goal.title : null }
        }),
    },
    {
      name: 'tally_add_goal_rule',
      title: 'Add an if-then rule',
      description:
        'Adds an "If X happens, then I will Y" rule to a goal. The quarter defaults to the current one; pass null for none.',
      inputSchema: {
        goal: z.string().min(1).describe('Goal id, title or a unique part of the title.'),
        if: z.string().min(1).max(300).describe('e.g. "If I travel for work"'),
        then: z.string().min(1).max(300).describe('e.g. "then I do 10 cards on the plane"'),
        quarter: z
          .number()
          .int()
          .min(1)
          .max(4)
          .nullable()
          .optional()
          .describe('1–4. Default: the current quarter.'),
      },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const goal = resolveGoal((await store.listGoals()).goals, String(args['goal']))
          const input = parseGoalRuleInput({
            ifText: args['if'],
            thenText: args['then'],
            quarter: args['quarter'] === undefined ? quarterOf(today()) : args['quarter'],
          })
          return {
            dataSource: source,
            goal: goal.title,
            added: ruleSummary(await store.addGoalRule(goal.id, input)),
          }
        }),
    },
    {
      name: 'tally_remove_goal_rule',
      title: 'Remove an if-then rule',
      description: 'Deletes one if-then rule by its id (see tally_list_goals).',
      inputSchema: { rule: z.string().min(1).describe('Rule id.') },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          await store.deleteGoalRule(String(args['rule']))
          return { dataSource: source, removed: String(args['rule']) }
        }),
    },
    {
      name: 'tally_archive_habit',
      title: 'Archive a habit',
      description:
        'Archives a habit from a date on (today by default). Its history is kept and it can be unarchived. Days from that date on are no longer tracked.',
      inputSchema: { habit: habitArg, date: dateArg.optional() },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const habit = await find(store, args['habit'])
          return {
            dataSource: source,
            archived: summarizeHabit(await store.archiveHabit(habit.id, dateOr(args['date']))),
          }
        }),
    },
    {
      name: 'tally_unarchive_habit',
      title: 'Unarchive a habit',
      description: 'Brings an archived habit back.',
      inputSchema: { habit: habitArg },
      readOnly: false,
      run: (args) =>
        withStore(async (store, source) => {
          const habit = await find(store, args['habit'])
          return { dataSource: source, unarchived: summarizeHabit(await store.unarchiveHabit(habit.id)) }
        }),
    },
  ]
}
