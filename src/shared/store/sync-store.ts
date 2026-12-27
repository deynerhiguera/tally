import { settleFocus, type OpenFocus, type RowToWrite } from '../sync/merge'
import {
  inApplyOrder,
  keyColumns,
  rowKey,
  versionKey,
  type RowVersion,
  type SyncRow,
  type SyncValue,
} from '../sync/rows'
import { SYNC_KINDS, SYNC_TABLES, type SyncKind } from '../sync/tables'
import type { SqlDriver, SqlValue } from './sql-driver'

/** Keys kept in the `sync_state` table. */
export type StateKey = 'device_id' | 'user_id' | 'pull_cursor' | 'last_sync_at' | 'first_upload_done'

const SYNC_COLUMNS = 'changed_at, device_id, deleted_at'

interface RawRow extends Record<string, SyncValue> {
  changed_at: number
  device_id: string
  deleted_at: number | null
}

/**
 * Moves rows between the local database and sync: reads the rows written here since the last
 * push, writes pulled rows with their own versions, and keeps the sync state (device id, pull
 * cursor). Merge decisions come from `../sync`; this class only runs the SQL.
 */
export class SyncStore {
  constructor(
    private readonly db: SqlDriver,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async deviceId(q: SqlDriver = this.db): Promise<string> {
    return (await this.getState('device_id', q)) as string
  }

  async getState(key: StateKey, q: SqlDriver = this.db): Promise<string | null> {
    const row = await q.get<{ value: string }>('SELECT value FROM sync_state WHERE key = ?', [key])
    return row?.value ?? null
  }

  async setState(key: StateKey, value: string | null): Promise<void> {
    if (value === null) await this.db.run('DELETE FROM sync_state WHERE key = ?', [key])
    else
      await this.db.run(
        'INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value',
        [key, value],
      )
  }

  /** Rows written on this device that the cloud doesn't have yet, parents first. */
  dirtyRows(): Promise<SyncRow[]> {
    return this.db.transaction(async (tx) => {
      const rows: SyncRow[] = []
      for (const kind of SYNC_KINDS) rows.push(...(await select(tx, kind, 'WHERE dirty = 1')))
      return rows
    })
  }

  /** After a push: clears `dirty` on the pushed rows, unless they changed again meanwhile. */
  markPushed(rows: readonly SyncRow[]): Promise<void> {
    return this.db.transaction(async (tx) => {
      for (const row of rows) {
        const { table, key } = SYNC_TABLES[row.kind]
        const where = key.map((column) => `${column} = ?`).join(' AND ')
        await tx.run(`UPDATE ${table} SET dirty = 0 WHERE ${where} AND changed_at = ? AND device_id = ?`, [
          ...(Object.values(keyColumns(row.kind, row.key)) as SqlValue[]),
          row.changedAt,
          row.deviceId,
        ])
      }
    })
  }

  /** The local version of every synced row, by `versionKey`. */
  versions(): Promise<Map<string, RowVersion>> {
    return this.db.transaction(async (tx) => {
      const versions = new Map<string, RowVersion>()
      for (const kind of SYNC_KINDS) {
        const { table, key } = SYNC_TABLES[kind]
        const rows = await tx.all<RawRow>(`SELECT ${key.join(', ')}, changed_at, device_id FROM ${table}`)
        for (const raw of rows) {
          versions.set(versionKey(kind, rowKey(kind, raw)), {
            changedAt: raw.changed_at,
            deviceId: raw.device_id,
          })
        }
      }
      return versions
    })
  }

  /**
   * Writes pulled rows (already filtered by `rowsToApply`) in one transaction, after settling
   * focus clashes. Rows the settlement changed are written as local changes, to be pushed.
   */
  async apply(rows: readonly SyncRow[]): Promise<void> {
    if (rows.length === 0) return
    await this.db.transaction(async (tx) => {
      const stamp: RowVersion = { changedAt: this.now().getTime(), deviceId: await this.deviceId(tx) }
      const settled = settleFocus(await openFocus(tx), rows, stamp)
      // Pulled children can arrive before their parents' newer versions; check keys at commit.
      await tx.exec('PRAGMA defer_foreign_keys = ON')
      for (const change of settled.local) {
        const { id } = keyColumns('focus_period', change.key)
        if (change.endDate === null) {
          await tx.run('UPDATE focus_periods SET deleted_at = ? WHERE id = ?', [stamp.changedAt, id ?? null])
        } else {
          await tx.run('UPDATE focus_periods SET end_date = ? WHERE id = ?', [change.endDate, id ?? null])
        }
      }
      for (const focusId of settled.removedFocusIds) {
        await tx.run('UPDATE focus_decisions SET deleted_at = ? WHERE focus_id = ? AND deleted_at IS NULL', [
          stamp.changedAt,
          focusId,
        ])
      }
      // Closed or deleted focus periods first, so the "one open focus" index never sees two.
      const ordered = inApplyOrder(settled.rows).sort(
        (a, b) => Number(isOpenFocus(a)) - Number(isOpenFocus(b)),
      )
      for (const row of ordered) await write(tx, row)
    })
  }
}

async function write(q: SqlDriver, row: RowToWrite): Promise<void> {
  const { table, key, columns } = SYNC_TABLES[row.kind]
  const keys = keyColumns(row.kind, row.key)
  const all = [...key, ...columns, 'changed_at', 'device_id', 'deleted_at', 'dirty']
  const values: SqlValue[] = [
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
  await q.run(
    `INSERT INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})
     ON CONFLICT (${key.join(', ')}) DO UPDATE SET ${updates.join(', ')}`,
    values,
  )
}

async function openFocus(q: SqlDriver): Promise<OpenFocus[]> {
  const rows = await q.all<{ id: string; start_date: string; changed_at: number; device_id: string }>(
    'SELECT id, start_date, changed_at, device_id FROM focus_periods WHERE end_date IS NULL AND deleted_at IS NULL',
  )
  return rows.map((row) => ({
    key: rowKey('focus_period', row),
    startDate: row.start_date,
    changedAt: row.changed_at,
    deviceId: row.device_id,
  }))
}

async function select(q: SqlDriver, kind: SyncKind, where: string): Promise<SyncRow[]> {
  const { table, key, columns } = SYNC_TABLES[kind]
  const rows = await q.all<RawRow>(
    `SELECT ${[...key, ...columns].join(', ')}, ${SYNC_COLUMNS} FROM ${table} ${where}`,
  )
  return rows.map((raw) => ({
    kind,
    key: rowKey(kind, raw),
    data: Object.fromEntries(columns.map((column) => [column, raw[column] ?? null])),
    changedAt: raw.changed_at,
    deviceId: raw.device_id,
    deletedAt: raw.deleted_at,
  }))
}

function isOpenFocus(row: SyncRow): boolean {
  return row.kind === 'focus_period' && row.deletedAt === null && (row.data['end_date'] ?? null) === null
}
