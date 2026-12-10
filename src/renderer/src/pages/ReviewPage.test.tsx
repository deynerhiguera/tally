import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRepository } from '@shared/api/memory-repository'
import type { Habit, HabitLog } from '@shared/domain/habit'
import type { WeeklyReview } from '@shared/domain/review'
import { renderApp } from '../test/render'

// Sunday 2026-11-29, 18:00: week of Mon Nov 23.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 29, 18, 0))
})
afterEach(() => vi.useRealTimers())

const habits: Habit[] = [
  {
    id: 'anki',
    name: 'Anki',
    kind: 'BUILD',
    target: { type: 'DAILY_CHECK' },
    startDate: '2026-11-20',
    minimumVersion: '5 cards',
  },
  // Starts on a Monday, so its first week is a full week and can be missed.
  { id: 'gym', name: 'Gym', kind: 'BUILD', target: { type: 'WEEKLY_GOAL', min: 3 }, startDate: '2026-11-16' },
  { id: 'mood', name: 'Mood', kind: 'BUILD', target: { type: 'DAILY_SCALE' }, startDate: '2026-11-20' },
]
const done = (date: string, minimum = false): HabitLog =>
  ({
    habitId: 'anki',
    date,
    value: minimum ? { type: 'CHECK', done: true, effort: 'MINIMUM' } : { type: 'CHECK', done: true },
  }) as HabitLog
// Anki: 23 ✓, 24 ✓ (minimum), 25 ✗, 26 ✗, 27 ✓ (not a comeback), 28 ✗, 29 open.
const logs: HabitLog[] = [
  ...['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23'].map((d) => done(d)),
  done('2026-11-24', true),
  done('2026-11-27'),
  { habitId: 'gym', date: '2026-11-25', value: { type: 'COUNT', count: 2 } },
]
const pastReview: WeeklyReview = {
  weekStart: '2026-11-16',
  committed: 'Start Anki',
  missedTwice: '',
  needsChange: 'Earlier nights',
}

function statsRow(name: string) {
  const table = within(screen.getByRole('region', { name: 'Week stats' }))
  return table.getByRole('link', { name }).closest('tr') as HTMLElement
}

describe('ReviewPage', () => {
  it("shows the week's stats per habit", async () => {
    renderApp('/review', createMemoryRepository({ habits, logs }))
    expect(await screen.findByText('Week of Nov 23 – 29')).toBeInTheDocument()
    expect(statsRow('Anki')).toHaveTextContent('3 of 6 days2 / 1Yes0')
    expect(statsRow('Gym')).toHaveTextContent('2 of 3 this week')
    expect(statsRow('Mood')).toHaveTextContent('Trend only')
    expect(screen.getByLabelText('What did I miss twice?')).toHaveAttribute(
      'placeholder',
      'Missed twice this week: Anki.',
    )
  })

  it('shows runs of misses still open from last week, as Today does', async () => {
    // Monday Nov 30: Anki missed Saturday 28 and Sunday 29; Gym missed both of its weeks.
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0))
    renderApp('/review', createMemoryRepository({ habits, logs }))
    expect(await screen.findByText('Week of Nov 30 – Dec 6')).toBeInTheDocument()
    expect(statsRow('Anki')).toHaveTextContent('Still open from last week')
    expect(statsRow('Gym')).toHaveTextContent('Still open from last week')
    expect(statsRow('Mood')).toHaveTextContent('No')
    expect(screen.getByLabelText('What did I miss twice?')).toHaveAttribute(
      'placeholder',
      'Still open from last week: Anki, Gym.',
    )
  })

  it('agrees with the Missed twice badges on Today', async () => {
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0))
    renderApp('/', createMemoryRepository({ habits, logs }))
    await screen.findByText('Anki', { selector: '.habit-name' })
    const badges = [...document.querySelectorAll('.miss-badge.miss-missed-twice')]
    expect(badges.map((badge) => badge.closest('li, tr, .habit-row')?.textContent ?? '')).toEqual([
      expect.stringContaining('Anki'),
      expect.stringContaining('Gym'),
    ])
  })

  it('lists both kinds in the hint', async () => {
    // Wednesday Dec 2: Anki's run went on into this week; Gym's is still open from last week.
    vi.setSystemTime(new Date(2026, 11, 2, 10, 0))
    renderApp('/review', createMemoryRepository({ habits, logs }))
    expect(await screen.findByLabelText('What did I miss twice?')).toHaveAttribute(
      'placeholder',
      'Missed twice this week: Anki. Still open from last week: Gym.',
    )
  })

  it('saves a review and lists it in the history', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits, logs, reviews: [pastReview] })
    renderApp('/review', repository)
    await user.type(await screen.findByLabelText('What did I commit to?'), 'Anki daily')
    await user.type(screen.getByLabelText('What did I miss twice?'), 'Anki midweek')
    await user.type(screen.getByLabelText('What needs to change?'), 'Do it before work')
    await user.click(screen.getByRole('button', { name: 'Save review' }))

    expect(await screen.findByRole('status')).toHaveTextContent('Review saved.')
    expect(await repository.reviews.list()).toEqual([
      {
        weekStart: '2026-11-23',
        committed: 'Anki daily',
        missedTwice: 'Anki midweek',
        needsChange: 'Do it before work',
      },
      pastReview,
    ])
    const history = within(screen.getByRole('region', { name: 'Past reviews' }))
    expect(await history.findByRole('link', { name: 'Week of Nov 23 – 29' })).toBeInTheDocument()
    expect(history.getByRole('link', { name: 'Week of Nov 16 – 22' }).closest('li')).toHaveTextContent(
      'Start Anki',
    )
  })

  it('opens a past review and moves between weeks', async () => {
    const user = userEvent.setup()
    renderApp('/review', createMemoryRepository({ habits, logs, reviews: [pastReview] }))
    await user.click(await screen.findByRole('link', { name: 'Week of Nov 16 – 22' }))
    expect(await screen.findByLabelText('What did I commit to?')).toHaveValue('Start Anki')
    expect(screen.getByLabelText('What needs to change?')).toHaveValue('Earlier nights')

    await user.click(screen.getByRole('button', { name: 'Next week' }))
    expect(await screen.findByText('Week of Nov 23 – 29')).toBeInTheDocument()
    expect(screen.getByLabelText('What did I commit to?')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Next week' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Previous week' }))
    await user.click(await screen.findByRole('button', { name: 'This week' }))
    expect(await screen.findByText('Week of Nov 23 – 29')).toBeInTheDocument()
  })

  it('treats a future week as this week', async () => {
    renderApp('/review?week=2027-01-04', createMemoryRepository({ habits }))
    expect(await screen.findByText('Week of Nov 23 – 29')).toBeInTheDocument()
  })

  it('shows weeks that span two months and an empty history', async () => {
    vi.setSystemTime(new Date(2026, 11, 3, 10, 0))
    renderApp('/review?week=nope', createMemoryRepository())
    expect(await screen.findByText('Week of Nov 30 – Dec 6')).toBeInTheDocument()
    expect(screen.getByText('No habits were active this week.')).toBeInTheDocument()
    expect(screen.getByText(/No reviews saved yet/)).toBeInTheDocument()
    expect(screen.getByLabelText('What did I miss twice?')).toHaveAttribute(
      'placeholder',
      'Nothing was missed twice this week.',
    )
  })

  it('shows save errors', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ habits })
    repository.reviews.save = async () => {
      throw new Error('Disk full')
    }
    renderApp('/review', repository)
    await user.type(await screen.findByLabelText('What did I commit to?'), 'x')
    await user.click(screen.getByRole('button', { name: 'Save review' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Disk full')
  })

  it('is in the sidebar', async () => {
    renderApp('/', createMemoryRepository())
    await userEvent.click(screen.getByRole('link', { name: 'Review' }))
    expect(await screen.findByRole('heading', { name: 'Weekly review' })).toBeInTheDocument()
  })
})
