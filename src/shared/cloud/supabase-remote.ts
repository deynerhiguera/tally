import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { SyncConfig } from '../api/tally-api'
import type { SyncRow } from '../sync/rows'
import { fromWire, toWire } from '../sync/wire'

/** Where supabase-js keeps the session: an encrypted file on the Mac, app preferences on Android. */
export interface SessionStorage {
  getItem(key: string): string | null | Promise<string | null>
  setItem(key: string, value: string): void | Promise<void>
  removeItem(key: string): void | Promise<void>
  /** Forgets everything stored, after signing out. */
  clear(): void | Promise<void>
}

/** A signed-in account. */
export interface SyncAccount {
  userId: string
  email: string
}

/** What a pull brings: the rows this app understands and every server stamp seen. */
export interface PullResult {
  rows: SyncRow[]
  syncedAt: string[]
}

/** The cloud side of sync. Supabase in the app; a fake in tests. */
export interface SyncRemote {
  account(): Promise<SyncAccount | null>
  signIn(email: string, password: string): Promise<SyncAccount>
  signOut(): Promise<void>
  /** Rows written by any device after `since` (a server stamp), or all of them when null. */
  pull(since: string | null): Promise<PullResult>
  /** Upserts rows; the server keeps whichever version is newer (see supabase/migrations). */
  push(rows: readonly SyncRow[]): Promise<void>
  /** The server's clock, to warn about a device clock that is off. */
  serverTime(): Promise<string>
}

/** Rows per request, both ways. */
const PAGE_SIZE = 500

/** Errors from supabase-js keep their status and Postgres code for `syncErrorMessage`. */
export class RemoteError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(message)
    this.name = 'RemoteError'
  }
}

function check<T>(result: { data: T; error: { message: string; status?: number; code?: string } | null }): T {
  if (result.error) throw new RemoteError(result.error.message, result.error.status, result.error.code)
  return result.data
}

/** Talks to the user's own Supabase project with the anon key; row level security scopes every row to them. */
export function createSupabaseRemote(config: SyncConfig, storage: SessionStorage): SyncRemote {
  const client: SupabaseClient = createClient(config.url, config.anonKey, {
    auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  })

  return {
    async account() {
      const { data } = await client.auth.getSession()
      const user = data.session?.user
      return user ? { userId: user.id, email: user.email ?? '' } : null
    },

    async signIn(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password })
      if (error) throw new RemoteError(error.message, error.status, error.code)
      return { userId: data.user.id, email: data.user.email ?? email }
    },

    async signOut() {
      await client.auth.signOut({ scope: 'local' })
      await storage.clear()
    },

    async pull(since) {
      const result: PullResult = { rows: [], syncedAt: [] }
      for (let from = 0; ; from += PAGE_SIZE) {
        let query = client
          .from('tally_rows')
          .select('kind, key, data, changed_at, device_id, deleted_at, synced_at')
          .order('synced_at')
          .order('kind')
          .order('key')
          .range(from, from + PAGE_SIZE - 1)
        if (since !== null) query = query.gt('synced_at', since)
        const page = check(await query) as { synced_at: string }[]
        for (const raw of page) {
          result.syncedAt.push(raw.synced_at)
          const row = fromWire(raw)
          if (row) result.rows.push(row)
        }
        if (page.length < PAGE_SIZE) return result
      }
    },

    async push(rows) {
      for (let from = 0; from < rows.length; from += PAGE_SIZE) {
        check(await client.rpc('tally_push_rows', { rows: rows.slice(from, from + PAGE_SIZE).map(toWire) }))
      }
    },

    async serverTime() {
      return check(await client.rpc('tally_server_time')) as string
    },
  }
}
