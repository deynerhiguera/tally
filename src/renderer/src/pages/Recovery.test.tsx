import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRepository } from '@shared/api/memory-repository'
import type { Habit } from '@shared/domain/habit'
import type { RecoveryPeriod } from '@shared/domain/recovery'
import { renderApp } from '../test/render'

// Friday 2026-11-27, 10:00.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 27, 10, 0))
})
afterEach(() => vi.useRealTimers())

const base = { kind: 'BUILD', startDate: '2026-11-01' } as const
const habits: Habit[] = [
  { ...base, id: 'anki', name: 'Anki', target: { type: 'DAILY_CHECK' }, minimumVersion: '5 cards' },
  { ...base, id: 'gym', name: 'Gym', target: { type: 'WEEKLY_GOAL', min: 3 } },
  { ...base, id: 'read', name: 'Read', target: { type: 'DAILY_CHECK' } },
]

const sick: RecoveryPeriod = {
  id: 'p1',
  startDate: '2026-11-24',
  note: 'Flu',
  spans: [
    { id: 's1', habitId: 'anki', mode: 'MINIMUM', startDate: '2026-11-24' },
    { id: 's2', habitId: 'gym', mode: 'PAUSED', startDate: '2026-11-24' },
  ],
}

describe('Recovery in Settings', () => {
  it('starts a period: paused by default, minimum where chosen, writing a missing minimum version', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits })
    renderApp('/settings', repository)
    await user.click(await screen.findByRole('button', { name: 'Start recovery…' }))
    const form = within(screen.getByRole('form', { name: 'Start recovery' }))
    await user.type(form.getByLabelText('Private note (optional)'), 'Hospital')
    await user.selectOptions(form.getByLabelText('Mode for Anki'), 'MINIMUM')
    await user.selectOptions(form.getByLabelText('Mode for Read'), 'MINIMUM')
    await user.click(form.getByRole('button', { name: 'Start recovery' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Write a minimum version for Read, or keep it paused.',
    )

    await user.type(form.getByLabelText('Minimum version for Read'), 'One page')
    await user.click(form.getByRole('button', { name: 'Start recovery' }))
    expect(await screen.findByText('In recovery since Nov 27.')).toBeInTheDocument()
    const [period] = await repository.recovery.list()
    expect(period?.note).toBe('Hospital')
    expect(period?.spans.map((span) => [span.habitId, span.mode])).toEqual([
      ['anki', 'MINIMUM'],
      ['gym', 'PAUSED'],
      ['read', 'MINIMUM'],
    ])
    expect((await repository.habits.list()).find((h) => h.id === 'read')?.minimumVersion).toBe('One page')
  })

  it('brings back only the chosen habits, with a first week at minimum', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits, recoveryPeriods: [sick] })
    renderApp('/settings', repository)
    const form = within(await screen.findByRole('form', { name: 'Bring habits back' }))
    await user.click(form.getByRole('checkbox', { name: 'Anki' }))
    await user.click(form.getByRole('checkbox', { name: 'First week at minimum versions' }))
    await user.click(form.getByRole('button', { name: 'Bring back 1' }))
    await screen.findByText(/back at its minimum until Dec 3/)
    const [period] = await repository.recovery.list()
    expect(period?.spans.map((span) => [span.habitId, span.mode, span.startDate, span.endDate])).toEqual([
      ['anki', 'MINIMUM', '2026-11-24', '2026-11-26'],
      ['gym', 'PAUSED', '2026-11-24', undefined],
      ['anki', 'MINIMUM', '2026-11-27', '2026-12-03'],
    ])
  })
})

describe('Recovery on Today, Month and Review', () => {
  it('shows a calm banner with only the minimum habits and hides paused ones', async () => {
    renderApp('/', createMemoryRepository({ habits, recoveryPeriods: [sick] }))
    const banner = within(await screen.findByRole('region', { name: 'Recovery mode' }))
    expect(banner.getByText('Anki')).toBeInTheDocument()
    expect(banner.getByText(/5 cards/)).toBeInTheDocument()
    expect(banner.queryByText('Gym')).not.toBeInTheDocument()
    expect(banner.getByText(/1 habit is paused/)).toBeInTheDocument()
    const list = within(screen.getByRole('list', { name: 'Habits for the day' }))
    expect(list.queryByText('Gym')).not.toBeInTheDocument()
    expect(list.getByText('Optional')).toBeInTheDocument()
    expect(screen.getByLabelText('Summary')).toHaveTextContent('0 done · 1 to do · 0 missed · 1 optional')
  })

  it('marks paused and optional days in Month, unlike missed days', async () => {
    const { container } = renderApp('/month', createMemoryRepository({ habits, recoveryPeriods: [sick] }))
    await screen.findByRole('list', { name: 'Legend' })
    expect(screen.getByText('Paused (recovery)')).toBeInTheDocument()
    expect(container.querySelectorAll('.cell-paused').length).toBeGreaterThan(0)
    expect(container.querySelectorAll('.cell-rest').length).toBeGreaterThan(0)
  })

  it('asks the recovery questions and leaves out missed twice', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits, recoveryPeriods: [sick] })
    renderApp('/review', repository)
    expect(await screen.findByText('Recovery review')).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Missed twice' })).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('How am I?'), 'Better')
    expect(screen.getByLabelText('What is my one non-negotiable?')).toBeInTheDocument()
    await user.type(screen.getByLabelText('What do I need?'), 'Sleep')
    await user.click(screen.getByRole('button', { name: 'Save review' }))
    await screen.findByText('Review saved.')
    expect(await repository.reviews.list()).toEqual([
      expect.objectContaining({ committed: 'Better', needsChange: 'Sleep', mode: 'RECOVERY' }),
    ])
  })
})
