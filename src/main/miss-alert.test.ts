// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { Habit, HabitLog, LogValue } from '@shared/domain/habit'
import { missAlertMessage } from './miss-alert'
import { isReminderDue } from './reminder'
import { MISS_ALERT_CATCH_UP_MINUTES, MISS_ALERT_TIME } from './miss-alert'

const habit = (id: string, name: string, target: Habit['target'], kind: Habit['kind'] = 'BUILD'): Habit => ({
  id,
  name,
  kind,
  target,
  startDate: '2026-10-01',
})
const log = (habitId: string, date: string, value: LogValue): HabitLog =>
  ({ habitId, date, value }) as HabitLog
const done: LogValue = { type: 'CHECK', done: true }

const anki = habit('anki', 'Anki', { type: 'DAILY_CHECK' })
const read = habit('read', 'Read', { type: 'DAILY_CHECK' })
const gym = habit('gym', 'Gym', { type: 'WEEKLY_GOAL', min: 3 })
const video = habit('video', 'Video', { type: 'MONTHLY_GOAL', min: 1 })
const sweets = habit('sweets', 'Sweets', { type: 'DAILY_LIMIT', max: 0 }, 'BREAK')
const bed = habit('bed', 'In bed', { type: 'TARGET_TIME', goal: '22:00' })

describe('missAlertMessage', () => {
  it('names the daily checks missed yesterday in one message', () => {
    // Wednesday Nov 25; yesterday Tue 24.
    expect(missAlertMessage([anki, read], [], '2026-11-25')).toBe(
      "You missed Anki and Read yesterday. Don't miss twice.",
    )
    expect(missAlertMessage([anki, read], [log('read', '2026-11-24', done)], '2026-11-25')).toBe(
      "You missed Anki yesterday. Don't miss twice.",
    )
  })

  it('does not report a partial first week as missed, and stays quiet on pace', () => {
    // Basketball from Fri Nov 27: 1 of 3 in its partial first week, then 1 of 3 the next week.
    const basketball = { ...gym, id: 'ball', name: 'Basketball', startDate: '2026-11-27' } as Habit
    const ball = (date: string) => log('ball', date, { type: 'COUNT', count: 1 })
    expect(missAlertMessage([basketball], [ball('2026-11-29')], '2026-11-30')).toBeNull()
    const logs = [ball('2026-11-29'), ball('2026-12-06'), ball('2026-12-08')]
    // Thursday Dec 10, 1 of 3: behind. With today's session, 2 of 3: on pace, nothing to say.
    expect(missAlertMessage([basketball], logs, '2026-12-10')).toBe(
      'Basketball (1 of 3) is behind this week.',
    )
    expect(missAlertMessage([basketball], [...logs, ball('2026-12-10')], '2026-12-10')).toBeNull()
  })

  it('stays quiet when nothing was missed', () => {
    expect(missAlertMessage([anki], [log('anki', '2026-11-24', done)], '2026-11-25')).toBeNull()
  })

  it('ignores limits, target times and archived habits', () => {
    const logs = [log('sweets', '2026-11-24', { type: 'COUNT', count: 3 })]
    const archived = { ...anki, archivedDate: '2026-11-20' as const }
    expect(missAlertMessage([sweets, bed, archived], logs, '2026-11-25')).toBeNull()
  })

  it('reports a weekly goal on the Monday after a missed week', () => {
    // Monday Nov 23: the week of Nov 16 had 1 of 3.
    const logs = [log('gym', '2026-11-17', { type: 'COUNT', count: 1 })]
    expect(missAlertMessage([gym], logs, '2026-11-23')).toBe("You missed Gym last week. Don't miss twice.")
    // A missed weekly goal is only reported once, on Monday.
    expect(missAlertMessage([gym], logs, '2026-11-24')).toBeNull()
  })

  it('reports a weekly goal that is behind from Thursday on', () => {
    const logs = [log('gym', '2026-11-23', { type: 'COUNT', count: 1 })]
    expect(missAlertMessage([gym], logs, '2026-11-26')).toBe('Gym (1 of 3) is behind this week.')
    const two = { ...gym, id: 'run', name: 'Run' }
    expect(missAlertMessage([anki, gym, two], logs, '2026-11-26')).toBe(
      "You missed Anki yesterday. Don't miss twice. Gym (1 of 3) and Run (0 of 3) are behind this week.",
    )
  })

  it('reports a monthly goal on the first day after a missed month', () => {
    expect(missAlertMessage([video], [], '2026-12-01')).toBe("You missed Video last month. Don't miss twice.")
    expect(
      missAlertMessage([video], [log('video', '2026-11-14', { type: 'COUNT', count: 1 })], '2026-12-01'),
    ).toBeNull()
    expect(missAlertMessage([video], [], '2026-11-30')).toBeNull()
  })

  it('lists three or more names with commas', () => {
    const c = { ...anki, id: 'c', name: 'Cards' }
    expect(missAlertMessage([anki, read, c], [], '2026-11-25')).toBe(
      "You missed Anki, Read and Cards yesterday. Don't miss twice.",
    )
  })
})

describe('morning alert timing', () => {
  const state = { enabled: true, time: MISS_ALERT_TIME, lastSentOn: null }
  it('is due from 06:00 until noon, once a day', () => {
    const at = (h: number, m = 0) => new Date(2026, 10, 25, h, m)
    expect(isReminderDue(at(5, 59), state, MISS_ALERT_CATCH_UP_MINUTES)).toBe(false)
    expect(isReminderDue(at(6), state, MISS_ALERT_CATCH_UP_MINUTES)).toBe(true)
    expect(isReminderDue(at(11, 59), state, MISS_ALERT_CATCH_UP_MINUTES)).toBe(true)
    expect(isReminderDue(at(12), state, MISS_ALERT_CATCH_UP_MINUTES)).toBe(false)
  })
})
