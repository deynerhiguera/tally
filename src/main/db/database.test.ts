// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { MIGRATIONS, migrate, schemaVersion } from '@shared/store/migrations'
import { createDriver } from '@shared/store/sql-driver'
import { nodeConnection, openDatabase } from './database'

/** The shared driver over a raw connection, so tests can still use `db.prepare` directly. */
const driverOf = (db: DatabaseSync) => createDriver(nodeConnection(db))

/** A migrated raw connection with foreign keys on, like `openDatabase` gives. */
async function openRaw(): Promise<DatabaseSync> {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON')
  await migrate(driverOf(db))
  return db
}

describe('openDatabase', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

  it('creates the schema and records its version', async () => {
    const db = await openDatabase(':memory:')
    expect(await schemaVersion(db)).toBe(MIGRATIONS.length)
    const tables = await db.all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
    )
    expect(tables.map((row) => row['name'])).toEqual([
      'focus_decisions',
      'focus_periods',
      'goal_rules',
      'goals',
      'habits',
      'logs',
      'recovery_periods',
      'recovery_spans',
      'sync_state',
      'weekly_reviews',
    ])
  })

  it('keeps data when the file is opened again (app restart or reinstall)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tally-'))
    dirs.push(dir)
    const path = join(dir, 'tally.db')

    const first = await openDatabase(path)
    await first.run(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x')`,
    )
    await first.close()

    const second = await openDatabase(path)
    expect(await second.get('SELECT name FROM habits')).toEqual({ name: 'Anki' })
    expect(await second.get('PRAGMA journal_mode')).toEqual({ journal_mode: 'wal' })
    await second.close()
  })

  it('enables foreign keys', async () => {
    expect(await (await openDatabase(':memory:')).get('PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })
  })
})

describe('migrate', () => {
  it('runs only the migrations that are missing', async () => {
    const db = new DatabaseSync(':memory:')
    await migrate(driverOf(db), ['CREATE TABLE a (x)'])
    await migrate(driverOf(db), ['CREATE TABLE a (x)', 'CREATE TABLE b (x)'])
    expect(await schemaVersion(driverOf(db))).toBe(2)
  })

  it('rolls back a failing migration and keeps the previous version', async () => {
    const db = new DatabaseSync(':memory:')
    await migrate(driverOf(db), ['CREATE TABLE a (x)'])
    await expect(
      migrate(driverOf(db), ['CREATE TABLE a (x)', 'CREATE TABLE b (x); NOT VALID SQL']),
    ).rejects.toThrow()
    expect(await schemaVersion(driverOf(db))).toBe(1)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get()).toBeUndefined()
  })

  it('refuses a database from a newer app version', async () => {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA user_version = 99')
    await expect(migrate(driverOf(db))).rejects.toThrow('newer version of Tally')
  })
})

describe('migration 2: schedules', () => {
  it('adds an active_days column to an existing version 1 database, keeping its habits', async () => {
    const db = new DatabaseSync(':memory:')
    await migrate(driverOf(db), MIGRATIONS.slice(0, 1))
    db.prepare(
      "INSERT INTO habits VALUES ('h1', 'Anki', 'BUILD', '{\"type\":\"DAILY_CHECK\"}', '2026-11-27', NULL, 0, 'x', 'x')",
    ).run()

    await migrate(driverOf(db))
    expect(await schemaVersion(driverOf(db))).toBe(MIGRATIONS.length)
    expect(db.prepare('SELECT name, active_days FROM habits').get()).toEqual({
      name: 'Anki',
      active_days: null,
    })
  })
})

describe('migration 3: descriptions', () => {
  it('adds an empty description column', async () => {
    const db = await openRaw()
    const columns = db
      .prepare('PRAGMA table_info(habits)')
      .all()
      .map((column) => column['name'])
    expect(columns).toContain('description')
  })
})

describe('migration 5: minimum version', () => {
  it('adds an empty minimum_version column to a version 4 database, keeping habits and logs', async () => {
    const db = new DatabaseSync(':memory:')
    await migrate(driverOf(db), MIGRATIONS.slice(0, 4))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, area)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', 'ENGLISH')`,
    ).run()
    db.prepare(`INSERT INTO logs VALUES ('h1', '2026-11-27', '{"type":"CHECK","done":true}', 'x')`).run()

    await migrate(driverOf(db))
    expect(await schemaVersion(driverOf(db))).toBe(MIGRATIONS.length)
    expect(db.prepare('SELECT name, area, minimum_version FROM habits').get()).toEqual({
      name: 'Anki',
      area: 'ENGLISH',
      minimum_version: null,
    })
    expect(db.prepare('SELECT value FROM logs').get()).toEqual({ value: '{"type":"CHECK","done":true}' })
  })
})

describe('migration 6: weekly reviews', () => {
  it('adds an empty weekly_reviews table to a version 5 database, keeping habits and logs', async () => {
    const db = new DatabaseSync(':memory:')
    await migrate(driverOf(db), MIGRATIONS.slice(0, 5))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, minimum_version)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', '5 cards')`,
    ).run()
    db.prepare(`INSERT INTO logs VALUES ('h1', '2026-11-27', '{"type":"CHECK","done":true}', 'x')`).run()

    await migrate(driverOf(db))
    expect(await schemaVersion(driverOf(db))).toBe(MIGRATIONS.length)
    expect(db.prepare('SELECT COUNT(*) AS n FROM weekly_reviews').get()).toEqual({ n: 0 })
    expect(db.prepare('SELECT name, minimum_version FROM habits').get()).toEqual({
      name: 'Anki',
      minimum_version: '5 cards',
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM logs').get()).toEqual({ n: 1 })
  })
})

describe('migration 7: reward and focus', () => {
  it('adds a reward column and the focus tables to a version 6 database, keeping data', async () => {
    const db = new DatabaseSync(':memory:')
    await migrate(driverOf(db), MIGRATIONS.slice(0, 6))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, minimum_version)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', '5 cards')`,
    ).run()
    db.prepare(`INSERT INTO weekly_reviews VALUES ('2026-11-23', 'Anki', '', '', 'x', 'x')`).run()

    await migrate(driverOf(db))
    expect(db.prepare('SELECT name, minimum_version, reward FROM habits').get()).toEqual({
      name: 'Anki',
      minimum_version: '5 cards',
      reward: null,
    })
    expect(db.prepare('SELECT COUNT(*) AS n FROM weekly_reviews').get()).toEqual({ n: 1 })
    expect(db.prepare('SELECT COUNT(*) AS n FROM focus_periods').get()).toEqual({ n: 0 })
  })

  it('allows only one open focus period', async () => {
    const db = await openRaw()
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
  it('adds goals, rules and a goal link on habits to a version 7 database, keeping data', async () => {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA foreign_keys = ON')
    await migrate(driverOf(db), MIGRATIONS.slice(0, 7))
    db.prepare(
      `INSERT INTO habits (id, name, kind, target, start_date, position, created_at, updated_at, reward)
       VALUES ('h1', 'Anki', 'BUILD', '{"type":"DAILY_CHECK"}', '2026-11-27', 0, 'x', 'x', 'Book')`,
    ).run()
    db.prepare("INSERT INTO focus_periods VALUES ('f1', 'h1', '2026-11-27', NULL)").run()

    await migrate(driverOf(db), MIGRATIONS.slice(0, 8))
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
  async function version8() {
    const db = new DatabaseSync(':memory:')
    db.exec('PRAGMA foreign_keys = ON')
    await migrate(driverOf(db), MIGRATIONS.slice(0, 8))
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

  it('stamps existing rows from their last update and marks them for the first upload', async () => {
    const db = await version8()
    await migrate(driverOf(db))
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

  it('stamps every local write and leaves writes from sync alone', async () => {
    const db = await version8()
    await migrate(driverOf(db))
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

  it('never moves a stamp backwards, even when the clock does', async () => {
    const db = await version8()
    await migrate(driverOf(db))
    const future = Date.now() + 3_600_000
    db.exec(`UPDATE habits SET changed_at = ${future}, dirty = 0`)
    db.exec("UPDATE habits SET name = 'Anki review'")
    expect(sync(db, 'habits').changed_at).toBe(future + 1)
  })
})
