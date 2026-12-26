import { describe, expect, it } from 'vitest'
import type { SyncRow } from './rows'
import { fromWire, toWire } from './wire'

const row: SyncRow = {
  kind: 'log',
  key: '["ball","2026-12-10"]',
  data: { value: '{"type":"COUNT","count":1}', updated_at: 'x' },
  changedAt: 1_700_000_000_000,
  deviceId: 'mac',
  deletedAt: null,
}

describe('wire rows', () => {
  it('round-trips a row, with bigint columns as numbers or strings', () => {
    expect(fromWire(toWire(row))).toEqual(row)
    expect(fromWire({ ...toWire(row), changed_at: '1700000000000', deleted_at: '1700000000001' })).toEqual({
      ...row,
      deletedAt: 1_700_000_000_001,
    })
  })

  it('skips rows of unknown kinds or bad shapes', () => {
    const wire = toWire(row)
    for (const bad of [
      null,
      'row',
      { ...wire, kind: 'sticker' },
      { ...wire, key: 1 },
      { ...wire, device_id: null },
      { ...wire, changed_at: 'soon' },
      { ...wire, deleted_at: 'later' },
      { ...wire, data: null },
      { ...wire, data: ['x'] },
      { ...wire, data: { value: { nested: true } } },
      { ...wire, data: { value: Infinity } },
    ]) {
      expect(fromWire(bad)).toBeNull()
    }
  })
})
