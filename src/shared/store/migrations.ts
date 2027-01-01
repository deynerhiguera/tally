import type { SqlDriver } from './sql-driver'

/** Milliseconds since 1970 in SQLite, for sync stamps written by triggers. */
const NOW_MS = `CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)`
const DEVICE_ID = `(SELECT value FROM sync_state WHERE key = 'device_id')`

/**
 * Migration 9: cloud sync. Every synced table gets a version (`changed_at` in ms + `device_id`),
 * a tombstone (`deleted_at`) and a `dirty` flag (written here, not pushed yet). Triggers stamp
 * every local write, so the store's SQL stays as it is: a write that doesn't set `changed_at`
 * itself is local. The sync code writes pulled rows with their own `changed_at` and `dirty = 0`,
 * and clears `dirty` after a push, which the triggers leave alone. Existing rows start dirty, so
 * the first sync uploads everything. The table list is fixed here on purpose: this migration
 * must never change once shipped.
 */
function syncMigration(): string {
  const stamped: [table: string, since: string][] = [
    ['habits', 'updated_at'],
    ['logs', 'updated_at'],
    ['weekly_reviews', 'updated_at'],
    ['goals', 'updated_at'],
    ['goal_rules', 'created_at'],
    ['focus_periods', `'now'`],
    ['focus_decisions', 'decided_on'],
  ]
  const perTable = stamped.map(
    ([table, since]) => `
  ALTER TABLE ${table} ADD COLUMN changed_at INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE ${table} ADD COLUMN device_id TEXT NOT NULL DEFAULT '';
  ALTER TABLE ${table} ADD COLUMN deleted_at INTEGER;
  ALTER TABLE ${table} ADD COLUMN dirty INTEGER NOT NULL DEFAULT 1;
  UPDATE ${table} SET
    changed_at = COALESCE(CAST(ROUND((julianday(${since}) - 2440587.5) * 86400000) AS INTEGER), ${NOW_MS}),
    device_id = ${DEVICE_ID};

  CREATE TRIGGER ${table}_sync_insert AFTER INSERT ON ${table} WHEN NEW.changed_at = 0
  BEGIN
    UPDATE ${table} SET changed_at = ${NOW_MS}, device_id = ${DEVICE_ID}, dirty = 1 WHERE rowid = NEW.rowid;
  END;

  CREATE TRIGGER ${table}_sync_update AFTER UPDATE ON ${table}
  WHEN NEW.changed_at = OLD.changed_at AND NEW.dirty = OLD.dirty
  BEGIN
    UPDATE ${table} SET changed_at = max(${NOW_MS}, OLD.changed_at + 1), device_id = ${DEVICE_ID}, dirty = 1
    WHERE rowid = NEW.rowid;
  END;`,
  )
  return `
  CREATE TABLE sync_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;
  INSERT INTO sync_state (key, value) VALUES ('device_id', lower(hex(randomblob(16))));
  ${perTable.join('\n')}

  -- A deleted focus period no longer counts as the open one.
  DROP INDEX one_open_focus;
  CREATE UNIQUE INDEX one_open_focus ON focus_periods ((end_date IS NULL))
    WHERE end_date IS NULL AND deleted_at IS NULL;
  `
}

/** Sync columns and stamping triggers for a table created after migration 9 (same rules). */
function syncedTable(table: string): string {
  return `
  CREATE TRIGGER ${table}_sync_insert AFTER INSERT ON ${table} WHEN NEW.changed_at = 0
  BEGIN
    UPDATE ${table} SET changed_at = ${NOW_MS}, device_id = ${DEVICE_ID}, dirty = 1 WHERE rowid = NEW.rowid;
  END;

  CREATE TRIGGER ${table}_sync_update AFTER UPDATE ON ${table}
  WHEN NEW.changed_at = OLD.changed_at AND NEW.dirty = OLD.dirty
  BEGIN
    UPDATE ${table} SET changed_at = max(${NOW_MS}, OLD.changed_at + 1), device_id = ${DEVICE_ID}, dirty = 1
    WHERE rowid = NEW.rowid;
  END;`
}

const SYNC_COLUMNS = `
    changed_at INTEGER NOT NULL DEFAULT 0,
    device_id  TEXT NOT NULL DEFAULT '',
    deleted_at INTEGER,
    dirty      INTEGER NOT NULL DEFAULT 1`

/**
 * Migration 10: recovery mode. A period (start, note) and per-habit spans (mode, start, end), both
 * synced. Reviews can be recovery reviews (null mode = the usual one, so rows from an older app
 * still fit). The pull cursor is reset: an older app skipped kinds it didn't know, so the first
 * pull after updating fetches everything again (rows already here are left as they are).
 */
function recoveryMigration(): string {
  return `
  CREATE TABLE recovery_periods (
    id         TEXT PRIMARY KEY,
    start_date TEXT NOT NULL,
    note       TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,${SYNC_COLUMNS}
  ) STRICT;

  CREATE TABLE recovery_spans (
    id         TEXT PRIMARY KEY,
    period_id  TEXT NOT NULL REFERENCES recovery_periods (id),
    habit_id   TEXT NOT NULL REFERENCES habits (id),
    mode       TEXT NOT NULL CHECK (mode IN ('PAUSED', 'MINIMUM')),
    start_date TEXT NOT NULL,
    end_date   TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,${SYNC_COLUMNS}
  ) STRICT;
  CREATE INDEX recovery_spans_habit ON recovery_spans (habit_id);
  ${syncedTable('recovery_periods')}
  ${syncedTable('recovery_spans')}

  ALTER TABLE weekly_reviews ADD COLUMN mode TEXT CHECK (mode IS NULL OR mode = 'RECOVERY');
  DELETE FROM sync_state WHERE key = 'pull_cursor';
  `
}

/**
 * Schema migrations, applied in order. Never edit or reorder a shipped migration:
 * add a new one at the end. `PRAGMA user_version` stores how many have run.
 *
 * Targets and log values are stored as JSON so new habit types don't need a schema change.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE habits (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('BUILD', 'BREAK')),
    target        TEXT NOT NULL,
    start_date    TEXT NOT NULL,
    archived_date TEXT,
    position      INTEGER NOT NULL,
    created_at    TEXT NOT NULL,
    updated_at    TEXT NOT NULL
  ) STRICT;

  CREATE TABLE logs (
    habit_id   TEXT NOT NULL REFERENCES habits (id) ON DELETE CASCADE,
    date       TEXT NOT NULL,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (habit_id, date)
  ) STRICT;

  CREATE INDEX logs_by_date ON logs (date);
  `,
  // 2: optional schedule (JSON list of weekdays, NULL = every day).
  `ALTER TABLE habits ADD COLUMN active_days TEXT;`,
  // 3: optional description.
  `ALTER TABLE habits ADD COLUMN description TEXT;`,
  // 4: optional life area.
  `ALTER TABLE habits ADD COLUMN area TEXT;`,
  // 5: optional minimum version ("10 minutes", "1 page"). Whether a log was Minimum lives in its JSON value.
  `ALTER TABLE habits ADD COLUMN minimum_version TEXT;`,
  // 6: Sunday reviews, one per week (Monday).
  `
  CREATE TABLE IF NOT EXISTS weekly_reviews (
    week_start   TEXT PRIMARY KEY,
    committed    TEXT NOT NULL,
    missed_twice TEXT NOT NULL,
    needs_change TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    updated_at   TEXT NOT NULL
  ) STRICT;
  `,
  // 7: "earn it" reward on habits, and the focus habit of the month with its monthly decisions.
  `
  ALTER TABLE habits ADD COLUMN reward TEXT;

  CREATE TABLE IF NOT EXISTS focus_periods (
    id         TEXT PRIMARY KEY,
    habit_id   TEXT NOT NULL REFERENCES habits (id) ON DELETE CASCADE,
    start_date TEXT NOT NULL,
    end_date   TEXT
  ) STRICT;

  -- Only one focus habit at a time: at most one period without an end.
  CREATE UNIQUE INDEX IF NOT EXISTS one_open_focus ON focus_periods ((end_date IS NULL)) WHERE end_date IS NULL;

  CREATE TABLE IF NOT EXISTS focus_decisions (
    focus_id   TEXT NOT NULL REFERENCES focus_periods (id) ON DELETE CASCADE,
    month      TEXT NOT NULL,
    decision   TEXT NOT NULL CHECK (decision IN ('KEEP', 'ADJUST', 'REPLACE')),
    note       TEXT,
    decided_on TEXT NOT NULL,
    PRIMARY KEY (focus_id, month)
  ) STRICT;
  `,
  // 8: yearly goals with if-then rules; a habit can belong to one goal.
  `
  CREATE TABLE IF NOT EXISTS goals (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    difficulty TEXT NOT NULL CHECK (difficulty IN ('EASY', 'HARD', 'IMPOSSIBLE')),
    why        TEXT NOT NULL,
    feeling    TEXT NOT NULL,
    year       INTEGER NOT NULL,
    funded     INTEGER NOT NULL CHECK (funded IN (0, 1)),
    position   INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE IF NOT EXISTS goal_rules (
    id         TEXT PRIMARY KEY,
    goal_id    TEXT NOT NULL REFERENCES goals (id) ON DELETE CASCADE,
    if_text    TEXT NOT NULL,
    then_text  TEXT NOT NULL,
    quarter    INTEGER CHECK (quarter BETWEEN 1 AND 4),
    position   INTEGER NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;

  ALTER TABLE habits ADD COLUMN goal_id TEXT REFERENCES goals (id) ON DELETE SET NULL;
  `,
  // 9: cloud sync: versions, tombstones and dirty flags (see syncMigration).
  syncMigration(),
  // 10: recovery periods and spans, recovery reviews (see recoveryMigration).
  recoveryMigration(),
]

export async function schemaVersion(db: SqlDriver): Promise<number> {
  const row = await db.get<{ user_version: number }>('PRAGMA user_version')
  return row?.user_version ?? 0
}

/** Brings the schema up to date, one migration per transaction. */
export async function migrate(db: SqlDriver, migrations: readonly string[] = MIGRATIONS): Promise<void> {
  const current = await schemaVersion(db)
  if (current > migrations.length) {
    throw new Error(
      `The database is from a newer version of Tally (schema ${current}). Update the app to open it.`,
    )
  }
  for (let version = current; version < migrations.length; version++) {
    await db.transaction(async (tx) => {
      await tx.exec(migrations[version] as string)
      await tx.exec(`PRAGMA user_version = ${version + 1}`)
    })
  }
}
