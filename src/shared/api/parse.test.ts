import { describe, expect, it } from 'vitest'
import {
  InvalidInputError,
  parseBoolean,
  parsePreferencesChange,
  parseDate,
  parseHabitInput,
  parseHabitLog,
  parseIdList,
  parseLogValue,
  parseFocusDecisionInput,
  parseGoalInput,
  parseGoalRuleInput,
  parseWeeklyReview,
  parseSyncConfig,
  parseCredentials,
  parseOptionalText,
} from './parse'

const validInput = {
  name: '  Wake up  ',
  kind: 'BUILD',
  target: { type: 'TARGET_TIME', goal: '05:00' },
  startDate: '2026-11-27',
}

describe('parseHabitInput', () => {
  it('returns a clean, typed input', () => {
    expect(parseHabitInput(validInput)).toEqual({ ...validInput, name: 'Wake up' })
  })

  it('drops unknown fields from the target', () => {
    const input = { ...validInput, target: { type: 'DAILY_CHECK', extra: 'x' } }
    expect(parseHabitInput(input).target).toEqual({ type: 'DAILY_CHECK' })
  })

  it('accepts a schedule and keeps it Monday first', () => {
    expect(parseHabitInput({ ...validInput, activeDays: ['FRI', 'MON'] }).activeDays).toEqual(['MON', 'FRI'])
    expect(parseHabitInput({ ...validInput, activeDays: null })).not.toHaveProperty('activeDays')
  })

  it('drops a schedule that covers the whole week', () => {
    const all = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN']
    expect(parseHabitInput({ ...validInput, activeDays: all })).not.toHaveProperty('activeDays')
  })

  it('accepts a trimmed description with line breaks, and drops an empty one', () => {
    const rules = "  1. Don't criticize.\n2. Give honest appreciation.  "
    expect(parseHabitInput({ ...validInput, description: rules }).description).toBe(
      "1. Don't criticize.\n2. Give honest appreciation.",
    )
    expect(parseHabitInput({ ...validInput, description: '   ' })).not.toHaveProperty('description')
    expect(parseHabitInput({ ...validInput, description: null })).not.toHaveProperty('description')
  })

  it('accepts an optional trimmed minimum version on checks and goals, and drops an empty one', () => {
    const check = { ...validInput, target: { type: 'DAILY_CHECK' } }
    expect(parseHabitInput({ ...check, minimumVersion: ' 1 page ' }).minimumVersion).toBe('1 page')
    expect(
      parseHabitInput({ ...validInput, target: { type: 'WEEKLY_GOAL', min: 3 }, minimumVersion: '10 min' })
        .minimumVersion,
    ).toBe('10 min')
    expect(parseHabitInput({ ...check, minimumVersion: '  ' })).not.toHaveProperty('minimumVersion')
    expect(parseHabitInput({ ...check, minimumVersion: null })).not.toHaveProperty('minimumVersion')
  })

  it('accepts an optional area', () => {
    expect(parseHabitInput({ ...validInput, area: 'SPIRIT' }).area).toBe('SPIRIT')
    expect(parseHabitInput({ ...validInput, area: null })).not.toHaveProperty('area')
  })

  it('accepts per-weekday goal times', () => {
    const target = { type: 'TARGET_TIME', goal: '22:00', goalByDay: { FRI: '23:30', SAT: '23:30' } }
    expect(parseHabitInput({ ...validInput, target }).target).toEqual(target)
    const empty = { type: 'TARGET_TIME', goal: '22:00', goalByDay: {} }
    expect(parseHabitInput({ ...validInput, target: empty }).target).toEqual({
      type: 'TARGET_TIME',
      goal: '22:00',
    })
  })

  it('accepts every target type', () => {
    for (const target of [
      { type: 'DAILY_CHECK' },
      { type: 'DAILY_LIMIT', max: 1 },
      { type: 'WEEKLY_LIMIT', max: 0 },
      { type: 'WEEKLY_GOAL', min: 3 },
      { type: 'MONTHLY_GOAL', min: 1 },
      { type: 'TARGET_TIME', goal: '22:00' },
      { type: 'DAILY_SCALE' },
      { type: 'DAILY_SCALE', rule: null },
      { type: 'DAILY_SCALE', rule: { op: 'gte', value: 4 } },
    ]) {
      expect(() => parseHabitInput({ ...validInput, target })).not.toThrow()
    }
  })

  it.each([
    ['not an object', null],
    ['empty name', { ...validInput, name: '   ' }],
    ['long name', { ...validInput, name: 'x'.repeat(81) }],
    ['bad kind', { ...validInput, kind: 'MAYBE' }],
    ['missing target', { ...validInput, target: undefined }],
    ['unknown target type', { ...validInput, target: { type: 'HOURLY' } }],
    ['negative limit', { ...validInput, target: { type: 'DAILY_LIMIT', max: -1 } }],
    ['zero weekly goal', { ...validInput, target: { type: 'WEEKLY_GOAL', min: 0 } }],
    ['bad goal', { ...validInput, target: { type: 'TARGET_TIME', goal: '5am' } }],
    ['bad scale rule', { ...validInput, target: { type: 'DAILY_SCALE', rule: 'low' } }],
    ['bad start date', { ...validInput, startDate: '2026-02-30' }],
    ['an empty schedule', { ...validInput, activeDays: [] }],
    ['a description that is not text', { ...validInput, description: 42 }],
    ['an unknown area', { ...validInput, area: 'Health' }],
    ['a description that is too long', { ...validInput, description: 'x'.repeat(1001) }],
    ['a schedule that is not a list', { ...validInput, activeDays: 'MON' }],
    [
      'a minimum version that is not text',
      { ...validInput, target: { type: 'DAILY_CHECK' }, minimumVersion: 1 },
    ],
    [
      'a minimum version that is too long',
      { ...validInput, target: { type: 'DAILY_CHECK' }, minimumVersion: 'x'.repeat(81) },
    ],
    ['a minimum version on a target time', { ...validInput, minimumVersion: '10 min' }],
    ['an unknown day', { ...validInput, activeDays: ['MON', 'Funday'] }],
    [
      'a per-day goal that is not an object',
      { ...validInput, target: { type: 'TARGET_TIME', goal: '22:00', goalByDay: 'FRI' } },
    ],
    [
      'a bad per-day goal',
      { ...validInput, target: { type: 'TARGET_TIME', goal: '22:00', goalByDay: { FRI: 'late' } } },
    ],
  ])('rejects %s', (_, input) => {
    expect(() => parseHabitInput(input)).toThrow(InvalidInputError)
  })
})

describe('parseLogValue', () => {
  it('parses every value type', () => {
    expect(parseLogValue({ type: 'CHECK', done: true })).toEqual({ type: 'CHECK', done: true })
    expect(parseLogValue({ type: 'COUNT', count: 2 })).toEqual({ type: 'COUNT', count: 2 })
    expect(parseLogValue({ type: 'TIME', time: '00:30' })).toEqual({ type: 'TIME', time: '00:30' })
    expect(parseLogValue({ type: 'SCALE', level: 3, note: 'calm' })).toEqual({
      type: 'SCALE',
      level: 3,
      note: 'calm',
    })
  })

  it('drops an empty note', () => {
    expect(parseLogValue({ type: 'SCALE', level: 3, note: '' })).toEqual({ type: 'SCALE', level: 3 })
    expect(parseLogValue({ type: 'CHECK', done: true, note: '   ' })).toEqual({ type: 'CHECK', done: true })
  })

  it('keeps a trimmed note on every value type', () => {
    expect(parseLogValue({ type: 'COUNT', count: 1, note: ' Vert Code ' })).toEqual({
      type: 'COUNT',
      count: 1,
      note: 'Vert Code',
    })
    expect(parseLogValue({ type: 'CHECK', done: true, note: 'yoga' })).toMatchObject({ note: 'yoga' })
    expect(parseLogValue({ type: 'TIME', time: '22:10', note: 'movie night' })).toMatchObject({
      note: 'movie night',
    })
  })

  it('keeps a Minimum effort and drops Full, the default', () => {
    expect(parseLogValue({ type: 'CHECK', done: true, effort: 'MINIMUM', note: 'x' })).toEqual({
      type: 'CHECK',
      done: true,
      note: 'x',
      effort: 'MINIMUM',
    })
    expect(parseLogValue({ type: 'COUNT', count: 1, effort: 'FULL' })).toEqual({ type: 'COUNT', count: 1 })
    expect(parseLogValue({ type: 'COUNT', count: 1, effort: null })).toEqual({ type: 'COUNT', count: 1 })
  })

  it.each([
    'nope',
    { type: 'CHECK', done: true, effort: 'HALF' },
    { type: 'CHECK', done: 'yes' },
    { type: 'COUNT', count: 1.5 },
    { type: 'COUNT', count: 1000 },
    { type: 'TIME', time: '24:00' },
    { type: 'SCALE', level: 6 },
    { type: 'SCALE', level: 3, note: 'x'.repeat(501) },
    { type: 'COUNT', count: 1, note: 42 },
    { type: 'MOOD' },
  ])('rejects %j', (value) => {
    expect(() => parseLogValue(value)).toThrow(InvalidInputError)
  })
})

describe('parseHabitLog', () => {
  it('parses a full log', () => {
    const log = { habitId: 'h1', date: '2026-11-27', value: { type: 'CHECK', done: true } }
    expect(parseHabitLog(log)).toEqual(log)
  })

  it('rejects a missing habit id or bad date', () => {
    expect(() => parseHabitLog({ date: '2026-11-27', value: { type: 'CHECK', done: true } })).toThrow()
    expect(() => parseHabitLog({ habitId: 'h1', date: 20261127, value: {} })).toThrow()
    expect(() => parseHabitLog([])).toThrow()
  })
})

describe('parseDate', () => {
  it('rejects non-dates', () => {
    expect(() => parseDate('tomorrow')).toThrow(InvalidInputError)
  })
})

describe('parseIdList', () => {
  it('accepts unique ids and rejects repeats or non-lists', () => {
    expect(parseIdList(['a', 'b'])).toEqual(['a', 'b'])
    expect(() => parseIdList(['a', 'a'])).toThrow(InvalidInputError)
    expect(() => parseIdList('a')).toThrow(InvalidInputError)
    expect(() => parseIdList([''])).toThrow(InvalidInputError)
  })
})

describe('parseBoolean', () => {
  it('accepts only booleans', () => {
    expect(parseBoolean(true, 'on')).toBe(true)
    expect(() => parseBoolean('true', 'on')).toThrow('on must be true or false.')
  })
})

describe('parsePreferencesChange', () => {
  it('accepts known preferences only', () => {
    expect(parsePreferencesChange({ showInMenuBar: false })).toEqual({ showInMenuBar: false })
    expect(parsePreferencesChange({ reminderEnabled: true, reminderTime: '21:30' })).toEqual({
      reminderEnabled: true,
      reminderTime: '21:30',
    })
    expect(() => parsePreferencesChange({ reminderTime: '9pm' })).toThrow('reminderTime must be HH:mm.')
    expect(parsePreferencesChange({ missAlertEnabled: false })).toEqual({ missAlertEnabled: false })
    expect(() => parsePreferencesChange({ missAlertEnabled: 'no' })).toThrow(InvalidInputError)
    expect(parsePreferencesChange({})).toEqual({})
    expect(() => parsePreferencesChange({ showInMenuBar: 'no' })).toThrow(InvalidInputError)
    expect(() => parsePreferencesChange({ demoMode: true })).toThrow('not a known preference')
    expect(() => parsePreferencesChange(null)).toThrow(InvalidInputError)
  })
})

describe('parseWeeklyReview', () => {
  it('trims answers and fills in missing ones', () => {
    expect(parseWeeklyReview({ weekStart: '2026-11-23', committed: ' Anki ', missedTwice: null })).toEqual({
      weekStart: '2026-11-23',
      committed: 'Anki',
      missedTwice: '',
      needsChange: '',
    })
  })

  it.each([
    ['not an object', 'review'],
    ['a bad date', { weekStart: 'monday' }],
    ['a week not starting on Monday', { weekStart: '2026-11-24' }],
    ['an answer that is not text', { weekStart: '2026-11-23', committed: 3 }],
    ['an answer that is too long', { weekStart: '2026-11-23', needsChange: 'x'.repeat(2001) }],
  ])('rejects %s', (_, value) => {
    expect(() => parseWeeklyReview(value)).toThrow(InvalidInputError)
  })
})

describe('reward', () => {
  it('accepts a trimmed reward and drops an empty one', () => {
    expect(parseHabitInput({ ...validInput, reward: ' New shoes ' }).reward).toBe('New shoes')
    expect(parseHabitInput({ ...validInput, reward: ' ' })).not.toHaveProperty('reward')
    expect(() => parseHabitInput({ ...validInput, reward: 5 })).toThrow('reward must be text')
    expect(() => parseHabitInput({ ...validInput, reward: 'x'.repeat(201) })).toThrow('at most 200')
  })
})

describe('parseFocusDecisionInput', () => {
  const keep = { month: '2026-11', decision: 'KEEP', date: '2026-11-30' }

  it('parses each decision', () => {
    expect(parseFocusDecisionInput({ ...keep, note: ' fine ' })).toEqual({ ...keep, note: 'fine' })
    expect(parseFocusDecisionInput({ ...keep, decision: 'ADJUST', note: 'Mornings' })).toMatchObject({
      decision: 'ADJUST',
    })
    expect(parseFocusDecisionInput({ ...keep, decision: 'REPLACE', newHabitId: 'h2' })).toMatchObject({
      newHabitId: 'h2',
    })
  })

  it.each([
    ['not an object', 'keep'],
    ['a bad month', { ...keep, month: '2026-13' }],
    ['an unknown decision', { ...keep, decision: 'DROP' }],
    ['an adjust without a note', { ...keep, decision: 'ADJUST' }],
    ['a replace without a habit', { ...keep, decision: 'REPLACE' }],
    ['a bad date', { ...keep, date: 'today' }],
  ])('rejects %s', (_, value) => {
    expect(() => parseFocusDecisionInput(value)).toThrow(InvalidInputError)
  })
})

describe('parseGoalInput', () => {
  const goal = {
    title: ' C1 English ',
    difficulty: 'HARD',
    why: ' Abroad ',
    feeling: 'Free',
    year: 2027,
    funded: true,
  }

  it('parses a goal, trimming text and defaulting optional fields', () => {
    expect(parseGoalInput(goal)).toEqual({ ...goal, title: 'C1 English', why: 'Abroad' })
    expect(parseGoalInput({ title: 'x', difficulty: 'EASY', year: 2027 })).toEqual({
      title: 'x',
      difficulty: 'EASY',
      why: '',
      feeling: '',
      year: 2027,
      funded: false,
    })
  })

  it.each([
    ['not an object', null],
    ['no title', { ...goal, title: ' ' }],
    ['a bad difficulty', { ...goal, difficulty: 'MEDIUM' }],
    ['a year that is not whole', { ...goal, year: 2027.5 }],
    ['a year out of range', { ...goal, year: 1999 }],
    ['a year that is text', { ...goal, year: '2027' }],
    ['funded that is not a boolean', { ...goal, funded: 'yes' }],
    ['a why that is too long', { ...goal, why: 'x'.repeat(1001) }],
  ])('rejects %s', (_, value) => {
    expect(() => parseGoalInput(value)).toThrow(InvalidInputError)
  })

  it('parses a goal link on a habit', () => {
    expect(parseHabitInput({ ...validInput, goalId: 'g1' }).goalId).toBe('g1')
    expect(parseHabitInput({ ...validInput, goalId: null })).not.toHaveProperty('goalId')
  })
})

describe('parseGoalRuleInput', () => {
  it('parses a rule with or without a quarter', () => {
    expect(parseGoalRuleInput({ ifText: ' If tired ', thenText: 'then 5 cards', quarter: 2 })).toEqual({
      ifText: 'If tired',
      thenText: 'then 5 cards',
      quarter: 2,
    })
    expect(parseGoalRuleInput({ ifText: 'a', thenText: 'b', quarter: null })).toEqual({
      ifText: 'a',
      thenText: 'b',
    })
  })

  it.each([
    ['not an object', 'rule'],
    ['no if', { thenText: 'b' }],
    ['no then', { ifText: 'a', thenText: ' ' }],
    ['a bad quarter', { ifText: 'a', thenText: 'b', quarter: 0 }],
  ])('rejects %s', (_, value) => {
    expect(() => parseGoalRuleInput(value)).toThrow(InvalidInputError)
  })
})

describe('sync parsers', () => {
  const anonKey = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.example'

  it('accepts a Supabase project URL and anon key', () => {
    expect(parseSyncConfig({ url: ' https://abc.supabase.co/ ', anonKey: ` ${anonKey} ` })).toEqual({
      url: 'https://abc.supabase.co',
      anonKey,
    })
  })

  it('rejects other URLs and keys', () => {
    expect(() => parseSyncConfig(null)).toThrow(InvalidInputError)
    for (const url of ['http://abc.supabase.co', 'abc.supabase.co', 'https://abc.supabase.co/rest/v1', 7]) {
      expect(() => parseSyncConfig({ url, anonKey })).toThrow(/Project URL/)
    }
    for (const key of ['short', 'has space '.repeat(5), 42]) {
      expect(() => parseSyncConfig({ url: 'https://abc.supabase.co', anonKey: key })).toThrow(/anon/)
    }
  })

  it('checks credentials', () => {
    expect(parseCredentials(' me@example.com ', 'secret1')).toEqual({
      email: 'me@example.com',
      password: 'secret1',
    })
    expect(() => parseCredentials('me', 'secret1')).toThrow(/email/)
    expect(() => parseCredentials(1, 'secret1')).toThrow(/email/)
    expect(() => parseCredentials('me@example.com', '123')).toThrow(/Password/)
    expect(() => parseCredentials('me@example.com', null)).toThrow(/Password/)
  })

  it('reads an optional short text', () => {
    expect(parseOptionalText(undefined, 'confirmation')).toBeUndefined()
    expect(parseOptionalText('run it', 'confirmation')).toBe('run it')
    expect(() => parseOptionalText(5, 'confirmation')).toThrow(/short text/)
    expect(() => parseOptionalText('x'.repeat(101), 'confirmation')).toThrow(/short text/)
  })
})
