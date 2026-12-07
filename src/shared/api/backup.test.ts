import { describe, expect, it } from 'vitest'
import type { Habit, HabitLog } from '../domain/habit'
import { BACKUP_SCHEMA_VERSION, createBackup, parseBackup, summarizeBackup } from './backup'
import { InvalidInputError } from './parse'

const habits: Habit[] = [
  { id: 'a', name: 'Anki', kind: 'BUILD', target: { type: 'DAILY_CHECK' }, startDate: '2026-11-01' },
  {
    id: 'b',
    name: 'Bread',
    kind: 'BREAK',
    target: { type: 'WEEKLY_LIMIT', max: 1 },
    startDate: '2026-10-01',
    archivedDate: '2026-11-20',
  },
]
const logs: HabitLog[] = [
  { habitId: 'a', date: '2026-11-03', value: { type: 'CHECK', done: true } },
  { habitId: 'b', date: '2026-10-05', value: { type: 'COUNT', count: 2 } },
]
const backup = createBackup(habits, logs, new Date('2026-11-27T10:00:00Z'))

/** Simulates writing the file and reading it back. */
const roundTrip = (value: unknown) => parseBackup(JSON.parse(JSON.stringify(value)))

describe('createBackup', () => {
  it('stamps the format and export date', () => {
    expect(backup).toMatchObject({
      app: 'tally',
      schemaVersion: BACKUP_SCHEMA_VERSION,
      exportedAt: '2026-11-27T10:00:00.000Z',
    })
  })
})

describe('parseBackup', () => {
  it('round-trips through JSON without changes', () => {
    expect(roundTrip(backup)).toEqual(backup)
  })

  it('accepts an empty backup', () => {
    expect(roundTrip(createBackup([], [])).habits).toEqual([])
  })

  it.each([
    ['not a Tally file', { hello: 'world' }, 'not a Tally backup'],
    ['a newer format', { ...backup, schemaVersion: BACKUP_SCHEMA_VERSION + 1 }, 'newer version of Tally'],
    ['a missing version', { ...backup, schemaVersion: '1' }, 'schema version'],
    ['a bad export date', { ...backup, exportedAt: 'yesterday' }, 'export date'],
    ['missing habits', { ...backup, habits: null }, 'habit list'],
    ['missing logs', { ...backup, logs: {} }, 'log list'],
    ['an invalid habit', { ...backup, habits: [{ ...habits[0], name: '' }] }, 'Habit 1: name is required.'],
    ['a habit that is not an object', { ...backup, habits: ['x'] }, 'Habit 1 is not an object.'],
    [
      'a bad archive date',
      { ...backup, habits: [{ ...habits[1], archivedDate: 'soon' }], logs: [] },
      'archivedDate',
    ],
    ['duplicate habits', { ...backup, habits: [habits[0], habits[0]], logs: [] }, 'same habit twice'],
    ['an orphan log', { ...backup, logs: [{ ...logs[0], habitId: 'ghost' }] }, 'not in the backup'],
    ['an invalid log', { ...backup, logs: [{ ...logs[0], date: 'nope' }] }, 'Log 1:'],
    [
      'a log of the wrong type',
      { ...backup, logs: [{ habitId: 'a', date: '2026-11-03', value: { type: 'COUNT', count: 1 } }] },
      'Log 1: A DAILY_CHECK habit needs a CHECK value',
    ],
    ['a repeated log', { ...backup, logs: [logs[0], logs[0]] }, 'repeats a habit and day'],
  ])('rejects %s', (_, value, message) => {
    expect(() => roundTrip(value)).toThrow(InvalidInputError)
    expect(() => roundTrip(value)).toThrow(message)
  })
})

describe('older backup versions', () => {
  it('imports a version 1 file unchanged', () => {
    const v1 = {
      app: 'tally',
      schemaVersion: 1,
      exportedAt: '2026-11-20T10:00:00.000Z',
      habits: [habits[0]],
      logs: [logs[0]],
    }
    expect(roundTrip(v1)).toEqual(v1)
  })

  it('writes the current version, with notes on any log', () => {
    const withNotes = createBackup(
      habits,
      [{ habitId: 'b', date: '2026-10-05', value: { type: 'COUNT', count: 1, note: 'Sourdough' } }],
      new Date('2026-11-27T10:00:00Z'),
    )
    expect(withNotes.schemaVersion).toBe(BACKUP_SCHEMA_VERSION)
    expect(roundTrip(withNotes).logs[0]?.value).toEqual({ type: 'COUNT', count: 1, note: 'Sourdough' })
  })
})

describe('schedules in backups', () => {
  it('round-trips active days and per-weekday goals', () => {
    const scheduled = createBackup(
      [
        { ...(habits[0] as Habit), activeDays: ['MON', 'TUE', 'WED', 'THU', 'FRI'] },
        {
          id: 'bed',
          name: 'In bed',
          kind: 'BUILD',
          target: { type: 'TARGET_TIME', goal: '22:00', goalByDay: { FRI: '23:30', SAT: '23:30' } },
          startDate: '2026-11-30',
        },
      ] as Habit[],
      [],
    )
    expect(roundTrip(scheduled)).toEqual(scheduled)
  })
})

describe('descriptions in backups', () => {
  it('round-trips a description with line breaks', () => {
    const described = createBackup([{ ...(habits[0] as Habit), description: '1. Rule one\n2. Rule two' }], [])
    expect(roundTrip(described)).toEqual(described)
  })
})

describe('areas in backups', () => {
  it('round-trips an area', () => {
    const withArea = createBackup([{ ...(habits[0] as Habit), area: 'ENGLISH' }], [])
    expect(roundTrip(withArea)).toEqual(withArea)
  })
})

describe('minimum versions in backups', () => {
  it('round-trips a minimum version and Minimum logs', () => {
    const withMinimum = createBackup(
      [{ ...(habits[0] as Habit), minimumVersion: '10 cards' }],
      [{ habitId: 'a', date: '2026-11-03', value: { type: 'CHECK', done: true, effort: 'MINIMUM' } }],
    )
    expect(withMinimum.schemaVersion).toBe(BACKUP_SCHEMA_VERSION)
    expect(roundTrip(withMinimum)).toEqual(withMinimum)
  })

  it('imports a version 5 file unchanged', () => {
    const v5 = {
      ...backup,
      schemaVersion: 5,
      habits: [{ ...(habits[0] as Habit), area: 'ENGLISH' }],
      logs: [logs[0]],
    }
    expect(roundTrip(v5)).toEqual(v5)
  })
})

describe('weekly reviews in backups', () => {
  const review = {
    weekStart: '2026-11-23',
    committed: 'Anki',
    missedTwice: 'Gym',
    needsChange: 'Sleep',
  } as const

  it('round-trips reviews', () => {
    const withReviews = createBackup(habits, logs, new Date('2026-11-27T10:00:00Z'), { reviews: [review] })
    expect(roundTrip(withReviews)).toEqual(withReviews)
    expect(summarizeBackup(withReviews).reviews).toBe(1)
  })

  it('leaves reviews out of files that have none, so saved reviews are kept', () => {
    const withoutReviews: Record<string, unknown> = { ...backup }
    delete withoutReviews['reviews']
    expect(roundTrip(withoutReviews)).not.toHaveProperty('reviews')
    expect(summarizeBackup(roundTrip(withoutReviews)).reviews).toBeNull()
  })

  it.each([
    ['a review list that is not a list', { reviews: 'none' }, 'not a list'],
    ['a review that is not on a Monday', { reviews: [{ ...review, weekStart: '2026-11-24' }] }, 'Review 1'],
    ['the same week twice', { reviews: [review, review] }, 'Review 2 repeats a week'],
  ])('rejects %s', (_, change, message) => {
    expect(() => roundTrip({ ...backup, ...change })).toThrow(message)
  })
})

describe('focus in backups', () => {
  const focusPeriods = [
    { id: 'f1', habitId: 'a', startDate: '2026-11-01', endDate: '2026-11-15' },
    { id: 'f2', habitId: 'a', startDate: '2026-11-15' },
  ] as const
  const focusDecisions = [
    { focusId: 'f2', month: '2026-11', decision: 'KEEP', note: 'ok', decidedOn: '2026-11-30' },
  ] as const
  const withFocus = () =>
    createBackup([{ ...(habits[0] as Habit), reward: 'Book' }], [], new Date('2026-12-01T10:00:00Z'), {
      focusPeriods: [...focusPeriods],
      focusDecisions: [...focusDecisions],
    })

  it('round-trips rewards, focus periods and decisions', () => {
    expect(roundTrip(withFocus())).toEqual(withFocus())
  })

  it('leaves focus out of files that have none, and accepts periods without decisions', () => {
    const v6: Record<string, unknown> = { ...withFocus(), schemaVersion: 6 }
    delete v6['focusPeriods']
    delete v6['focusDecisions']
    expect(roundTrip(v6)).not.toHaveProperty('focusPeriods')
    const noDecisions: Record<string, unknown> = { ...withFocus() }
    delete noDecisions['focusDecisions']
    expect(roundTrip(noDecisions).focusDecisions).toEqual([])
  })

  it.each([
    ['a focus list that is not a list', { focusPeriods: 'f' }, 'not a list'],
    ['a period that is not an object', { focusPeriods: [1] }, 'Focus period 1 is not an object'],
    [
      'a period of a missing habit',
      { focusPeriods: [{ ...focusPeriods[1], habitId: 'z' }] },
      'not in the backup',
    ],
    [
      'a period that ends before it starts',
      { focusPeriods: [{ ...focusPeriods[0], endDate: '2026-10-01' }] },
      'after startDate',
    ],
    ['the same period twice', { focusPeriods: [focusPeriods[1], focusPeriods[1]] }, 'same focus period'],
    [
      'two current focus habits',
      { focusPeriods: [focusPeriods[1], { ...focusPeriods[1], id: 'f3' }] },
      'more than one',
    ],
    ['a decision list that is not a list', { focusDecisions: 'd' }, 'decision list'],
    ['a decision that is not an object', { focusDecisions: [null] }, 'not an object'],
    [
      'a decision of a missing period',
      { focusDecisions: [{ ...focusDecisions[0], focusId: 'z' }] },
      'focus period that is not',
    ],
    ['a bad month', { focusDecisions: [{ ...focusDecisions[0], month: 'Nov' }] }, 'YYYY-MM'],
    ['a bad decision', { focusDecisions: [{ ...focusDecisions[0], decision: 'DROP' }] }, 'KEEP, ADJUST'],
    [
      'a note that is too long',
      { focusDecisions: [{ ...focusDecisions[0], note: 'x'.repeat(501) }] },
      'too long',
    ],
    ['the same month twice', { focusDecisions: [focusDecisions[0], focusDecisions[0]] }, 'repeats a month'],
  ])('rejects %s', (_, change, message) => {
    expect(() => roundTrip({ ...withFocus(), ...change })).toThrow(message)
  })
})

describe('summarizeBackup', () => {
  it('counts habits and logs and finds the date range', () => {
    expect(summarizeBackup(backup)).toEqual({
      exportedAt: '2026-11-27T10:00:00.000Z',
      habits: 2,
      archivedHabits: 1,
      logs: 2,
      firstDate: '2026-10-05',
      lastDate: '2026-11-03',
      reviews: 0,
    })
  })

  it('has no date range without logs', () => {
    expect(summarizeBackup(createBackup([], []))).toMatchObject({ firstDate: null, lastDate: null })
  })
})
