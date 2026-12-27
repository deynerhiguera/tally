import { describe, expect, it } from 'vitest'
import type { SyncRow } from './rows'
import { clockSkewWarning, nextCursor, pullFrom, summarizeUpload, syncErrorMessage } from './status'

const row = (kind: SyncRow['kind'], deletedAt: number | null = null): SyncRow => ({
  kind,
  key: '[]',
  data: {},
  changedAt: 1,
  deviceId: 'd',
  deletedAt,
})

describe('summarizeUpload', () => {
  it('counts rows and deletions per table, in sync order, leaving empty tables out', () => {
    expect(summarizeUpload([row('log'), row('habit'), row('log'), row('log', 5)])).toEqual([
      { kind: 'habit', label: 'Habits', rows: 1, deleted: 0 },
      { kind: 'log', label: 'Logs', rows: 2, deleted: 1 },
    ])
    expect(summarizeUpload([])).toEqual([])
  })
})

describe('pull cursors', () => {
  it('starts from the beginning, then a minute before the last stamp', () => {
    expect(pullFrom(null)).toBeNull()
    expect(pullFrom('2026-12-26T10:00:00.000Z')).toBe('2026-12-26T09:59:00.000Z')
  })

  it('moves to the latest stamp pulled, or stays', () => {
    expect(nextCursor(null, [])).toBeNull()
    expect(nextCursor('2026-12-26T10:00:00Z', [])).toBe('2026-12-26T10:00:00Z')
    expect(nextCursor('2026-12-26T10:00:00Z', ['2026-12-26T10:05:00.5+00:00', '2026-12-26T10:01:00Z'])).toBe(
      '2026-12-26T10:05:00.5+00:00',
    )
    expect(nextCursor(null, ['2026-12-26T09:00:00Z'])).toBe('2026-12-26T09:00:00Z')
  })
})

describe('clockSkewWarning', () => {
  const server = '2026-12-26T10:00:00.000Z'
  const at = (minutes: number) => Date.parse(server) + minutes * 60_000

  it('stays quiet within five minutes', () => {
    expect(clockSkewWarning(server, at(4))).toBeNull()
    expect(clockSkewWarning(server, at(-5))).toBeNull()
  })

  it('says which way the clock is off', () => {
    expect(clockSkewWarning(server, at(12))).toMatch(/12 minutes ahead of the server/)
    expect(clockSkewWarning(server, at(-7))).toMatch(/7 minutes behind the server/)
  })
})

describe('syncErrorMessage', () => {
  it('explains the usual failures', () => {
    expect(syncErrorMessage({ message: 'TypeError: fetch failed' })).toMatch(/internet connection/)
    expect(syncErrorMessage({ message: 'Invalid login credentials' })).toBe('Wrong email or password.')
    expect(syncErrorMessage({ message: 'Email not confirmed' })).toMatch(/Confirm your email/)
    expect(syncErrorMessage({ status: 401 })).toMatch(/Sign in again/)
    expect(syncErrorMessage({ message: 'Invalid API key' })).toMatch(/anon key/)
    expect(syncErrorMessage({ code: '42501' })).toMatch(/row level security/)
    expect(syncErrorMessage({ message: 'new row violates row-level security policy' })).toMatch(/db push/)
    expect(syncErrorMessage({ code: 'PGRST202' })).toMatch(/tables are missing/)
    expect(syncErrorMessage({ code: '42P01' })).toMatch(/tables are missing/)
    expect(syncErrorMessage({ message: 'relation "tally_rows" does not exist' })).toMatch(
      /tables are missing/,
    )
  })

  it('falls back to the raw message', () => {
    expect(syncErrorMessage({ message: 'Boom' })).toBe('Sync failed: Boom')
    expect(syncErrorMessage({})).toBe('Sync failed.')
  })
})
