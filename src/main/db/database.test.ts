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
    const insert = db.prepare('INSERT INTO focus_periods VALUES (?, ?, ?, ?)')
    insert.run('f1', 'h1', '2026-11-01', '2026-11-10')
    insert.run('f2', 'h1', '2026-11-10', null)
    expect(() => insert.run('f3', 'h1', '2026-11-20', null)).toThrow(/UNIQUE/)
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

    migrate(db)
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
