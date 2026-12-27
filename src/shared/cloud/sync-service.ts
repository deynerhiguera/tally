import {
  FIRST_UPLOAD_CONFIRMATION,
  type FirstUploadPreview,
  type SyncConfig,
  type SyncStatus,
} from '../api/tally-api'
import { InvalidInputError } from '../api/parse'
import { rowsToApply } from '../sync/merge'
import {
  clockSkewWarning,
  nextCursor,
  pullFrom,
  summarizeUpload,
  syncErrorMessage,
  type SyncFailure,
} from '../sync/status'
import type { SyncAccount, SyncRemote } from '@shared/cloud/supabase-remote'
import type { SyncStore } from '../store/sync-store'

export interface SyncSettings {
  get(): { syncUrl: string; syncAnonKey: string }
  update(change: { syncUrl: string; syncAnonKey: string }): void
}

export interface SyncDeps {
  /** The real database's sync store. Demo data has none: it never syncs. */
  store: SyncStore
  isDemo: () => boolean
  settings: SyncSettings
  /** Builds the cloud client for a project; called again when the project changes. */
  createRemote: (config: SyncConfig) => SyncRemote
  /** Forgets the saved session (when the project changes). */
  clearSession: () => void | Promise<void>
  /** Writes a backup of the real data before the first upload; returns its path. */
  writeBackup: () => Promise<string>
  /** Called after the status changed; `dataChanged` when pulled rows were written, so windows reload. */
  onChanged: (dataChanged: boolean) => void
  now?: () => Date
}

/** A message the UI can show as is. */
export class SyncError extends InvalidInputError {
  override name = 'SyncError'
}

/**
 * Runs sync for the real database: pull what other devices wrote, merge it (last write wins,
 * rules in `@shared/sync`), then push what was written here. One sync at a time. Demo mode
 * never syncs, and the first upload of this device's data waits for a dry run and the user
 * typing FIRST_UPLOAD_CONFIRMATION.
 */
export class SyncService {
  private remote: SyncRemote | null = null
  private running: Promise<SyncStatus> | null = null
  private error: string | null = null
  private warning: string | null = null
  private previewed = false
  private readonly now: () => Date

  constructor(private readonly deps: SyncDeps) {
    this.now = deps.now ?? (() => new Date())
  }

  async status(): Promise<SyncStatus> {
    const { syncUrl } = this.deps.settings.get()
    const url = syncUrl === '' ? null : syncUrl
    // Demo mode: nothing about the real data is read.
    if (this.deps.isDemo()) {
      const off = { available: false, url, email: null, lastSyncAt: null, pending: 0 }
      return { ...off, needsFirstUpload: false, syncing: false, error: null, warning: null }
    }
    const account = await this.account()
    const store = this.deps.store
    const pending = (await store.dirtyRows()).length
    return {
      available: true,
      url,
      email: account?.email ?? null,
      lastSyncAt: await store.getState('last_sync_at'),
      pending,
      needsFirstUpload: account !== null && (await this.needsFirstUpload(account, pending)),
      syncing: this.running !== null,
      error: this.error,
      warning: this.warning,
    }
  }

  async configure(config: SyncConfig): Promise<SyncStatus> {
    const current = this.deps.settings.get()
    if (current.syncUrl !== config.url || current.syncAnonKey !== config.anonKey) {
      // Another project: its data is unrelated, so start over (sign in, first upload, full pull).
      await this.deps.clearSession()
      await this.forgetAccount()
      this.deps.settings.update({ syncUrl: config.url, syncAnonKey: config.anonKey })
      this.remote = null
    }
    this.error = null
    return this.status()
  }

  async signIn(email: string, password: string): Promise<SyncStatus> {
    try {
      const account = await this.client().signIn(email, password)
      const store = this.deps.store
      if ((await store.getState('user_id')) !== account.userId) {
        await this.forgetAccount()
        await store.setState('user_id', account.userId)
      }
      this.error = null
    } catch (error) {
      throw new SyncError(syncErrorMessage(error as SyncFailure))
    }
    this.deps.onChanged(false)
    return this.status()
  }

  async signOut(): Promise<SyncStatus> {
    if (this.remote) await this.remote.signOut().catch(() => undefined)
    await this.deps.clearSession()
    this.error = null
    this.warning = null
    this.deps.onChanged(false)
    return this.status()
  }

  /** Writes a backup and counts what the first upload will send. Nothing is uploaded. */
  async previewFirstUpload(): Promise<FirstUploadPreview> {
    this.assertNotDemo()
    if (!(await this.account())) throw new SyncError('Sign in first.')
    const backupPath = await this.deps.writeBackup()
    this.previewed = true
    return { backupPath, counts: summarizeUpload(await this.deps.store.dirtyRows()) }
  }

  /**
   * Syncs now. A manual sync reports problems by throwing; an automatic one (`auto`) skips
   * quietly when it can't run (demo mode, signed out, first upload not confirmed) and keeps
   * any error for Settings.
   */
  syncNow(confirmation?: string, { auto = false } = {}): Promise<SyncStatus> {
    if (this.running) return this.running
    this.running = this.run(confirmation, auto).finally(() => {
      this.running = null
    })
    return this.running
  }

  private async run(confirmation: string | undefined, auto: boolean): Promise<SyncStatus> {
    const skip = async (message: string): Promise<SyncStatus> => {
      if (auto) return this.status()
      throw new SyncError(message)
    }
    if (this.deps.isDemo()) return skip('Turn off demo mode to sync. Demo data never syncs.')
    if (this.deps.settings.get().syncUrl === '') return skip('Add your Supabase project first.')
    const account = await this.account()
    if (!account) return skip('Sign in to sync.')
    const store = this.deps.store
    const firstUpload = await this.needsFirstUpload(account, (await store.dirtyRows()).length)
    if (firstUpload && (!this.previewed || confirmation !== FIRST_UPLOAD_CONFIRMATION)) {
      return skip(`Review the dry run, then type "${FIRST_UPLOAD_CONFIRMATION}" to upload your data.`)
    }

    let dataChanged = false
    try {
      const remote = this.client()
      const cursor = await store.getState('pull_cursor')
      const pulled = await remote.pull(pullFrom(cursor))
      // Demo mode may have been turned on while waiting: the real data is then off limits.
      if (this.deps.isDemo()) return this.status()
      const incoming = rowsToApply(pulled.rows, await store.versions())
      await store.apply(incoming)
      dataChanged = incoming.length > 0
      const outgoing = await store.dirtyRows()
      await remote.push(outgoing)
      await store.markPushed(outgoing)
      await store.setState('pull_cursor', nextCursor(cursor, pulled.syncedAt))
      await store.setState('last_sync_at', this.now().toISOString())
      await store.setState('first_upload_done', account.userId)
      this.warning = clockSkewWarning(await remote.serverTime(), this.now().getTime())
      this.error = null
    } catch (error) {
      this.error = syncErrorMessage(error as SyncFailure)
      this.deps.onChanged(dataChanged)
      if (auto) return this.status()
      throw new SyncError(this.error)
    }
    this.deps.onChanged(dataChanged)
    return this.status()
  }

  /**
   * The first sync of this device's data into an account uploads it, so it waits for a dry run
   * and a confirmation. A device with nothing to upload yet (a new phone) just pulls.
   */
  private async needsFirstUpload(account: SyncAccount, pending: number): Promise<boolean> {
    return pending > 0 && (await this.deps.store.getState('first_upload_done')) !== account.userId
  }

  private async account(): Promise<SyncAccount | null> {
    if (this.deps.settings.get().syncUrl === '') return null
    try {
      return await this.client().account()
    } catch {
      return null
    }
  }

  /** A new account or project: pull everything again and ask before the first upload. */
  private async forgetAccount(): Promise<void> {
    const store = this.deps.store
    for (const key of ['user_id', 'pull_cursor', 'first_upload_done', 'last_sync_at'] as const) {
      await store.setState(key, null)
    }
    this.previewed = false
  }

  private client(): SyncRemote {
    const { syncUrl, syncAnonKey } = this.deps.settings.get()
    this.remote ??= this.deps.createRemote({ url: syncUrl, anonKey: syncAnonKey })
    return this.remote
  }

  private assertNotDemo(): void {
    if (this.deps.isDemo()) throw new SyncError('Turn off demo mode to sync. Demo data never syncs.')
  }
}
