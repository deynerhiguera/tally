// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { MIGRATIONS, migrate, openDatabase, schemaVersion } from './database'

describe('openDatabase', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  it('creates the schema and records its version', () => {
    const db = openDatabase(':memory:')
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
    expect(tables.map((row) => row['name'])).toEqual([
      'focus_decisions',
      'focus_periods',
      'goal_rules',
      'goals',
      'habits',
      'logs',
      'sync_state',
      'weekly_reviews',
    ])
  })

  it('keeps data when the file is opened again (app restart or reinstall)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tally-'))
    dirs.push(dir)
    const path = join(dir, 'tally.db')

    const first = openDatabase(path)
    first
      .prepare(
        `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at)
         VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x')`,
      )
      .run()
    first.close()

    const second = openDatabase(path)
    expect(second.prepare('SELECT name FROM habits').get()).toEqual({ name: 'Anki' })
    expect(second.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    second.close()
  })

  it('enables foreign keys', () => {
    expect(openDatabase(':memory:').prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
  })
})

describe('migrate', () => {
  it('runs only the migrations that are missing', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, ['CREATE TABLE a (x)'])
    migrate(db, ['CREATE TABLE a (x)', 'CREATE TABLE b (x)'])
    expect(schemaVersion(db)).toBe(2)
  })

  it('rolls back a failing migration and keeps the previous version', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, ['CREATE TABLE a (x)'])
    expect(() => migrate(db, ['CREATE TABLE a (x)', 'CREATE TABLE b (x); NOT VALID SQL'])).toThrow()
    expect(schemaVersion(db)).toBe(1)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get()).toBeUndefined()
  })

  it('refuses a database from a newer app version', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA user_version = 99')
    expect(() => migrate(db)).toThrow('newer version of Tally')
  })
})

describe('migration 2: schedules', () => {
  it('adds an active_days column to an existing version 1 database, keeping its habits', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, MIGRATIONS.slice(0, 1))
    db.prepare(
      "INSERT INTO habits VALUES ('h1', 'Anki', 'BUILD', '{\"type\":\"DAILY_CHECK\"}', '2026-11-27', NULL, 0, 'x', 'x')",
    ).run()

    migrate(db)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.prepare('SELECT name, active_days FROM habits').get()).toEqual({
      name: 'Anki',
      active_days: null,
    })
  })
})

describe('migration 3: descriptions', () => {
  it('adds an empty description column', () => {
    const db = openDatabase(':memory:')
    const columns = db
      .prepare('PRAGMA table_info(habits)')
      .all()
      .map((column) => column['name'])
    expect(columns).toContain('description')
  })
})

describe('migration 5: minimum version', () => {
  it('adds an empty minimum_version column to a version 4 database, keeping habits and logs', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, MIGRATIONS.slice(0, 4))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, area)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', 'ENGLISH')`,
    ).run()
    db.prepare(`INSERT INTO logs VALUES ('h1', '2026-11-27', '{"type":"CHECK","done":true}', 'x')`).run()

    migrate(db)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.prepare('SELECT name, area, minimum_version FROM habits').get()).toEqual({
      name: 'Anki',
      area: 'ENGLISH',
      minimum_version: null,
    })
    expect(db.prepare('SELECT value FROM logs').get()).toEqual({ value: '{"type":"CHECK","done":true}' })
  })
})

describe('migration 6: weekly reviews', () => {
  it('adds an empty weekly_reviews table to a version 5 database, keeping habits and logs', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, MIGRATIONS.slice(0, 5))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, minimum_version)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', '5 cards')`,
    ).run()
    db.prepare(`INSERT INTO logs VALUES ('h1', '2026-11-27', '{"type":"CHECK","done":true}', 'x')`).run()

    migrate(db)
    expect(schemaVersion(db)).toBe(MIGRATIONS.length)
    expect(db.prepare('SELECT COUNT(*) AS n FROM weekly_reviews').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT name, minimum_version FROM habits').get()).toEqual({
      name: 'Anki',
      minimum_version: '5 cards',
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM logs').get()).toEqual({ n: 1 })
  })
})

describe('migration 7: reward and focus', () => {
  it('adds a reward column and the focus tables to a version 6 database, keeping data', () => {
    const db = new DatabaseSync(':memory:')
    migrate(db, MIGRATIONS.slice(0, 6))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, minimum_version)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', '5 cards')`,
    ).run()
    db.prepare(`INSERT INTO weekly_reviews VALUES ('2026-11-23', 'Anki', '', '', 'x', 'x')`).run()

    migrate(db)
    expect(db.prepare('SELECT name, minimum_version, reward FROM habits').get()).toEqual({
      name: 'Anki',
      minimum_version: '5 cards',
      reward: null,
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM weekly_reviews').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM focus_periods').get()).toEqual({ n: 0 })
  })

  it('allows only one open focus period', () => {
    const db = openDatabase(':memory:')
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-01', 0, 'x', 'x')`,
    ).run()
    const insert = db.prepare(
      'INSERT INTO focus_periods (id, habit_id, start_date, end_date) VALUES (?, ?, ?, ?)',
    )
    insert.run('f1', 'h1', '2026-11-01', '2026-11-10')
    insert.run('f2', 'h1', '2026-11-10', null)
    expect(() => insert.run('f3', 'h1', '2026-11-20', null)).toThrow(/UNIQUE/)
    // A deleted open period (a sync tombstone) no longer counts.
    db.prepare("UPDATE focus_periods SET deleted_at = 1 WHERE id = 'f2'").run()
    expect(() => insert.run('f3', 'h1', '2026-11-20', null)).not.toThrow()
  })
})

describe('migration 8: goals', () => {
  it('adds goals, rules and a goal link on habits to a version 7 database, keeping data', () => {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA foreign_keys = ON')
    migrate(db, MIGRATIONS.slice(0, 7))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, reward)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', 'Book')`,
    ).run()
    db.prepare("INSERT INTO focus_periods VALUES ('f1', 'h1', '2026-11-27', NULL)").run()

    migrate(db, MIGRATIONS.slice(0, 8))
    expect(db.prepare('SELECT name, reward, goal_id FROM habits').get()).toEqual({
      name: 'Anki',
      reward: 'Book',
      goal_id: null,
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM focus_periods').get()).toEqual({ n: 1 })

    db.prepare(
      `INSERT INTO goals VALUES ('g1', 'C1 English', 'HARD', 'Work abroad', 'Free', 2027, 1, 0, 'x', 'x')`,
    ).run()
    db.prepare("INSERT INTO goal_rules VALUES ('r1', 'g1', 'If tired', 'then 5 cards', 4, 0, 'x')").run()
    db.prepare("UPDATE habits SET goal_id = 'g1'").run()
    db.prepare("DELETE FROM goals WHERE id = 'g1'").run()
    expect(db.prepare('SELECT goal_id FROM habits').get()).toEqual({ goal_id: null })
    expect(db.prepare('SELECT COUNT(*) AS n FROM goal_rules').get()).toEqual({ n: 0 })
  })
})

describe('migration 9: sync stamps', () => {
  function version8() {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA foreign_keys = ON')
    migrate(db, MIGRATIONS.slice(0, 8))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', '2026-12-01T10:00:00.000Z')`,
    ).run()
    db.prepare(
      `INSERT INTO logs (habit_id, date, value, updated_at)
       VALUES ('h1', '2026-12-01', '{"type":"CHECK","done":true}', '2026-12-01T21:00:00.000Z')`,
    ).run()
    return db
  }
  const sync = (db: DatabaseSync, table: string) =>
    db.prepare(`SELECT changed_at, device_id, deleted_at, dirty FROM ${table}`).get() as {
      changed_at: number
      device_id: string
      deleted_at: number | null
      dirty: number
    }

  it('stamps existing rows from their last update and marks them for the first upload', () => {
    const db = version8()
    migrate(db)
    const device = (
      db.prepare("SELECT value FROM sync_state WHERE key = 'device_id'").get() as { value: string }
    ).value
    expect(device).toMatch(/^[0-9a-f]{32}$/)
    expect(sync(db, 'habits')).toEqual({
      changed_at: Date.parse('2026-12-01T10:00:00.000Z'),
      device_id: device,
      deleted_at: null,
      dirty: 1,
    })
    expect(sync(db, 'logs').changed_at).toBe(Date.parse('2026-12-01T21:00:00.000Z'))
  })

  it('stamps every local write and leaves writes from sync alone', () => {
    const db = version8()
    migrate(db)
    db.exec('UPDATE logs SET dirty = 0')
    expect(sync(db, 'logs')).toMatchObject({ changed_at: Date.parse('2026-12-01T21:00:00.000Z'), dirty: 0 })

    // A local edit: new stamp, dirty again.
    db.exec(`UPDATE logs SET value = '{"type":"CHECK","done":false}'`)
    const edited = sync(db, 'logs')
    expect(edited.dirty).toBe(1)
    expect(edited.changed_at).toBeGreaterThan(Date.parse('2026-12-01T21:00:00.000Z'))

    // A pulled row: written with its own stamp and dirty = 0, kept as is.
    db.exec(
      `UPDATE logs SET value = '{"type":"CHECK","done":true}', changed_at = 5, device_id = 'phone', dirty = 0`,
    )
    expect(sync(db, 'logs')).toEqual({ changed_at: 5, device_id: 'phone', deleted_at: null, dirty: 0 })

    // A new local row gets a stamp; a pulled insert keeps its own.
    db.exec(`INSERT INTO logs (habit_id, date, value, updated_at) VALUES ('h1', '2026-12-02', '{}', 'x')`)
    db.exec(
      `INSERT INTO logs (habit_id, date, value, updated_at, changed_at, device_id, dirty)
       VALUES ('h1', '2026-12-03', '{}', 'x', 7, 'phone', 0)`,
    )
    const rows = db.prepare('SELECT date, changed_at, dirty FROM logs ORDER BY date').all()
    expect(rows[1]).toMatchObject({ date: '2026-12-02', dirty: 1 })
    expect((rows[1] as { changed_at: number }).changed_at).toBeGreaterThan(5)
    expect(rows[2]).toEqual({ date: '2026-12-03', changed_at: 7, dirty: 0 })
  })

  it('never moves a stamp backwards, even when the clock does', () => {
    const db = version8()
    migrate(db)
    const future = Date.now() + 3_600_000
    db.exec(`UPDATE habits SET changed_at = ${future}, dirty = 0`)
    db.exec("UPDATE habits SET name = 'Anki review'")
    expect(sync(db, 'habits').changed_at).toBe(future + 1)
  })
})
