import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { InvalidInputError } from '@shared/api/parse'
import { openDatabase } from '../main/db/database'
import { HabitStore } from '@shared/store/habit-store'
import { SettingsStore } from '../main/settings-store'

/** Which database a call used: the real data, or the demo data while demo mode is on. */
export type DataSourceName = 'real' | 'demo'

/** Runs `fn` against the store the app is using right now. */
export type WithStore = <T>(fn: (store: HabitStore, source: DataSourceName) => Promise<T>) => Promise<T>

/**
 * Opens the database for one call and closes it again. Settings are read on every call, so
 * turning demo mode on or off in the app takes effect at once, and a demo database that the
 * app deletes is never kept open. While demo mode is on, the real data is never touched.
 */
export function createStoreAccess(dir: string, now: () => Date = () => new Date()): WithStore {
  return async (fn) => {
    const demo = new SettingsStore(dir).get().demoMode
    const path = join(dir, demo ? 'demo.db' : 'tally.db')
    if (demo && !existsSync(path)) {
      throw new InvalidInputError('Demo mode is on but the demo data is missing. Open Tally to rebuild it.')
    }
    const db = await openDatabase(path)
    try {
      return await fn(new HabitStore(db, now), demo ? 'demo' : 'real')
    } finally {
      await db.close()
    }
  }
}
