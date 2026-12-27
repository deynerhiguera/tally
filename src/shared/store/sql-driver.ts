/** A value SQLite stores: text, a number, or NULL. */
export type SqlValue = string | number | null

/** Plain async statements on one connection. Parameters bind to `?` placeholders in order. */
export interface SqlConnection {
  /** Every row the query returns. */
  all<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>
  /** The first row the query returns, if any. */
  get<T>(sql: string, params?: readonly SqlValue[]): Promise<T | undefined>
  /** Runs one statement and returns how many rows it changed. */
  run(sql: string, params?: readonly SqlValue[]): Promise<{ changes: number }>
  /** Runs one or more statements with no parameters (schema changes, pragmas, BEGIN/COMMIT). */
  exec(sql: string): Promise<void>
  close(): Promise<void>
}

/** What the stores run SQL on: the database itself, or an open transaction. */
export interface SqlDriver extends Omit<SqlConnection, 'close'> {
  /**
   * Runs `work` in one transaction: everything commits, or nothing does if it throws. While
   * it runs, no other statement on this connection can slip in between. Inside `work`, run
   * every statement on `tx`, never on the outer driver (that waits for the transaction to end,
   * so it would never finish). Calling `transaction` on `tx` joins the same transaction.
   */
  transaction<T>(work: (tx: SqlDriver) => Promise<T>): Promise<T>
}

/** A database the app opened: a driver that can also be closed. */
export interface SqlDatabase extends SqlDriver {
  /** Waits for the statements already queued, then closes the connection. */
  close(): Promise<void>
}

/**
 * Turns a platform connection (`node:sqlite` on the Mac, the Capacitor SQLite plugin on
 * Android) into a `SqlDatabase`. Calls run one at a time in the order they were made, so a
 * transaction's statements never interleave with another caller's, even though each is async.
 */
export function createDriver(connection: SqlConnection): SqlDatabase {
  let queue: Promise<unknown> = Promise.resolve()
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => {
    const result = queue.then(work)
    queue = result.catch(() => undefined)
    return result
  }

  const tx: SqlDriver = {
    all: (sql, params) => connection.all(sql, params),
    get: (sql, params) => connection.get(sql, params),
    run: (sql, params) => connection.run(sql, params),
    exec: (sql) => connection.exec(sql),
    transaction: (work) => work(tx),
  }

  return {
    all: (sql, params) => exclusive(() => connection.all(sql, params)),
    get: (sql, params) => exclusive(() => connection.get(sql, params)),
    run: (sql, params) => exclusive(() => connection.run(sql, params)),
    exec: (sql) => exclusive(() => connection.exec(sql)),
    transaction: (work) =>
      exclusive(async () => {
        await connection.exec('BEGIN')
        try {
          const result = await work(tx)
          await connection.exec('COMMIT')
          return result
        } catch (error) {
          await connection.exec('ROLLBACK')
          throw error
        }
      }),
    close: () => exclusive(() => connection.close()),
  }
}
