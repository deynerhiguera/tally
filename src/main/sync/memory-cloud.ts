import { isNewer, versionKey, type SyncRow } from '@shared/sync/rows'
import type { PullResult, SyncAccount, SyncRemote } from '@shared/cloud/supabase-remote'

type StoredRow = SyncRow & { syncedAt: string }

/**
 * An in-memory stand-in for the Supabase project, for tests: one shared table with the same
 * rules as supabase/migrations (`tally_push_rows` keeps the newer version; `synced_at` is the
 * server's clock, ticking forward on every write). Each device gets its own `remote()`.
 */
export class MemoryCloud {
  readonly rows = new Map<string, StoredRow>()
  private clock = Date.parse('2026-12-26T12:00:00.000Z')
  private readonly users = new Map([['me@example.com', { password: 'secret1', userId: 'user-1' }]])
  /** Set to make the next call fail, e.g. a network error. */
  failNext: Error | null = null

  remote(): SyncRemote & { signedIn: SyncAccount | null } {
    const remote: SyncRemote & { signedIn: SyncAccount | null } = {
      signedIn: null,
      account: async () => remote.signedIn,
      signIn: async (email, password) => {
        this.guard()
        const user = this.users.get(email)
        if (!user || user.password !== password) throw new Error('Invalid login credentials')
        remote.signedIn = { userId: user.userId, email }
        return remote.signedIn
      },
      signOut: async () => {
        remote.signedIn = null
      },
      pull: async (since): Promise<PullResult> => {
        this.guard()
        const rows = [...this.rows.values()]
          .filter((row) => since === null || row.syncedAt > since)
          .sort((a, b) => a.syncedAt.localeCompare(b.syncedAt))
        return { rows: rows.map(withoutStamp), syncedAt: rows.map((row) => row.syncedAt) }
      },
      push: async (rows) => {
        this.guard()
        for (const row of rows) {
          const id = versionKey(row.kind, row.key)
          if (isNewer(row, this.rows.get(id))) this.rows.set(id, { ...row, syncedAt: this.tick() })
        }
      },
      serverTime: async () => new Date(this.clock).toISOString(),
    }
    return remote
  }

  private guard(): void {
    const error = this.failNext
    this.failNext = null
    if (error) throw error
  }

  private tick(): string {
    this.clock += 1_000
    return new Date(this.clock).toISOString()
  }
}

function withoutStamp(row: StoredRow): SyncRow {
  const copy: Partial<StoredRow> = { ...row }
  delete copy.syncedAt
  return copy as SyncRow
}
