import {
  addDays,
  eachDay,
  isWeekend,
  weekdayOf,
  weekStartOf,
  type IsoDate,
  type Weekday,
} from '../domain/date'
import type { Area, Habit, HabitLog, LogValue, ScaleLevel } from '../domain/habit'
import type { FocusDecision, FocusPeriod } from '../domain/focus'
import type { RecoveryPeriod } from '../domain/recovery'
import { defaultGoalYear, quarterOf, type Goal, type GoalRule } from '../domain/goal'
import type { WeeklyReview } from '../domain/review'
import type { TimeOfDay } from '../domain/time'

const WORKDAYS: readonly Weekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI']

/** How many days of history the demo data covers, ending today. */
export const DEMO_DAYS = 90

/** Small deterministic PRNG (mulberry32), so the same day always gives the same demo data. */
function createRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function toTime(totalMinutes: number): TimeOfDay {
  const minutes = ((Math.round(totalMinutes) % 1440) + 1440) % 1440
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}` as TimeOfDay
}

const clampLevel = (value: number) => Math.min(5, Math.max(1, Math.round(value))) as ScaleLevel

/**
 * Fake but believable example data for screenshots and videos: ten habits covering every
 * target type, about 90 days of logs that improve over time, weekends a little worse,
 * and today partly logged. Pure and deterministic for a given `today`.
 */
export function createDemoData(today: IsoDate): {
  habits: Habit[]
  logs: HabitLog[]
  reviews: WeeklyReview[]
  focusPeriods: FocusPeriod[]
  focusDecisions: FocusDecision[]
  goals: Goal[]
  goalRules: GoalRule[]
  recoveryPeriods: RecoveryPeriod[]
} {
  const start = addDays(today, -(DEMO_DAYS - 1))
  const random = createRandom(Number(today.replaceAll('-', '')))
  const chance = (p: number) => random() < p

  const habit = (id: string, name: string, kind: Habit['kind'], target: Habit['target']): Habit => ({
    id: `demo-${id}`,
    name,
    kind,
    target,
    startDate: start,
  })

  const habits: Habit[] = [
    {
      ...habit('anki', 'Anki review', 'BUILD', { type: 'DAILY_CHECK' }),
      minimumVersion: '5 cards',
      goalId: 'demo-goal-english',
    },
    {
      ...habit('mobility', 'Mobility 10 min', 'BUILD', { type: 'DAILY_CHECK' }),
      reward: 'New foam roller after 30 days',
      goalId: 'demo-goal-athlete',
    },
    {
      ...habit('basketball', 'Basketball', 'BUILD', { type: 'WEEKLY_GOAL', min: 3 }),
      minimumVersion: '15 min of shooting',
      goalId: 'demo-goal-athlete',
    },
    habit('video', 'YouTube video', 'BUILD', { type: 'MONTHLY_GOAL', min: 1 }),
    {
      ...habit('wake', 'Wake up', 'BUILD', { type: 'TARGET_TIME', goal: '05:30' }),
      activeDays: [...WORKDAYS],
    },
    habit('bed', 'In bed', 'BUILD', {
      type: 'TARGET_TIME',
      goal: '22:00',
      goalByDay: { FRI: '23:30', SAT: '23:30' },
    }),
    habit('series', 'TV episodes', 'BREAK', { type: 'DAILY_LIMIT', max: 1 }),
    habit('sweets', 'Sweets', 'BREAK', { type: 'WEEKLY_LIMIT', max: 2 }),
    {
      ...habit('stress', 'Stress level', 'BUILD', { type: 'DAILY_SCALE', rule: { op: 'lte', value: 2 } }),
      description:
        'Logged at night.\n1 = calm all day\n2 = a little tense\n3 = stressed at times\n4 = stressed most of the day\n5 = overwhelmed',
    },
    habit('mood', 'Mood', 'BUILD', { type: 'DAILY_SCALE' }),
  ]
  // Areas, so screenshots show the grouping on Today and Month.
  const areaById: Record<string, Area> = {
    'demo-anki': 'ENGLISH',
    'demo-mobility': 'ATHLETE',
    'demo-basketball': 'ATHLETE',
    'demo-video': 'BRAND',
    'demo-wake': 'SPIRIT',
    'demo-bed': 'LIFE',
    'demo-series': 'LIFE',
    'demo-sweets': 'LIFE',
    'demo-stress': 'SPIRIT',
    'demo-mood': 'SPIRIT',
  }
  for (const h of habits) {
    const area = areaById[h.id]
    if (area) h.area = area
  }

  // A finished challenge, to show archiving.
  habits.push({
    ...habit('cold', 'Cold shower challenge', 'BUILD', { type: 'DAILY_CHECK' }),
    startDate: addDays(start, 10),
    archivedDate: addDays(start, 40),
    area: 'ATHLETE',
  })

  const courtNotes = ['Court at 6 a.m.', 'Shooting drills', 'Pickup game', 'Ball handling']
  const notes = ['Busy day at work', 'Slept badly', 'Good run', 'Calm morning', 'Deadline', 'Family visit']
  const logs: HabitLog[] = []
  const log = (id: string, date: IsoDate, value: LogValue) =>
    logs.push({ habitId: `demo-${id}`, date, value })

  for (const [index, date] of eachDay(start, today).entries()) {
    const progress = index / (DEMO_DAYS - 1) // 0 → 1: habits get easier over time
    const weekend = isWeekend(date)
    const isToday = date === today
    // Today: only the morning habits are logged yet.
    const morningOnly = isToday

    // Some busy days only get the minimum version (picked by day, so the random sequence stays the same).
    const minimumDay = index % 6 === 2
    if (chance(0.65 + 0.3 * progress - (weekend ? 0.15 : 0))) {
      log(
        'anki',
        date,
        minimumDay ? { type: 'CHECK', done: true, effort: 'MINIMUM' } : { type: 'CHECK', done: true },
      )
    }
    if (!morningOnly && chance(0.45 + 0.35 * progress)) log('mobility', date, { type: 'CHECK', done: true })
    // About 3–4 sessions a week, more often later on; today's early court session is already logged.
    if (chance(isToday ? 1 : 0.4 + 0.15 * progress)) {
      const session = chance(0.5) ? courtNotes[Math.floor(random() * courtNotes.length)] : undefined
      const value: LogValue = session
        ? { type: 'COUNT', count: 1, note: session }
        : { type: 'COUNT', count: 1 }
      log('basketball', date, index % 7 === 3 ? { ...value, effort: 'MINIMUM' } : value)
    }

    // About one video a month, published mid-month.
    if (Number(date.slice(8)) === 14 && chance(0.85)) log('video', date, { type: 'COUNT', count: 1 })

    const wake = 322 - 14 * progress + (weekend ? 20 : 0) + (random() - 0.5) * 30
    if (!weekend && chance(0.95)) log('wake', date, { type: 'TIME', time: toTime(wake) })

    if (!morningOnly) {
      // Later on Friday and Saturday nights, when the goal is 23:30.
      const lateNight = weekdayOf(date) === 'FRI' || weekdayOf(date) === 'SAT'
      const bed = 1320 + 8 - 28 * progress + (lateNight ? 75 : 0) + (random() - 0.5) * 40
      if (chance(0.92)) log('bed', date, { type: 'TIME', time: toTime(bed) })

      const episodes = chance(0.45 - 0.2 * progress + (weekend ? 0.25 : 0)) ? (chance(0.25) ? 2 : 1) : 0
      if (episodes > 0) log('series', date, { type: 'COUNT', count: episodes })

      if (chance(weekend ? 0.45 : 0.15)) log('sweets', date, { type: 'COUNT', count: 1 })

      const stress = clampLevel(3.2 - 1.4 * progress - (weekend ? 0.6 : 0) + (random() - 0.5) * 2)
      const note = chance(0.2) ? notes[Math.floor(random() * notes.length)] : undefined
      log('stress', date, note ? { type: 'SCALE', level: stress, note } : { type: 'SCALE', level: stress })

      if (chance(0.85))
        log('mood', date, { type: 'SCALE', level: clampLevel(3 + progress + (random() - 0.5) * 2) })
    }

    const cold = habits.find((h) => h.id === 'demo-cold')
    if (cold && date >= cold.startDate && cold.archivedDate && date < cold.archivedDate && chance(0.8)) {
      log('cold', date, { type: 'CHECK', done: true })
    }
  }

  // Two past Sunday reviews, so the review history isn't empty.
  const lastWeek = addDays(weekStartOf(today), -7)
  const reviews: WeeklyReview[] = [
    {
      weekStart: lastWeek,
      committed: 'Anki every day, basketball three times, in bed by 22:00 on weeknights.',
      missedTwice: 'Mobility on Thursday and Friday.',
      needsChange: 'Do mobility right after waking up, before checking the phone.',
    },
    {
      weekStart: addDays(lastWeek, -7),
      committed: 'Anki every day and one YouTube video this month.',
      missedTwice: 'Nothing.',
      needsChange: 'Keep the 5-card minimum for busy days instead of skipping.',
    },
  ]

  // Mobility has been the focus habit for 40 days (Anki before it), so Today shows the focus card.
  const focusStart = addDays(today, -39)
  const focusPeriods: FocusPeriod[] = [
    { id: 'demo-focus-1', habitId: 'demo-anki', startDate: start, endDate: focusStart },
    { id: 'demo-focus-2', habitId: 'demo-mobility', startDate: focusStart },
  ]
  const focusDecisions: FocusDecision[] = [
    {
      focusId: 'demo-focus-1',
      month: focusStart.slice(0, 7) as FocusDecision['month'],
      decision: 'REPLACE',
      note: 'Anki is automatic now; mobility needs the attention.',
      decidedOn: focusStart,
    },
  ]

  // Goals for the year the Goals screen opens on: three funded, one idea left off the table.
  const year = defaultGoalYear(today)
  const goal = (
    id: string,
    title: string,
    difficulty: Goal['difficulty'],
    why: string,
    feeling: string,
    funded = true,
  ): Goal => ({
    id: `demo-goal-${id}`,
    title,
    difficulty,
    why,
    feeling,
    year,
    funded,
  })
  const goals: Goal[] = [
    goal('english', 'Reach C1 English', 'HARD', 'Work with teams abroad.', 'Calm in any meeting.'),
    goal('athlete', 'Dunk a basketball', 'IMPOSSIBLE', 'Prove the training works.', 'Like flying.'),
    goal('channel', '1,000 subscribers', 'HARD', 'Share what I learn.', 'Proud of the work.'),
    goal('book', 'Write a book', 'IMPOSSIBLE', 'One day.', 'Finished.', false),
  ]
  const goalRules: GoalRule[] = [
    {
      id: 'demo-rule-1',
      goalId: 'demo-goal-english',
      ifText: 'If I travel',
      thenText: 'then I do 5 cards on my phone',
      quarter: quarterOf(today),
    },
    {
      id: 'demo-rule-2',
      goalId: 'demo-goal-athlete',
      ifText: 'If my knees hurt',
      thenText: 'then I do mobility instead of jumps',
    },
  ]

  // A week with the flu a month ago: basketball and mobility paused, Anki at its minimum.
  // It's over, so Today looks normal; Month shows the paused and optional days.
  const sickFrom = addDays(today, -30)
  const sickTo = addDays(today, -24)
  const recoveryPeriods: RecoveryPeriod[] = [
    {
      id: 'demo-recovery-1',
      startDate: sickFrom,
      note: 'Flu. Rest and water.',
      spans: [
        {
          id: 'demo-span-1',
          habitId: 'demo-basketball',
          mode: 'PAUSED',
          startDate: sickFrom,
          endDate: sickTo,
        },
        { id: 'demo-span-2', habitId: 'demo-mobility', mode: 'PAUSED', startDate: sickFrom, endDate: sickTo },
        { id: 'demo-span-3', habitId: 'demo-anki', mode: 'MINIMUM', startDate: sickFrom, endDate: sickTo },
      ],
    },
  ]

  return { habits, logs, reviews, focusPeriods, focusDecisions, goals, goalRules, recoveryPeriods }
}
