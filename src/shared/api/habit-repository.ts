import type { IsoDate, Weekday } from '../domain/date'
import type { Area, Habit, HabitKind, HabitLog, HabitTarget } from '../domain/habit'
import type { FocusDecision, FocusPeriod } from '../domain/focus'
import type { Goal, GoalRule } from '../domain/goal'
import type { WeeklyReview } from '../domain/review'
import type { FocusDecisionInput, GoalInput, GoalRuleInput } from './parse'

/** Fields the user edits. The id and archive state are managed by the repository. */
export interface HabitInput {
  name: string
  kind: HabitKind
  target: HabitTarget
  startDate: IsoDate
  /** Weekdays the habit applies to; absent means every day. */
  activeDays?: Weekday[]
  /** Optional free text, up to MAX_DESCRIPTION_LENGTH characters. */
  description?: string
  /** Optional life area, used to group habits. */
  area?: Area
  /** Optional smallest version that still counts, e.g. "10 minutes". Only for checks and goals. */
  minimumVersion?: string
  /** Optional "earn it" reward. */
  reward?: string
  /** The goal this habit belongs to, if any. */
  goalId?: string
}

/**
 * Storage contract the UI depends on. The Electron build implements it with SQLite in the
 * main process (reached through the preload bridge); a web or mobile build can implement it
 * with IndexedDB or a native store without touching the UI.
 */
export interface HabitRepository {
  habits: {
    /** All habits, archived included, in display order. */
    list(): Promise<Habit[]>
    create(input: HabitInput): Promise<Habit>
    /** The target type can't change once created; archive and create a new habit instead. */
    update(id: string, input: HabitInput): Promise<Habit>
    archive(id: string, date: IsoDate): Promise<Habit>
    unarchive(id: string): Promise<Habit>
    /** Sets the display order. `ids` must contain every habit exactly once. */
    reorder(ids: string[]): Promise<void>
  }
  logs: {
    /** Logs of every habit with dates from `from` to `to`, inclusive. */
    listRange(from: IsoDate, to: IsoDate): Promise<HabitLog[]>
    /** Every log of one habit, oldest first. */
    listForHabit(habitId: string): Promise<HabitLog[]>
    /** Creates or replaces the log for that habit and day. */
    set(log: HabitLog): Promise<void>
    /** Removes the log for that habit and day, if any. */
    clear(habitId: string, date: IsoDate): Promise<void>
  }
  focus: {
    /** The current focus (if any), every focus period and every decision, newest first. */
    get(): Promise<FocusState>
    /**
     * Makes a habit the focus from `startDate`, ending the current focus the day before.
     * A start on or before the current focus's start replaces that focus (a correction).
     */
    set(habitId: string, startDate: IsoDate): Promise<void>
    /** Saves the end-of-month decision; Replace also starts the new focus habit. */
    decide(input: FocusDecisionInput): Promise<void>
  }
  goals: {
    /** Every goal (newest year first, then in creation order) and every if-then rule. */
    list(): Promise<GoalsState>
    /** At most 5 funded goals per year: a 6th is refused with a clear message. */
    create(input: GoalInput): Promise<Goal>
    update(id: string, input: GoalInput): Promise<Goal>
    /** Deletes the goal and its rules; its habits are unlinked (kept). */
    delete(id: string): Promise<void>
    addRule(goalId: string, input: GoalRuleInput): Promise<GoalRule>
    deleteRule(ruleId: string): Promise<void>
  }
  reviews: {
    /** Every saved weekly review, newest week first. */
    list(): Promise<WeeklyReview[]>
    /** Creates or replaces the review of that week. A review with no answers is removed instead. */
    save(review: WeeklyReview): Promise<void>
  }
}

export interface FocusState {
  current: FocusPeriod | null
  /** Newest first. */
  periods: FocusPeriod[]
  /** Newest month first. */
  decisions: FocusDecision[]
}

export interface GoalsState {
  goals: Goal[]
  /** In the order they were added. */
  rules: GoalRule[]
}
