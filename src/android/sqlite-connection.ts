import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite'
import type { SqlConnection, SqlValue } from '@shared/store/sql-driver'

const sqlite = new SQLiteConnection(CapacitorSQLite)

/**
 * Opens (or creates) an on-device SQLite database through @capacitor-community/sqlite. The
 * plugin wraps `run` and `execute` in transactions of its own by default; they're turned off
 * here, because `createDriver` runs BEGIN / COMMIT itself.
 */
export async function openSqliteConnection(name: string): Promise<SqlConnection> {
  await sqlite.checkConnectionsConsistency().catch(() => undefined)
  const existing = (await sqlite.isConnection(name, false)).result === true
  const db = existing
    ? await sqlite.retrieveConnection(name, false)
    : await sqlite.createConnection(name, false, 'no-encryption', 1, false)
  await db.open()
  await db.execute('PRAGMA foreign_keys = ON', false)

  const values = (params: readonly SqlValue[] | undefined) => (params ? [...params] : [])
  return {
    all: async <T>(sql: string, params?: readonly SqlValue[]) =>
      ((await db.query(sql, values(params))).values ?? []) as T[],
    get: async <T>(sql: string, params?: readonly SqlValue[]) =>
      (await db.query(sql, values(params))).values?.[0] as T | undefined,
    run: async (sql, params) => ({
      changes: (await db.run(sql, values(params), false)).changes?.changes ?? 0,
    }),
    exec: async (sql) => {
      await db.execute(sql, false)
    },
    close: async () => {
      await db.close()
      await sqlite.closeConnection(name, false)
    },
  }
}

/** Deletes a database (the demo data) so the next open starts empty. Its connection must be closed. */
export async function deleteSqliteDatabase(name: string): Promise<void> {
  const db = await sqlite.createConnection(name, false, 'no-encryption', 1, false)
  try {
    if ((await db.isExists()).result === true) await db.delete()
  } finally {
    await sqlite.closeConnection(name, false)
  }
}
