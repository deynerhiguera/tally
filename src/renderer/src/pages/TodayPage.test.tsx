import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRepository } from '@shared/api/memory-repository'
import type { Habit, HabitLog } from '@shared/domain/habit'
import { renderApp } from '../test/render'

// Friday 2026-11-27, 10:00.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 27, 10, 0))
})
afterEach(() => vi.useRealTimers())

const base = { kind: 'BUILD', startDate: '2026-11-01' } as const
const habits: Habit[] = [
  { ...base, id: 'anki', name: 'Anki', target: { type: 'DAILY_CHECK' } },
  { ...base, id: 'rick', name: 'Rick and Morty', kind: 'BREAK', target: { type: 'DAILY_LIMIT', max: 1 } },
  { ...base, id: 'bread', name: 'Bread', kind: 'BREAK', target: { type: 'WEEKLY_LIMIT', max: 1 } },
  { ...base, id: 'wake', name: 'Wake up', target: { type: 'TARGET_TIME', goal: '05:00' } },
  { ...base, id: 'stress', name: 'Stress', target: { type: 'DAILY_SCALE', rule: { op: 'lte', value: 2 } } },
  { ...base, id: 'old', name: 'Old', target: { type: 'DAILY_CHECK' }, archivedDate: '2026-11-10' },
]

function row(name: string) {
  return screen.getByText(name, { selector: '.habit-name' }).closest('li') as HTMLElement
}

describe('TodayPage', () => {
  it('lists active habits for today with a summary', async () => {
    renderApp('/', createMemoryRepository({ habits }))
    expect(await screen.findByText('Friday, November 27')).toBeInTheDocument()
    const list = screen.getByRole('list', { name: 'Habits for the day' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(5)
    expect(within(list).queryByText('Old')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Summary')).toHaveTextContent('0 done · 5 to do · 0 missed')
  })

  it('logs a check and updates the status', async () => {
    const repository = createMemoryRepository({ habits })
    renderApp('/', repository)
    await userEvent.click(await screen.findByRole('button', { name: 'Anki done' }))

    expect(await within(row('Anki')).findByText('Done')).toBeInTheDocument()
    expect(await repository.logs.listForHabit('anki')).toEqual([
      { habitId: 'anki', date: '2026-11-27', value: { type: 'CHECK', done: true } },
    ])
  })

  it('fails a daily limit as soon as it is exceeded', async () => {
    renderApp('/', createMemoryRepository({ habits }))
    const increase = await screen.findByRole('button', { name: 'Increase Rick and Morty' })
    await userEvent.click(increase)
    expect(await within(row('Rick and Morty')).findByText('On track')).toBeInTheDocument()
    await userEvent.click(increase)
    expect(await within(row('Rick and Morty')).findByText('Over limit')).toBeInTheDocument()
  })

  it('counts the whole week for weekly limits', async () => {
    const logs: HabitLog[] = [{ habitId: 'bread', date: '2026-11-24', value: { type: 'COUNT', count: 1 } }]
    renderApp('/', createMemoryRepository({ habits, logs }))
    expect(await screen.findByText('1 of 1 this week')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Increase Bread' }))
    expect(await screen.findByText('2 of 1 this week')).toBeInTheDocument()
    expect(within(row('Bread')).getByText('Over limit')).toBeInTheDocument()
  })

  it('logs a time and shows how early it was', async () => {
    const user = userEvent.setup()
    renderApp('/', createMemoryRepository({ habits }))
    await user.type(await screen.findByLabelText('Wake up time'), '04:48')
    await user.tab()
    expect(await screen.findByText('12 min early')).toBeInTheDocument()
    expect(within(row('Wake up')).getByText('Done')).toBeInTheDocument()
  })

  it('logs a scale level against its rule', async () => {
    renderApp('/', createMemoryRepository({ habits }))
    await userEvent.click(await screen.findByRole('button', { name: 'Stress level 4' }))
    expect(await within(row('Stress')).findByText('Missed')).toBeInTheDocument()
  })

  it('edits a past day and never goes into the future', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits })
    renderApp('/', repository)
    expect(await screen.findByRole('button', { name: 'Next day' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Previous day' }))
    expect(await screen.findByRole('heading', { name: 'Thursday, November 26' })).toBeInTheDocument()
    expect(screen.getByLabelText('Summary')).toHaveTextContent('2 done · 0 to do · 3 missed')

    await user.click(screen.getByRole('button', { name: 'Anki done' }))
    expect(await repository.logs.listForHabit('anki')).toMatchObject([{ date: '2026-11-26' }])

    await user.click(screen.getByRole('button', { name: 'Back to today' }))
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
  })

  it('adds a note to a count and shows it on the row', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits })
    renderApp('/', repository)
    await user.click(await screen.findByRole('button', { name: 'Increase Rick and Morty' }))
    await user.click(await screen.findByRole('button', { name: 'Add note for Rick and Morty' }))
    await user.type(screen.getByLabelText('Rick and Morty note'), 'Season finale{Enter}')

    expect(await within(row('Rick and Morty')).findByText('“Season finale”')).toBeInTheDocument()
    expect(await repository.logs.listForHabit('rick')).toEqual([
      { habitId: 'rick', date: '2026-11-27', value: { type: 'COUNT', count: 1, note: 'Season finale' } },
    ])
  })

  it('ignores a future or invalid date in the URL', async () => {
    renderApp('/?date=2027-01-01', createMemoryRepository({ habits }))
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
  })

  it('hides habits that are not scheduled on that day', async () => {
    const fridays: Habit = {
      ...base,
      id: 'f',
      name: 'Friday review',
      target: { type: 'DAILY_CHECK' },
      activeDays: ['FRI'],
    }
    const user = userEvent.setup()
    renderApp('/', createMemoryRepository({ habits: [habits[0] as Habit, fridays] }))
    expect(await screen.findByRole('button', { name: 'Friday review done' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Previous day' })) // Thursday
    expect(await screen.findByRole('heading', { name: 'Thursday, November 26' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Friday review done' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Anki done' })).toBeInTheDocument()
  })

  it('shows an empty state on a day off', async () => {
    const weekendOnly: Habit = {
      ...base,
      id: 'w',
      name: 'Long run',
      target: { type: 'DAILY_CHECK' },
      activeDays: ['SAT'],
    }
    renderApp('/', createMemoryRepository({ habits: [weekendOnly] }))
    expect(await screen.findByText('No habits to log on this day.')).toBeInTheDocument()
  })

  it('groups habits under area headings, with habits without an area last', async () => {
    const withAreas: Habit[] = [
      {
        ...base,
        id: 'tv',
        name: 'TV episodes',
        kind: 'BREAK',
        target: { type: 'DAILY_LIMIT', max: 1 },
        area: 'LIFE',
      },
      { ...base, id: 'loose', name: 'Loose habit', target: { type: 'DAILY_CHECK' } },
      { ...base, id: 'anki', name: 'Anki', target: { type: 'DAILY_CHECK' }, area: 'ENGLISH' },
    ]
    renderApp('/', createMemoryRepository({ habits: withAreas }))
    const list = await screen.findByRole('list', { name: 'Habits for the day' })
    expect(
      within(list)
        .getAllByRole('heading')
        .map((h) => h.textContent),
    ).toEqual(['English', 'Life', 'Other'])
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((li) => li.querySelector('.habit-name')?.textContent),
    ).toEqual(['Anki', 'TV episodes', 'Loose habit'])
  })

  it('shows an empty state without habits', async () => {
    renderApp('/')
    expect(await screen.findByText('No habits to log on this day.')).toBeInTheDocument()
  })

  it('logs a habit as Minimum or Full when it has a minimum version', async () => {
    const reading: Habit = {
      ...base,
      id: 'read',
      name: 'Read',
      target: { type: 'DAILY_CHECK' },
      minimumVersion: '1 page',
    }
    const repository = createMemoryRepository({ habits: [reading] })
    renderApp('/', repository)
    expect(await screen.findByText('Minimum: 1 page')).toBeInTheDocument()
    const effort = screen.getByRole('group', { name: 'Read effort' })

    await userEvent.click(within(effort).getByRole('button', { name: 'Minimum' }))
    expect(await within(row('Read')).findByText('Done')).toBeInTheDocument()
    expect((await repository.logs.listForHabit('read'))[0]?.value).toEqual({
      type: 'CHECK',
      done: true,
      effort: 'MINIMUM',
    })

    await userEvent.click(within(effort).getByRole('button', { name: 'Full' }))
    expect(await within(effort).findByRole('button', { name: 'Full', pressed: true })).toBeInTheDocument()
    expect((await repository.logs.listForHabit('read'))[0]?.value).toEqual({ type: 'CHECK', done: true })
  })

  it('keeps Minimum when a goal count changes, and needs a count first', async () => {
    const gym: Habit = {
      ...base,
      id: 'gym',
      name: 'Gym',
      target: { type: 'WEEKLY_GOAL', min: 3 },
      minimumVersion: '15 min',
    }
    const repository = createMemoryRepository({ habits: [gym, ...habits] })
    renderApp('/', repository)
    const effort = await screen.findByRole('group', { name: 'Gym effort' })
    expect(within(effort).getByRole('button', { name: 'Minimum' })).toBeDisabled()
    // Habits without a minimum version have no switch.
    expect(screen.queryByRole('group', { name: 'Anki effort' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'Increase Gym' }))
    await userEvent.click(await within(effort).findByRole('button', { name: 'Minimum' }))
    await userEvent.click(screen.getByRole('button', { name: 'Increase Gym' }))
    expect(await screen.findByLabelText('Gym count')).toHaveTextContent('2')
    expect((await repository.logs.listForHabit('gym'))[0]?.value).toEqual({
      type: 'COUNT',
      count: 2,
      effort: 'MINIMUM',
    })
  })

  it('highlights habits missed once, missed twice, or behind this week', async () => {
    const start = { kind: 'BUILD', startDate: '2026-11-20' } as const
    const once: Habit = { ...start, id: 'once', name: 'Once', target: { type: 'DAILY_CHECK' } }
    const twice: Habit = { ...start, id: 'twice', name: 'Twice', target: { type: 'DAILY_CHECK' } }
    const fine: Habit = { ...start, id: 'fine', name: 'Fine', target: { type: 'DAILY_CHECK' } }
    const gym: Habit = { ...start, id: 'gym', name: 'Gym', target: { type: 'WEEKLY_GOAL', min: 3 } }
    const logs: HabitLog[] = [
      { habitId: 'once', date: '2026-11-25', value: { type: 'CHECK', done: true } },
      { habitId: 'twice', date: '2026-11-24', value: { type: 'CHECK', done: true } },
      { habitId: 'fine', date: '2026-11-26', value: { type: 'CHECK', done: true } },
    ]
    renderApp('/', createMemoryRepository({ habits: [once, twice, fine, gym], logs }))

    await screen.findByText('Once', { selector: '.habit-name' })
    expect(within(row('Once')).getByText("Don't miss twice")).toBeInTheDocument()
    expect(within(row('Twice')).getByText('Missed twice')).toBeInTheDocument()
    expect(row('Twice')).toHaveClass('row-missed-twice')
    expect(within(row('Gym')).getByText('Behind this week')).toBeInTheDocument()
    expect(row('Fine')).not.toHaveClass('row-missed-once')
    expect(within(row('Fine')).queryByText(/miss/i)).not.toBeInTheDocument()
  })

  it('shows no miss highlights on a past day', async () => {
    const twice: Habit = {
      kind: 'BUILD',
      startDate: '2026-11-20',
      id: 'twice',
      name: 'Twice',
      target: { type: 'DAILY_CHECK' },
    }
    renderApp('/?date=2026-11-26', createMemoryRepository({ habits: [twice] }))
    expect(await screen.findByText('Twice', { selector: '.habit-name' })).toBeInTheDocument()
    expect(screen.queryByText('Missed twice')).not.toBeInTheDocument()
  })
})
