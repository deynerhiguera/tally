import { describe, expect, it } from 'vitest'
import { createDriver, type SqlConnection } from './sql-driver'

/** A connection that only records what runs, each statement taking a moment like a real plugin. */
function recorder(fail?: string) {
  const log: string[] = []
  const tick = () => new Promise((resolve) => setTimeout(resolve, 1))
  const step = async (sql: string) => {
    await tick()
    if (sql === fail) throw new Error(`failed: ${sql}`)
    log.push(sql)
  }
  const connection: SqlConnection = {
    all: async <T>(sql: string) => {
      await step(sql)
      return [{ sql }] as T[]
    },
    get: async <T>(sql: string) => {
      await step(sql)
      return { sql } as T
    },
    run: async (sql) => {
      await step(sql)
      return { changes: 1 }
    },
    exec: (sql) => step(sql),
    close: () => step('close'),
  }
  return { log, driver: createDriver(connection) }
}

describe('createDriver', () => {
  it('passes statements and results through', async () => {
    const { driver } = recorder()
    expect(await driver.all('SELECT 1')).toEqual([{ sql: 'SELECT 1' }])
    expect(await driver.get('SELECT 2')).toEqual({ sql: 'SELECT 2' })
    expect(await driver.run('UPDATE x', [1, 'a', null])).toEqual({ changes: 1 })
  })

  it('commits a transaction and returns its result', async () => {
    const { log, driver } = recorder()
    const result = await driver.transaction(async (tx) => {
      await tx.run('INSERT a')
      return tx.get('SELECT a')
    })
    expect(result).toEqual({ sql: 'SELECT a' })
    expect(log).toEqual(['BEGIN', 'INSERT a', 'SELECT a', 'COMMIT'])
  })

  it('rolls back when the work throws, and keeps working afterwards', async () => {
    const { log, driver } = recorder('INSERT bad')
    await expect(
      driver.transaction(async (tx) => {
        await tx.run('INSERT a')
        await tx.run('INSERT bad')
      }),
    ).rejects.toThrow('failed: INSERT bad')
    await driver.run('INSERT after')
    expect(log).toEqual(['BEGIN', 'INSERT a', 'ROLLBACK', 'INSERT after'])
  })

  it("never lets another caller's statements into an open transaction", async () => {
    const { log, driver } = recorder()
    const first = driver.transaction(async (tx) => {
      await tx.run('INSERT 1a')
      await tx.run('INSERT 1b')
    })
    const outside = driver.run('UPDATE outside')
    const second = driver.transaction(async (tx) => {
      await tx.exec('INSERT 2')
    })
    await Promise.all([first, outside, second])
    expect(log).toEqual([
      'BEGIN',
      'INSERT 1a',
      'INSERT 1b',
      'COMMIT',
      'UPDATE outside',
      'BEGIN',
      'INSERT 2',
      'COMMIT',
    ])
  })

  it('joins the open transaction when a step starts its own', async () => {
    const { log, driver } = recorder()
    await driver.transaction(async (tx) => {
      await tx.transaction(async (inner) => {
        await inner.all('SELECT inner')
      })
      await tx.exec('INSERT outer')
    })
    expect(log).toEqual(['BEGIN', 'SELECT inner', 'INSERT outer', 'COMMIT'])
  })

  it('closes after the statements already queued', async () => {
    const { log, driver } = recorder()
    const pending = driver.exec('PRAGMA x')
    await driver.close()
    await pending
    expect(log).toEqual(['PRAGMA x', 'close'])
  })
})
