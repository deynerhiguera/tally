import { describe, expect, it } from 'vitest'
import { createBackup, parseBackup } from '../api/backup'
import { LOG_VALUE_TYPE } from '../domain/habit'
import { createDemoData, DEMO_DAYS } from './demo-data'

const TODAY = '2026-11-27'

describe('createDemoData', () => {
  const data = createDemoData(TODAY)

  it('is valid data that passes the backup validation', () => {
    const json = JSON.parse(JSON.stringify(createBackup(data.habits, data.logs, new Date(), data)))
    expect(() => parseBackup(json)).not.toThrow()
  })

  it('covers every target type and includes an archived habit', () => {
    const types = new Set(data.habits.map((habit) => habit.target.type))
    expect([...types].sort()).toEqual(Object.keys(LOG_VALUE_TYPE).sort())
    expect(data.habits.some((habit) => habit.archivedDate !== undefined)).toBe(true)
  })

  it('shows schedules: a weekdays-only habit and a per-weekday goal time', () => {
    expect(data.habits.find((h) => h.id === 'demo-wake')?.activeDays).toEqual([
      'MON',
      'TUE',
      'WED',
      'THU',
      'FRI',
    ])
    expect(data.habits.find((h) => h.id === 'demo-bed')?.target).toMatchObject({
      goalByDay: { FRI: '23:30' },
    })
    // No wake-up logs on weekends (2026-11-21 is a Saturday).
    expect(data.logs.some((log) => log.habitId === 'demo-wake' && log.date === '2026-11-21')).toBe(false)
  })

  it('gives every habit an area', () => {
    expect(data.habits.every((habit) => habit.area !== undefined)).toBe(true)
  })

  it('includes a habit with a description', () => {
    expect(data.habits.some((habit) => habit.description?.includes('\n'))).toBe(true)
  })

  it('shows minimum versions and some days done with the minimum', () => {
    expect(data.habits.filter((habit) => habit.minimumVersion !== undefined)).toHaveLength(2)
    expect(data.logs.some((log) => log.habitId === 'demo-anki' && log.value.effort === 'MINIMUM')).toBe(true)
    expect(data.logs.some((log) => log.habitId === 'demo-basketball' && log.value.effort === 'MINIMUM')).toBe(
      true,
    )
  })

  it('includes two past weekly reviews that pass validation', () => {
    expect(data.reviews.map((review) => review.weekStart)).toEqual(['2026-11-16', '2026-11-09'])
    const json = JSON.parse(JSON.stringify(createBackup(data.habits, data.logs, new Date(), data)))
    expect(parseBackup(json).reviews).toHaveLength(2)
  })

  it('has a current focus habit with a reward, and an earlier one that was replaced', () => {
    expect(data.focusPeriods.filter((period) => period.endDate === undefined)).toEqual([
      { id: 'demo-focus-2', habitId: 'demo-mobility', startDate: '2026-10-19' },
    ])
    expect(data.habits.find((habit) => habit.id === 'demo-mobility')?.reward).toBeDefined()
    expect(data.focusDecisions[0]?.decision).toBe('REPLACE')
  })

  it('has goals for the year the Goals screen opens on, with linked habits and rules', () => {
    expect(data.goals.map((goal) => goal.year)).toEqual([2026, 2026, 2026, 2026])
    expect(data.goals.filter((goal) => goal.funded)).toHaveLength(3)
    expect(data.habits.filter((habit) => habit.goalId !== undefined)).toHaveLength(3)
    expect(data.goalRules[0]?.quarter).toBe(4)
  })

  it('has a finished recovery period in the past', () => {
    expect(data.recoveryPeriods).toHaveLength(1)
    const spans = data.recoveryPeriods[0]?.spans ?? []
    expect(spans.map((span) => span.mode).sort()).toEqual(['MINIMUM', 'PAUSED', 'PAUSED'])
    expect(spans.every((span) => span.endDate !== undefined && span.endDate < TODAY)).toBe(true)
  })

  it('covers the last 90 days and never the future', () => {
    const dates = data.logs.map((log) => log.date).sort()
    expect(dates.at(-1)).toBe(TODAY)
    expect(dates[0]).toBe('2026-08-30')
    expect(new Set(dates).size).toBeGreaterThan(DEMO_DAYS - 5)
  })

  it('leaves part of today open, like a real morning', () => {
    const today = data.logs.filter((log) => log.date === TODAY).map((log) => log.habitId)
    expect(today).not.toContain('demo-bed')
    expect(today).not.toContain('demo-stress')
  })

  it('is deterministic for the same day and changes with the day', () => {
    expect(createDemoData(TODAY)).toEqual(data)
    expect(createDemoData('2026-11-28').logs).not.toEqual(data.logs)
  })
})
