import {
  compareVersions,
  inApplyOrder,
  isNewer,
  keyColumns,
  versionKey,
  type RowVersion,
  type SyncRow,
} from './rows'

/**
 * Pulled rows that should overwrite the local ones: the newest version of each row (a pull can
 * repeat a row), kept only when it is newer than the local version or the row is missing here.
 * Equal versions (our own push coming back) are skipped. Parents come first.
 */
export function rowsToApply(remote: readonly SyncRow[], local: ReadonlyMap<string, RowVersion>): SyncRow[] {
  const newest = new Map<string, SyncRow>()
  for (const row of remote) {
    const id = versionKey(row.kind, row.key)
    if (isNewer(row, newest.get(id))) newest.set(id, row)
  }
  return inApplyOrder(
    [...newest.values()].filter((row) => isNewer(row, local.get(versionKey(row.kind, row.key)))),
  )
}

/** An open focus period (no end date, not deleted), with the version that last wrote it. */
export interface OpenFocus extends RowVersion {
  key: string
  startDate: string
}

/** A pulled row to write, and whether it became a local change that must be pushed back. */
export interface RowToWrite extends SyncRow {
  /** True when the merge changed it here, so it is a new local write (dirty). */
  local: boolean
}

export interface FocusSettlement {
  rows: RowToWrite[]
  /** Local open periods that lose: end them on `endDate`, or delete them when `endDate` is null. */
  local: { key: string; endDate: string | null }[]
  /** Focus ids deleted by the settlement: their decisions go too. */
  removedFocusIds: string[]
}

/**
 * Keeps at most one open focus period after a pull, like `setFocus` does on one device: the
 * newest write wins; a losing period ends the day the winner starts, or is deleted when it
 * started on or after that day. A change made to a pulled row is stamped with `stamp`, so it
 * syncs back to the other devices.
 */
export function settleFocus(
  localOpen: readonly OpenFocus[],
  rows: readonly SyncRow[],
  stamp: RowVersion,
): FocusSettlement {
  const open = new Map(localOpen.map((period) => [period.key, period]))
  for (const row of rows) {
    if (row.kind !== 'focus_period') continue
    if (row.deletedAt !== null || (row.data['end_date'] ?? null) !== null) open.delete(row.key)
    else open.set(row.key, { ...row, startDate: String(row.data['start_date']) })
  }
  const written: RowToWrite[] = rows.map((row) => ({ ...row, local: false }))
  const settlement: FocusSettlement = { rows: written, local: [], removedFocusIds: [] }
  const [winner, ...losers] = [...open.values()].sort((a, b) => compareVersions(b, a))
  if (!winner) return settlement
  for (const loser of losers) {
    const endDate = loser.startDate < winner.startDate ? winner.startDate : null
    if (endDate === null) settlement.removedFocusIds.push(String(keyColumns('focus_period', loser.key)['id']))
    const pulled = written.findIndex((row) => row.kind === 'focus_period' && row.key === loser.key)
    const row = written[pulled]
    if (row) {
      written[pulled] = {
        ...row,
        ...stamp,
        data: endDate === null ? row.data : { ...row.data, end_date: endDate },
        deletedAt: endDate === null ? stamp.changedAt : null,
        local: true,
      }
    } else {
      settlement.local.push({ key: loser.key, endDate })
    }
  }
  return settlement
}
