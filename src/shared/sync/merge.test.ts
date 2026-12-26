import { describe, expect, it } from 'vitest'
import { rowsToApply, settleFocus, type OpenFocus } from './merge'
import {
  compareVersions,
  inApplyOrder,
  isNewer,
  keyColumns,
  rowKey,
  versionKey,
  type RowVersion,
  type SyncRow,
} from './rows'
import type { SyncKind } from './tables'

const MAC = 'mac-device'
const PHONE = 'phone-device'

function row(kind: SyncKind, key: string, changedAt: number, extra: Partial<SyncRow> = {}): SyncRow {
  return { kind, key, data: {}, changedAt, deviceId: MAC, deletedAt: null, ...extra }
}
const versions = (...rows: SyncRow[]) =>
  new Map<string, RowVersion>(rows.map((r) => [versionKey(r.kind, r.key), r]))

describe('row keys', () => {
  it('builds a key from the key columns, in order, and reads it back', () => {
    const key = rowKey('log', { date: '2026-12-10', habit_id: 'ball', value: '{}' })
    expect(key).toBe('["ball","2026-12-10"]')
    expect(keyColumns('log', key)).toEqual({ habit_id: 'ball', date: '2026-12-10' })
    expect(rowKey('habit', {})).toBe('[null]')
    expect(keyColumns('focus_decision', '["f1"]')).toEqual({ focus_id: 'f1', month: null })
  })
})

describe('compareVersions', () => {
  it('lets the latest change win and breaks ties by device id', () => {
    expect(compareVersions({ changedAt: 1, deviceId: MAC }, { changedAt: 2, deviceId: MAC })).toBe(-1)
    expect(compareVersions({ changedAt: 2, deviceId: MAC }, { changedAt: 1, deviceId: PHONE })).toBe(1)
    expect(compareVersions({ changedAt: 5, deviceId: MAC }, { changedAt: 5, deviceId: PHONE })).toBe(-1)
    expect(compareVersions({ changedAt: 5, deviceId: PHONE }, { changedAt: 5, deviceId: MAC })).toBe(1)
    expect(compareVersions({ changedAt: 5, deviceId: MAC }, { changedAt: 5, deviceId: MAC })).toBe(0)
    expect(isNewer({ changedAt: 1, deviceId: MAC }, undefined)).toBe(true)
  })
})

describe('inApplyOrder', () => {
  it('puts parents first, then sorts by key', () => {
    const rows = [row('log', 'b', 1), row('habit', 'h', 1), row('log', 'a', 1), row('goal', 'g', 1)]
    expect(inApplyOrder(rows).map((r) => `${r.kind}:${r.key}`)).toEqual([
      'goal:g',
      'habit:h',
      'log:a',
      'log:b',
    ])
  })
})

describe('rowsToApply', () => {
  it('applies rows that are new here or newer than the local version', () => {
    const local = versions(row('log', 'old', 100), row('log', 'same', 200))
    const pulled = [row('log', 'old', 150), row('log', 'same', 200), row('log', 'new', 50)]
    expect(rowsToApply(pulled, local).map((r) => r.key)).toEqual(['new', 'old'])
  })

  it('keeps a newer local edit made offline (it is pushed instead)', () => {
    const local = versions(row('log', 'k', 300, { deviceId: MAC }))
    expect(rowsToApply([row('log', 'k', 250, { deviceId: PHONE })], local)).toEqual([])
  })

  it('takes the newest copy when a pull repeats a row', () => {
    const pulled = [row('log', 'k', 300), row('log', 'k', 100), row('log', 'k', 200)]
    expect(rowsToApply(pulled, new Map())).toEqual([row('log', 'k', 300)])
  })

  it('applies a newer tombstone, so a deleted row stays deleted', () => {
    const local = versions(row('goal', 'g', 100))
    const tombstone = row('goal', 'g', 200, { deletedAt: 200, deviceId: PHONE })
    expect(rowsToApply([tombstone], local)).toEqual([tombstone])
  })

  it('lets a later edit bring a deleted row back', () => {
    const local = versions(row('review', 'w', 200, { deletedAt: 200 }))
    expect(rowsToApply([row('review', 'w', 300, { deviceId: PHONE })], local)).toHaveLength(1)
  })

  it('decides by the stored clock values, whatever the device clocks say now', () => {
    // The phone's clock runs 10 minutes behind: its edit made after the Mac's still has an
    // older stamp and loses. The Settings warning (clockSkewWarning) points this out.
    const local = versions(row('log', 'k', 1_000_000, { deviceId: MAC }))
    const phoneEdit = row('log', 'k', 1_000_000 - 10 * 60_000 + 5_000, { deviceId: PHONE })
    expect(rowsToApply([phoneEdit], local)).toEqual([])
  })

  it('breaks an exact tie the same way on every device', () => {
    const macRow = row('log', 'k', 500, { deviceId: MAC })
    const phoneRow = row('log', 'k', 500, { deviceId: PHONE })
    // The Mac takes the phone's row; the phone keeps its own.
    expect(rowsToApply([phoneRow], versions(macRow))).toEqual([phoneRow])
    expect(rowsToApply([macRow], versions(phoneRow))).toEqual([])
  })
})

describe('settleFocus', () => {
  const STAMP: RowVersion = { changedAt: 9_000, deviceId: MAC }
  const open = (key: string, startDate: string, changedAt: number, deviceId = MAC): OpenFocus => ({
    key,
    startDate,
    changedAt,
    deviceId,
  })
  const period = (key: string, data: SyncRow['data'], changedAt: number, extra: Partial<SyncRow> = {}) =>
    row('focus_period', key, changedAt, { data: { habit_id: 'h', ...data }, deviceId: PHONE, ...extra })

  it('changes nothing with one open period or none', () => {
    expect(settleFocus([], [], STAMP)).toEqual({ rows: [], local: [], removedFocusIds: [] })
    const pulled = [period('["p"]', { start_date: '2026-12-01', end_date: null }, 100)]
    const settled = settleFocus([], pulled, STAMP)
    expect(settled.local).toEqual([])
    expect(settled.rows).toEqual([{ ...pulled[0], local: false }])
  })

  it('ends the older local focus the day the newer pulled one starts', () => {
    const local = [open('["mac"]', '2026-12-01', 100)]
    const pulled = [period('["phone"]', { start_date: '2026-12-10', end_date: null }, 200)]
    expect(settleFocus(local, pulled, STAMP)).toMatchObject({
      local: [{ key: '["mac"]', endDate: '2026-12-10' }],
      removedFocusIds: [],
    })
  })

  it('deletes the losing local focus when it starts on or after the winner, with its decisions', () => {
    const local = [open('["mac"]', '2026-12-10', 100)]
    const pulled = [period('["phone"]', { start_date: '2026-12-05', end_date: null }, 200)]
    expect(settleFocus(local, pulled, STAMP)).toMatchObject({
      local: [{ key: '["mac"]', endDate: null }],
      removedFocusIds: ['mac'],
    })
  })

  it('changes a losing pulled row and marks it as a local write', () => {
    const local = [open('["mac"]', '2026-12-10', 300)]
    const pulled = [
      period('["phone"]', { start_date: '2026-12-01', end_date: null }, 200),
      period('["gone"]', { start_date: '2026-12-20', end_date: null }, 100),
    ]
    const settled = settleFocus(local, pulled, STAMP)
    expect(settled.local).toEqual([])
    expect(settled.rows[0]).toMatchObject({
      data: { end_date: '2026-12-10' },
      deletedAt: null,
      local: true,
      ...STAMP,
    })
    expect(settled.rows[1]).toMatchObject({ deletedAt: STAMP.changedAt, local: true, ...STAMP })
    expect(settled.removedFocusIds).toEqual(['gone'])
  })

  it('ignores pulled periods that ended or were deleted, and other kinds', () => {
    const local = [open('["mac"]', '2026-12-01', 100)]
    const pulled = [
      period('["ended"]', { start_date: '2026-12-02', end_date: '2026-12-05' }, 200),
      period('["gone"]', { start_date: '2026-12-03' }, 200, { deletedAt: 200 }),
      row('log', '["h","2026-12-01"]', 300),
    ]
    expect(settleFocus(local, pulled, STAMP).local).toEqual([])
  })

  it('treats a pulled update of the local open period as the same period', () => {
    const local = [open('["p"]', '2026-12-01', 100)]
    const ended = period('["p"]', { start_date: '2026-12-01', end_date: '2026-12-09' }, 200)
    const reopened = period('["p"]', { start_date: '2026-12-01' }, 200)
    expect(settleFocus(local, [ended], STAMP).local).toEqual([])
    expect(settleFocus(local, [reopened], STAMP).local).toEqual([])
  })
})
