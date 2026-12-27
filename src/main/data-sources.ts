import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { SqlDatabase } from '@shared/store/sql-driver'
import { InvalidInputError } from '@shared/api/parse'
import { logicalDateOf } from '@shared/domain/date'
import { createDemoData } from '@shared/demo/demo-data'
import { openDatabase } from './db/database'
import { HabitStore } from '@shared/store/habit-store'
import { SyncStore } from '@shared/store/sync-store'
import type { SettingsStore } from './settings-store'

/**
 * Owns the real database and, while demo mode is on, a separate demo database.
 * Demo mode never reads or writes the real data: it swaps which store is active.
 * The demo database is rebuilt from fresh example data every time demo mode is turned on.
 */
export class DataSources {
  readonly real: HabitStore
  /** Sync for the real database only: the demo database never syncs. */
  readonly realSync: SyncStore
  private demoDb: SqlDatabase | null = null
  private demo: HabitStore | null = null
  /** Demo switches run one at a time, so two quick toggles can't build two demo databases. */
  private switching: Promise<void> = Promise.resolve()

  private constructor(
    private readonly dir: string,
    private readonly settings: SettingsStore,
    private readonly now: () => Date,
    private readonly realDb: SqlDatabase,
  ) {
    this.real = new HabitStore(realDb, now)
    this.realSync = new SyncStore(realDb, now)
  }

  /** Opens the real database (and the demo one when demo mode was left on). */
  static async open(
    dir: string,
    settings: SettingsStore,
    now: () => Date = () => new Date(),
  ): Promise<DataSources> {
    const sources = new DataSources(dir, settings, now, await openDatabase(join(dir, 'tally.db')))
    if (settings.get().demoMode) await sources.openDemo()
    return sources
  }

  /** The store every habit and log call goes to right now. */
  active(): HabitStore {
    return this.demo ?? this.real
  }

  isDemo(): boolean {
    return this.demo !== null
  }

  setDemo(enabled: boolean): Promise<void> {
    const next = this.switching.then(async () => {
      if (enabled === this.isDemo()) return
      if (enabled) await this.openDemo()
      else await this.closeDemo()
      this.settings.update({ demoMode: enabled })
    })
    this.switching = next.catch(() => undefined)
    return next
  }

  /** Throws when demo mode is on. Used to keep demo data out of backups and imports. */
  assertNotDemo(action: string): void {
    if (this.isDemo()) throw new InvalidInputError(`Turn off demo mode to ${action}.`)
  }

  async close(): Promise<void> {
    await this.closeDemo()
    await this.realDb.close()
  }

  private get demoPath(): string {
    return join(this.dir, 'demo.db')
  }

  /** Builds the demo database first, then switches to it, so a failure leaves the real store active. */
  private async openDemo(): Promise<void> {
    this.removeDemoFiles()
    const db = await openDatabase(this.demoPath)
    const store = new HabitStore(db, this.now)
    const { habits, logs, ...extras } = createDemoData(logicalDateOf(this.now()))
    await store.replaceAll(habits, logs, extras)
    this.demoDb = db
    this.demo = store
  }

  private async closeDemo(): Promise<void> {
    const db = this.demoDb
    this.demoDb = null
    this.demo = null
    await db?.close()
    this.removeDemoFiles()
  }

  private removeDemoFiles(): void {
    for (const suffix of ['', '-wal', '-shm']) rmSync(this.demoPath + suffix, { force: true })
  }
}
