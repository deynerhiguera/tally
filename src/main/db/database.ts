import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { migrate } from '@shared/store/migrations'
import { createDriver, type SqlConnection, type SqlDatabase } from '@shared/store/sql-driver'

/** A `node:sqlite` connection with the async interface the shared stores use. */
export function nodeConnection(db: DatabaseSync): SqlConnection {
  const statements = new Map<string, StatementSync>()
  const prepare = (sql: string): StatementSync => {
    let statement = statements.get(sql)
    if (!statement) {
      statement = db.prepare(sql)
      statements.set(sql, statement)
    }
    return statement
  }
  return {
    all: async <T>(sql: string, params: readonly (string | number | null)[] = []) =>
      prepare(sql).all(...params) as T[],
    get: async <T>(sql: string, params: readonly (string | number | null)[] = []) =>
      prepare(sql).get(...params) as T | undefined,
    run: async (sql, params = []) => ({ changes: Number(prepare(sql).run(...params).changes) }),
    exec: async (sql) => db.exec(sql),
    close: async () => db.close(),
  }
}

/** Opens (or creates) the database at `path` and brings its schema up to date. Use ':memory:' in tests. */
export async function openDatabase(path: string): Promise<SqlDatabase> {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON')
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  const driver = createDriver(nodeConnection(db))
  try {
    await migrate(driver)
  } catch (error) {
    db.close()
    throw error
  }
  return driver
}
