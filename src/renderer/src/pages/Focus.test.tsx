import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRepository } from '@shared/api/memory-repository'
import type { FocusPeriod } from '@shared/domain/focus'
import type { Habit, HabitLog } from '@shared/domain/habit'
import { renderApp } from '../test/render'

// Monday 2026-12-07.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
})
afterEach(() => vi.useRealTimers())

const read: Habit = {
  id: 'read',
  name: 'Read',
  kind: 'BUILD',
  target: { type: 'DAILY_CHECK' },
  startDate: '2026-10-01',
  reward: 'A new book',
}
const run: Habit = { ...read, id: 'run', name: 'Run' }
delete run.reward
const done = (date: string, minimum = false): HabitLog =>
  ({
    habitId: 'read',
    date,
    value: minimum ? { type: 'CHECK', done: true, effort: 'MINIMUM' } : { type: 'CHECK', done: true },
  }) as HabitLog

const decFocus: FocusPeriod = { id: 'f1', habitId: 'read', startDate: '2026-12-01' }
const novFocus: FocusPeriod = { id: 'f1', habitId: 'read', startDate: '2026-11-03' }

const card = async () => within(await screen.findByRole('region', { name: 'Focus habit' }))

describe('Focus card on Today', () => {
  it('shows the first 30 days, days done toward 66 (Minimum included) and the reward', async () => {
    const logs = [done('2026-12-01'), done('2026-12-02', true), done('2026-12-05')]
    renderApp('/', createMemoryRepository({ habits: [read, run], logs, focusPeriods: [decFocus] }))
    const focus = await card()
    expect(focus.getByRole('link', { name: 'Read' })).toBeInTheDocument()
    expect(focus.getByText('Day 7 of 30')).toBeInTheDocument()
    const days = focus.getByRole('list', { name: 'First 30 days: 3 done' })
    expect(within(days).getAllByRole('listitem')).toHaveLength(30)
    expect(within(days).getAllByRole('listitem')[2]).toHaveAttribute('title', 'Day 3: missed')
    expect(within(days).getAllByRole('listitem')[6]).toHaveAttribute('title', 'Day 7: today, not done yet')
    expect(focus.getByRole('progressbar', { name: 'Days done toward 66' })).toHaveAttribute('value', '3')
    expect(focus.getByText('Earn it: A new book')).toBeInTheDocument()
    expect(focus.queryByRole('group', { name: 'Focus decision' })).not.toBeInTheDocument()
  })

  it('shows no card without a focus habit, or on a past day', async () => {
    renderApp('/?date=2026-12-05', createMemoryRepository({ habits: [read], focusPeriods: [decFocus] }))
    expect(await screen.findByText('Read', { selector: '.habit-name' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Focus habit' })).not.toBeInTheDocument()
  })

  it('counts days after the first 30', async () => {
    renderApp(
      '/',
      createMemoryRepository({ habits: [read], focusPeriods: [{ ...novFocus, startDate: '2026-10-01' }] }),
    )
    expect((await card()).getByText('Day 68 · since Thursday, October 1')).toBeInTheDocument()
  })

  it('keeps the focus habit at the end of the month', async () => {
    const repository = createMemoryRepository({ habits: [read, run], focusPeriods: [novFocus] })
    renderApp('/', repository)
    const prompt = within((await card()).getByRole('group', { name: 'Focus decision' }))
    expect(prompt.getByText(/End of November/)).toBeInTheDocument()
    await userEvent.click(prompt.getByRole('button', { name: 'Keep' }))
    expect(await screen.findByRole('region', { name: 'Focus habit' })).toBeInTheDocument()
    await vi.waitFor(async () =>
      expect((await repository.focus.get()).decisions).toEqual([
        { focusId: 'f1', month: '2026-11', decision: 'KEEP', decidedOn: '2026-12-07' },
      ]),
    )
    expect(screen.queryByRole('group', { name: 'Focus decision' })).not.toBeInTheDocument()
  })

  it('adjusts with a note, and needs one', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits: [read, run], focusPeriods: [novFocus] })
    renderApp('/', repository)
    const prompt = within((await card()).getByRole('group', { name: 'Focus decision' }))
    await user.click(prompt.getByRole('button', { name: 'Adjust' }))
    await user.click(prompt.getByRole('button', { name: 'Save adjustment' }))
    expect(await prompt.findByRole('alert')).toHaveTextContent('Say what changes')
    await user.type(prompt.getByLabelText('What changes?'), 'Read before breakfast')
    await user.click(prompt.getByRole('button', { name: 'Save adjustment' }))
    await vi.waitFor(async () =>
      expect((await repository.focus.get()).decisions[0]).toMatchObject({
        decision: 'ADJUST',
        note: 'Read before breakfast',
      }),
    )
  })

  it('replaces the focus habit, and can go back to the choices', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits: [read, run], focusPeriods: [novFocus] })
    renderApp('/', repository)
    let prompt = within((await card()).getByRole('group', { name: 'Focus decision' }))
    await user.click(prompt.getByRole('button', { name: 'Adjust' }))
    await user.click(prompt.getByRole('button', { name: 'Back' }))
    await user.click(prompt.getByRole('button', { name: 'Replace' }))
    await user.click(prompt.getByRole('button', { name: 'Back' }))
    await user.click(prompt.getByRole('button', { name: 'Replace' }))
    prompt = within(screen.getByRole('group', { name: 'Focus decision' }))
    expect(prompt.getByLabelText('New focus habit')).toHaveValue('run')
    await user.click(prompt.getByRole('button', { name: 'Replace focus habit' }))
    expect(await (await card()).findByRole('link', { name: 'Run' })).toBeInTheDocument()
    expect((await repository.focus.get()).current).toMatchObject({ habitId: 'run', startDate: '2026-12-07' })
  })
})

describe('Focus on the habit page', () => {
  it('makes a habit the focus habit from a start date', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits: [read, run] })
    renderApp('/habits/run', repository)
    const panel = within(await screen.findByRole('region', { name: 'Focus' }))
    expect(panel.getByText(/Give this habit extra attention/)).toBeInTheDocument()
    await user.clear(panel.getByLabelText('Start date'))
    await user.type(panel.getByLabelText('Start date'), '2026-12-01')
    await user.click(panel.getByRole('button', { name: 'Make focus habit' }))
    expect(await panel.findByText(/Your focus habit since Tuesday, December 1/)).toHaveTextContent(
      'day 7, 0 of 66 days done',
    )
    expect((await repository.focus.get()).current).toMatchObject({ habitId: 'run', startDate: '2026-12-01' })
  })

  it('says which habit it replaces, and shows errors', async () => {
    const user = userEvent.setup()
    renderApp('/habits/run', createMemoryRepository({ habits: [read, run], focusPeriods: [decFocus] }))
    const panel = within(await screen.findByRole('region', { name: 'Focus' }))
    expect(panel.getByText('Replaces Read as the focus habit.')).toBeInTheDocument()
    await user.clear(panel.getByLabelText('Start date'))
    await user.type(panel.getByLabelText('Start date'), '2026-09-01')
    await user.click(panel.getByRole('button', { name: 'Make focus habit' }))
    expect(await panel.findByRole('alert')).toHaveTextContent("can't start before")
  })

  it('lists past focus periods and decisions, and the reward', async () => {
    const repository = createMemoryRepository({
      habits: [read, run],
      focusPeriods: [
        { ...novFocus, endDate: '2026-12-01' },
        { id: 'f2', habitId: 'run', startDate: '2026-12-01' },
      ],
      focusDecisions: [
        {
          focusId: 'f1',
          month: '2026-11',
          decision: 'REPLACE',
          note: 'Too late at night',
          decidedOn: '2026-12-01',
        },
      ],
    })
    renderApp('/habits/read', repository)
    expect(await screen.findByText('A new book')).toBeInTheDocument()
    const history = within(await screen.findByRole('list', { name: 'Focus history' }))
    expect(history.getByText('Focus from Tuesday, November 3 to Monday, November 30')).toBeInTheDocument()
    expect(history.getByText(/November: Replaced/)).toHaveTextContent('Too late at night')
  })

  it('hides the panel for archived habits that were never the focus', async () => {
    renderApp(
      '/habits/old',
      createMemoryRepository({ habits: [{ ...run, id: 'old', name: 'Old', archivedDate: '2026-11-01' }] }),
    )
    expect(await screen.findByRole('heading', { name: 'Old' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Focus' })).not.toBeInTheDocument()
  })
})

describe('Reward in the habit form', () => {
  it('saves a reward', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits: [run] })
    renderApp('/habits/run/edit', repository)
    await user.type(await screen.findByLabelText('Reward (optional)'), 'Concert tickets')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByRole('heading', { name: 'Habits' })
    expect((await repository.habits.list())[0]?.reward).toBe('Concert tickets')
  })
})
