import { SYNC_KINDS, SYNC_TABLES, type SyncKind } from './tables'

/** A column value as SQLite and JSON both carry it. */
export type SyncValue = string | number | null

/** Who wrote a row, and when (device clock, milliseconds). Decides last-write-wins. */
export interface RowVersion {
  changedAt: number
  deviceId: string
}

/** One synced row: the same shape locally and in the cloud. */
export interface SyncRow extends RowVersion {
  kind: SyncKind
  /** `rowKey` of its key columns. */
  key: string
  /** Every non-key column (see `SYNC_TABLES`). A tombstone keeps its last values. */
  data: Record<string, SyncValue>
  /** When it was deleted (milliseconds), or null while it exists. */
  deletedAt: number | null
}

/** The key of a row: its key column values, in order, as a JSON array. */
export function rowKey(kind: SyncKind, values: Readonly<Record<string, SyncValue>>): string {
  return JSON.stringify(SYNC_TABLES[kind].key.map((column) => values[column] ?? null))
}

/** The key column values of a key made by `rowKey`, by column name. */
export function keyColumns(kind: SyncKind, key: string): Record<string, SyncValue> {
  const values = JSON.parse(key) as SyncValue[]
  return Object.fromEntries(SYNC_TABLES[kind].key.map((column, i) => [column, values[i] ?? null]))
}

/** One id for a row across kinds, for maps of versions. */
export function versionKey(kind: SyncKind, key: string): string {
  return `${kind}:${key}`
}

/**
 * Orders two versions: the later `changedAt` wins; on a tie, the larger device id, so every
 * device and the server pick the same winner. Negative when `a` is older.
 */
export function compareVersions(a: RowVersion, b: RowVersion): number {
  if (a.changedAt !== b.changedAt) return a.changedAt < b.changedAt ? -1 : 1
  if (a.deviceId === b.deviceId) return 0
  return a.deviceId < b.deviceId ? -1 : 1
}

/** True when `candidate` should replace `current` (or there is no current version). */
export function isNewer(candidate: RowVersion, current: RowVersion | undefined): boolean {
  return current === undefined || compareVersions(candidate, current) > 0
}

/** Rows sorted parents first (`SYNC_KINDS` order), then by key, so writes never point at missing rows. */
export function inApplyOrder<T extends Pick<SyncRow, 'kind' | 'key'>>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) => SYNC_KINDS.indexOf(a.kind) - SYNC_KINDS.indexOf(b.kind) || a.key.localeCompare(b.key),
  )
}
