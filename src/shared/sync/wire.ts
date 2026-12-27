import type { SyncRow, SyncValue } from './rows'
import { SYNC_KINDS, type SyncKind } from './tables'

/** A row as the cloud table stores it (`tally_rows`, see supabase/migrations). */
export interface WireRow {
  kind: string
  key: string
  data: Record<string, SyncValue>
  changed_at: number
  device_id: string
  deleted_at: number | null
}

/** A pulled row also carries the server's stamp, which moves the pull cursor. */
export interface PulledWireRow extends WireRow {
  synced_at: string
}

export function toWire(row: SyncRow): WireRow {
  return {
    kind: row.kind,
    key: row.key,
    data: row.data,
    changed_at: row.changedAt,
    device_id: row.deviceId,
    deleted_at: row.deletedAt,
  }
}

const isKind = (kind: unknown): kind is SyncKind => SYNC_KINDS.includes(kind as SyncKind)
const isValue = (value: unknown): value is SyncValue =>
  value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))

/**
 * A pulled row, checked: the cloud is shared by every device and app version, so a row of a
 * kind this version doesn't know (from a newer app) or with a bad shape is skipped (null), never
 * written. Postgres returns `bigint` columns as numbers or strings, so both are accepted.
 */
export function fromWire(raw: unknown): SyncRow | null {
  if (typeof raw !== 'object' || raw === null) return null
  const row = raw as Record<string, unknown>
  const changedAt = Number(row['changed_at'])
  const deletedAt = row['deleted_at'] === null ? null : Number(row['deleted_at'])
  const data = row['data']
  if (
    !isKind(row['kind']) ||
    typeof row['key'] !== 'string' ||
    typeof row['device_id'] !== 'string' ||
    !Number.isSafeInteger(changedAt) ||
    (deletedAt !== null && !Number.isSafeInteger(deletedAt)) ||
    typeof data !== 'object' ||
    data === null ||
    Array.isArray(data) ||
    !Object.values(data).every(isValue)
  ) {
    return null
  }
  return {
    kind: row['kind'],
    key: row['key'],
    data: data as Record<string, SyncValue>,
    changedAt,
    deviceId: row['device_id'],
    deletedAt,
  }
}
