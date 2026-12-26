import type { SyncRow } from './rows'
import { SYNC_KIND_LABELS, SYNC_KINDS, type SyncKind } from './tables'

/** What one table will upload: rows that exist, and deletions. */
export interface UploadCount {
  kind: SyncKind
  label: string
  rows: number
  deleted: number
}

/** Rows to upload per table, in `SYNC_KINDS` order, for the first-sync dry run. Empty tables are left out. */
export function summarizeUpload(rows: readonly SyncRow[]): UploadCount[] {
  return SYNC_KINDS.flatMap((kind) => {
    const ofKind = rows.filter((row) => row.kind === kind)
    if (ofKind.length === 0) return []
    const deleted = ofKind.filter((row) => row.deletedAt !== null).length
    return [{ kind, label: SYNC_KIND_LABELS[kind], rows: ofKind.length - deleted, deleted }]
  })
}

/**
 * Pulls start this long before the last cursor: the server stamps rows when they are written,
 * and a slow transaction can commit a slightly older stamp after a pull already read past it.
 * Re-reading a row is harmless (same version, skipped).
 */
export const PULL_OVERLAP_MS = 60_000

/** Where the next pull starts: the cursor minus the overlap, or null (everything) before the first pull. */
export function pullFrom(cursor: string | null): string | null {
  if (cursor === null) return null
  return new Date(Date.parse(cursor) - PULL_OVERLAP_MS).toISOString()
}

/** The latest server stamp among pulled rows, or the old cursor when nothing came. */
export function nextCursor(cursor: string | null, syncedAt: readonly string[]): string | null {
  return syncedAt.reduce<string | null>(
    (latest, stamp) => (latest === null || Date.parse(stamp) > Date.parse(latest) ? stamp : latest),
    cursor,
  )
}

/** A device clock this far from the server's gets a warning: its edits may win or lose unexpectedly. */
export const CLOCK_SKEW_WARNING_MS = 5 * 60_000

/** A warning when the device clock is off the server's by more than `CLOCK_SKEW_WARNING_MS`, else null. */
export function clockSkewWarning(serverTime: string, deviceTime: number): string | null {
  const skew = deviceTime - Date.parse(serverTime)
  if (Math.abs(skew) <= CLOCK_SKEW_WARNING_MS) return null
  const minutes = Math.round(Math.abs(skew) / 60_000)
  return `This device's clock is ${minutes} minutes ${skew > 0 ? 'ahead of' : 'behind'} the server. Set the time automatically so the newest edit wins.`
}

/** What went wrong, as the sync service reports it (from Supabase or the network). */
export interface SyncFailure {
  message?: string
  status?: number
  code?: string
}

/** A short message for Settings: what failed and what to do. */
export function syncErrorMessage(failure: SyncFailure): string {
  const message = failure.message ?? ''
  if (/fetch failed|network|ENOTFOUND|ECONNREFUSED|ETIMEDOUT|Failed to fetch/i.test(message)) {
    return 'Could not reach Supabase. Check your internet connection and the project URL.'
  }
  if (/invalid login credentials/i.test(message)) return 'Wrong email or password.'
  if (/email not confirmed/i.test(message)) return 'Confirm your email first: Supabase sent you a link.'
  if (failure.status === 401 || /jwt|invalid api key|session/i.test(message)) {
    return 'Your session expired or the anon key is wrong. Sign in again.'
  }
  if (failure.code === '42501' || /row-level security/i.test(message)) {
    return 'Supabase refused the rows (row level security). Run supabase/schema.sql again.'
  }
  if (
    failure.code === '42P01' ||
    failure.code === 'PGRST202' ||
    /does not exist|could not find/i.test(message)
  ) {
    return 'The Tally tables are missing in Supabase. Run supabase/schema.sql in the SQL editor.'
  }
  return message === '' ? 'Sync failed.' : `Sync failed: ${message}`
}
