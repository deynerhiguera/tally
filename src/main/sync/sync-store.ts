import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { settleFocus, type OpenFocus, type RowToWrite } from '@shared/sync/merge'
import {
  inApplyOrder,
  keyColumns,
  rowKey,
  versionKey,
  type RowVersion,
  type SyncRow,
  type SyncValue,
} from '@shared/sync/rows'
import { SYNC_KINDS, SYNC_TABLES, type SyncKind } from '@shared/sync/tables'

/** Keys kept in the `sync_state` table. */
type StateKey = 'device_id' | 'user_id' | 'pull_cursor' | 'last_sync_at' | 'first_upload_done'

const SYNC_COLUMNS = 'changed_at, device_id, deleted_at'

interface RawRow extends Record<string, SyncValue> {
  changed_at: number
  device_id: string
  deleted_at: number | null
}

/**
 * Moves rows between the local database and sync: reads the rows written here since the last
 * push, writes pulled rows with their own versions, and keeps the sync state (device id, pull
 * cursor). Merge decisions come from `@shared/sync`; this class only runs the SQL.
 */
export class SyncStore {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get deviceId(): string {
    return this.getState('device_id') as string
  }

  getState(key: StateKey): string | null {
    const row = this.db.prepare('SELECT value FROM sync_state WHERE key = ?').get(key) as
      { value: string } | undefined
    return row?.value ?? null
  }

  setState(key: StateKey, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM sync_state WHERE key = ?').run(key)
    else
      this.db
        .prepare(
          'INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        )
        .run(key, value)
  }

  /** Rows written on this device that the cloud doesn't have yet, parents first. */
  dirtyRows(): SyncRow[] {
    return SYNC_KINDS.flatMap((kind) => this.select(kind, 'WHERE dirty = 1'))
  }

  /** After a push: clears `dirty` on the pushed rows, unless they changed again meanwhile. */
  markPushed(rows: readonly SyncRow[]): void {
    this.transaction(() => {
      for (const row of rows) {
        const { table, key } = SYNC_TABLES[row.kind]
        const where = key.map((column) => `${column} = ?`).join(' AND ')
        this.db
          .prepare(`UPDATE ${table} SET dirty = 0 WHERE ${where} AND changed_at = ? AND device_id = ?`)
          .run(
            ...(Object.values(keyColumns(row.kind, row.key)) as SQLInputValue[]),
            row.changedAt,
            row.deviceId,
          )
      }
    })
  }

  /** The local version of every synced row, by `versionKey`. */
  versions(): Map<string, RowVersion> {
    const versions = new Map<string, RowVersion>()
    for (const kind of SYNC_KINDS) {
      const { table, key } = SYNC_TABLES[kind]
      const rows = this.db
        .prepare(`SELECT ${key.join(', ')}, changed_at, device_id FROM ${table}`)
        .all() as RawRow[]
      for (const raw of rows) {
        versions.set(versionKey(kind, rowKey(kind, raw)), {
          changedAt: raw.changed_at,
          deviceId: raw.device_id,
        })
      }
    }
    return versions
  }

  /**
   * Writes pulled rows (already filtered by `rowsToApply`) in one transaction, after settling
   * focus clashes. Rows the settlement changed are written as local changes, to be pushed.
   */
  apply(rows: readonly SyncRow[]): void {
    if (rows.length === 0) return
    const stamp: RowVersion = { changedAt: this.now().getTime(), deviceId: this.deviceId }
    const settled = settleFocus(this.openFocus(), rows, stamp)
    this.transaction(() => {
      // Pulled children can arrive before their parents' newer versions; check keys at commit.
      this.db.exec('PRAGMA defer_foreign_keys = ON')
      for (const change of settled.local) {
        const { id } = keyColumns('focus_period', change.key)
        if (change.endDate === null) {
          this.db
            .prepare('UPDATE focus_periods SET deleted_at = ? WHERE id = ?')
            .run(stamp.changedAt, id ?? null)
        } else {
          this.db
            .prepare('UPDATE focus_periods SET end_date = ? WHERE id = ?')
            .run(change.endDate, id ?? null)
        }
      }
      for (const focusId of settled.removedFocusIds) {
        this.db
          .prepare('UPDATE focus_decisions SET deleted_at = ? WHERE focus_id = ? AND deleted_at IS NULL')
          .run(stamp.changedAt, focusId)
      }
      // Closed or deleted focus periods first, so the "one open focus" index never sees two.
      const ordered = inApplyOrder(settled.rows).sort(
        (a, b) => Number(isOpenFocus(a)) - Number(isOpenFocus(b)),
      )
      for (const row of ordered) this.write(row)
    })
  }

  private write(row: RowToWrite): void {
    const { table, key, columns } = SYNC_TABLES[row.kind]
    const keys = keyColumns(row.kind, row.key)
    const all = [...key, ...columns, 'changed_at', 'device_id', 'deleted_at', 'dirty']
    const values = [
      ...key.map((column) => keys[column] ?? null),
      ...columns.map((column) => row.data[column] ?? null),
      row.changedAt,
      row.deviceId,
      row.deletedAt,
      row.local ? 1 : 0,
    ]
    const updates = all
      .filter((column) => !key.includes(column))
      .map((column) => `${column} = excluded.${column}`)
    this.db
      .prepare(
        `INSERT INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})
         ON CONFLICT (${key.join(', ')}) DO UPDATE SET ${updates.join(', ')}`,
      )
      .run(...(values as SQLInputValue[]))
  }

  private openFocus(): OpenFocus[] {
    return (
      this.db
        .prepare(
          'SELECT id, start_date, changed_at, device_id FROM focus_periods WHERE end_date IS NULL AND deleted_at IS NULL',
        )
        .all() as { id: string; start_date: string; changed_at: number; device_id: string }[]
    ).map((row) => ({
      key: rowKey('focus_period', row),
      startDate: row.start_date,
      changedAt: row.changed_at,
      deviceId: row.device_id,
    }))
  }

  private select(kind: SyncKind, where: string): SyncRow[] {
    const { table, key, columns } = SYNC_TABLES[kind]
    const rows = this.db
      .prepare(`SELECT ${[...key, ...columns].join(', ')}, ${SYNC_COLUMNS} FROM ${table} ${where}`)
      .all() as RawRow[]
    return rows.map((raw) => ({
      kind,
      key: rowKey(kind, raw),
      data: Object.fromEntries(columns.map((column) => [column, raw[column] ?? null])),
      changedAt: raw.changed_at,
      deviceId: raw.device_id,
      deletedAt: raw.deleted_at,
    }))
  }

  private transaction(work: () => void): void {
    this.db.exec('BEGIN')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}

function isOpenFocus(row: SyncRow): boolean {
  return row.kind === 'focus_period' && row.deletedAt === null && (row.data['end_date'] ?? null) === null
}
