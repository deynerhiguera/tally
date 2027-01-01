/**
 * Which local tables sync, and how. Each synced row is identified by its kind and a key built
 * from its key columns; every other column travels as data. The order of `SYNC_KINDS` is the
 * order rows are pushed and applied: parents before the rows that point at them.
 */
export const SYNC_KINDS = [
  'goal',
  'habit',
  'goal_rule',
  'log',
  'review',
  'focus_period',
  'focus_decision',
  'recovery_period',
  'recovery_span',
] as const

export type SyncKind = (typeof SYNC_KINDS)[number]

export interface SyncTable {
  /** Local SQLite table. */
  table: string
  /** Columns that identify a row. */
  key: readonly string[]
  /** Every other column, sent as data. */
  columns: readonly string[]
}

export const SYNC_TABLES: Readonly<Record<SyncKind, SyncTable>> = {
  goal: {
    table: 'goals',
    key: ['id'],
    columns: [
      'title',
      'difficulty',
      'why',
      'feeling',
      'year',
      'funded',
      'position',
      'created_at',
      'updated_at',
    ],
  },
  habit: {
    table: 'habits',
    key: ['id'],
    columns: [
      'name',
      'kind',
      'target',
      'start_date',
      'archived_date',
      'position',
      'created_at',
      'updated_at',
      'active_days',
      'description',
      'area',
      'minimum_version',
      'reward',
      'goal_id',
    ],
  },
  goal_rule: {
    table: 'goal_rules',
    key: ['id'],
    columns: ['goal_id', 'if_text', 'then_text', 'quarter', 'position', 'created_at'],
  },
  log: { table: 'logs', key: ['habit_id', 'date'], columns: ['value', 'updated_at'] },
  review: {
    table: 'weekly_reviews',
    key: ['week_start'],
    columns: ['committed', 'missed_twice', 'needs_change', 'created_at', 'updated_at', 'mode'],
  },
  focus_period: { table: 'focus_periods', key: ['id'], columns: ['habit_id', 'start_date', 'end_date'] },
  focus_decision: {
    table: 'focus_decisions',
    key: ['focus_id', 'month'],
    columns: ['decision', 'note', 'decided_on'],
  },
  recovery_period: {
    table: 'recovery_periods',
    key: ['id'],
    columns: ['start_date', 'note', 'created_at', 'updated_at'],
  },
  recovery_span: {
    table: 'recovery_spans',
    key: ['id'],
    columns: ['period_id', 'habit_id', 'mode', 'start_date', 'end_date', 'created_at', 'updated_at'],
  },
}

/** Human names for the dry run and errors. */
export const SYNC_KIND_LABELS: Readonly<Record<SyncKind, string>> = {
  goal: 'Goals',
  habit: 'Habits',
  goal_rule: 'Goal rules',
  log: 'Logs',
  review: 'Weekly reviews',
  focus_period: 'Focus periods',
  focus_decision: 'Focus decisions',
  recovery_period: 'Recovery periods',
  recovery_span: 'Recovery habits',
}
