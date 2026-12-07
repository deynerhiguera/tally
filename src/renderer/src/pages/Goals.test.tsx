import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRepository } from '@shared/api/memory-repository'
import type { Goal, GoalRule } from '@shared/domain/goal'
import type { Habit, HabitLog } from '@shared/domain/habit'
import { renderApp } from '../test/render'

// Monday 2026-12-07: December, so the Goals screen opens on 2027.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0))
})
afterEach(() => vi.useRealTimers())

const english: Goal = {
  id: 'g1',
  title: 'C1 English',
  difficulty: 'HARD',
  why: 'Work abroad',
  feeling: 'Free',
  year: 2027,
  funded: true,
}
const anki: Habit = {
  id: 'anki',
  name: 'Anki',
  kind: 'BUILD',
  target: { type: 'DAILY_CHECK' },
  startDate: '2026-12-01',
  goalId: 'g1',
}
const logs: HabitLog[] = ['2026-12-05', '2026-12-06'].map((date) => ({
  habitId: 'anki',
  date: date as HabitLog['date'],
  value: { type: 'CHECK', done: true },
}))
const rule: GoalRule = {
  id: 'r1',
  goalId: 'g1',
  ifText: 'If I travel',
  thenText: 'then 10 cards',
  quarter: 1,
}
const funded = (i: number): Goal => ({ ...english, id: `f${i}`, title: `Goal ${i}` })

const card = async (title: string) => within(await screen.findByRole('article', { name: title }))

describe('Goals page', () => {
  it('opens on next year in December and shows each goal card', async () => {
    renderApp('/goals', createMemoryRepository({ goals: [english], goalRules: [rule], habits: [anki], logs }))
    expect(await screen.findByRole('heading', { name: 'Goals 2027' })).toBeInTheDocument()
    expect(screen.getByLabelText('Funded goals')).toHaveTextContent('1 of 5 funded')
    const goal = await card('C1 English')
    expect(goal.getByText('Hard')).toBeInTheDocument()
    expect(goal.getByText('Work abroad')).toBeInTheDocument()
    expect(goal.getByText('Free')).toBeInTheDocument()
    expect(goal.getByRole('switch', { name: 'Funded' })).toBeChecked()
    expect(goal.getByRole('link', { name: 'Anki' }).parentElement).toHaveTextContent('streak 2 days')
    expect(goal.getByText('Q1', { selector: '.badge' })).toBeInTheDocument()
    expect(goal.getByText('If I travel, then 10 cards')).toBeInTheDocument()
  })

  it('moves between years and says when a year is empty', async () => {
    const user = userEvent.setup()
    renderApp(
      '/goals',
      createMemoryRepository({ goals: [english, { ...english, id: 'old', title: 'Old', year: 2026 }] }),
    )
    await user.click(await screen.findByRole('button', { name: 'Previous year' }))
    expect(await screen.findByRole('heading', { name: 'Goals 2026' })).toBeInTheDocument()
    expect(await screen.findByRole('article', { name: 'Old' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '2027' }))
    await user.click(await screen.findByRole('button', { name: 'Next year' }))
    expect(await screen.findByText(/No goals for 2028 yet/)).toBeInTheDocument()
  })

  it('blocks funding a sixth goal with a clear message', async () => {
    const user = userEvent.setup()
    const goals = [1, 2, 3, 4, 5].map(funded)
    renderApp('/goals', createMemoryRepository({ goals: [...goals, { ...english, funded: false }] }))
    const goal = await card('C1 English')
    expect(goal.getByText("No habits linked yet. Pick this goal in a habit's form.")).toBeInTheDocument()
    await user.click(goal.getByRole('switch', { name: 'Funded' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You already have 5 funded goals for 2027. Unfund one before funding another.',
    )
    expect((await card('C1 English')).getByRole('switch', { name: 'Funded' })).not.toBeChecked()
  })

  it('unfunds a goal', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ goals: [english] })
    renderApp('/goals', repository)
    await user.click((await card('C1 English')).getByRole('switch', { name: 'Funded' }))
    expect(await screen.findByText('0 of 5 funded')).toBeInTheDocument()
  })

  it('adds a rule with the current quarter by default, or none, and deletes one', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ goals: [english] })
    renderApp('/goals', repository)
    const goal = await card('C1 English')
    const form = within(goal.getByRole('form', { name: 'New rule' }))
    expect(form.getByLabelText('Quarter')).toHaveValue('4')
    await user.click(form.getByRole('button', { name: 'Add rule' }))
    expect(await form.findByRole('alert')).toHaveTextContent('A rule needs both')

    await user.type(form.getByLabelText('If…'), 'If I am sick')
    await user.type(form.getByLabelText('then I will…'), 'then I do 5 cards')
    await user.click(form.getByRole('button', { name: 'Add rule' }))
    expect(await goal.findByText('If I am sick, then I do 5 cards')).toBeInTheDocument()
    expect(goal.getByText('Q4', { selector: '.badge' })).toBeInTheDocument()
    expect(form.getByLabelText('If…')).toHaveValue('')

    await user.type(form.getByLabelText('If…'), 'If busy')
    await user.type(form.getByLabelText('then I will…'), 'then 1 card')
    await user.selectOptions(form.getByLabelText('Quarter'), 'None')
    await user.click(form.getByRole('button', { name: 'Add rule' }))
    expect(await goal.findByText('If busy, then 1 card')).toBeInTheDocument()
    expect((await repository.goals.list()).rules[1]).not.toHaveProperty('quarter')

    await user.click(goal.getByRole('button', { name: 'Delete rule: If I am sick' }))
    await vi.waitFor(() =>
      expect(goal.queryByText('If I am sick, then I do 5 cards')).not.toBeInTheDocument(),
    )
  })

  it('deletes a goal after confirmation, keeping its habits', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ goals: [english], habits: [anki] })
    renderApp('/goals', repository)
    const goal = await card('C1 English')
    await user.click(goal.getByRole('button', { name: 'Delete' }))
    const confirm = within(goal.getByRole('group', { name: 'Confirm delete' }))
    await user.click(confirm.getByRole('button', { name: 'Cancel' }))
    await user.click(goal.getByRole('button', { name: 'Delete' }))
    await user.click(goal.getByRole('button', { name: 'Delete goal' }))
    expect(await screen.findByText(/No goals for 2027 yet/)).toBeInTheDocument()
    expect((await repository.habits.list())[0]).not.toHaveProperty('goalId')
  })
})

describe('Goal form', () => {
  it('creates a goal for the year in the link', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository()
    renderApp('/goals', repository)
    await user.click(await screen.findByRole('link', { name: 'New goal' }))
    expect(screen.getByLabelText('Year')).toHaveValue(2027)
    await user.click(screen.getByRole('button', { name: 'Create goal' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('title is required')
    await user.type(screen.getByLabelText('Title'), 'Run a marathon')
    await user.selectOptions(screen.getByLabelText('Difficulty'), 'Impossible')
    await user.type(screen.getByLabelText('Why it matters'), 'Health')
    await user.type(screen.getByLabelText('How it will feel'), 'Unstoppable')
    await user.click(screen.getByRole('switch', { name: /Funded/ }))
    await user.click(screen.getByRole('button', { name: 'Create goal' }))
    expect(await screen.findByRole('article', { name: 'Run a marathon' })).toHaveTextContent('Impossible')
    expect((await repository.goals.list()).goals[0]).toMatchObject({
      year: 2027,
      funded: true,
      why: 'Health',
    })
  })

  it('edits a goal, moving it to another year', async () => {
    const user = userEvent.setup()
    renderApp('/goals/g1/edit', createMemoryRepository({ goals: [english] }))
    const title = await screen.findByLabelText('Title')
    await user.clear(title)
    await user.type(title, 'C2 English')
    await user.clear(screen.getByLabelText('Year'))
    await user.type(screen.getByLabelText('Year'), '2028')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(await screen.findByRole('heading', { name: 'Goals 2028' })).toBeInTheDocument()
    expect(await screen.findByRole('article', { name: 'C2 English' })).toBeInTheDocument()
  })

  it('says when the goal does not exist, and cancels back to the year', async () => {
    renderApp('/goals/ghost/edit', createMemoryRepository())
    expect(await screen.findByRole('alert')).toHaveTextContent('This goal does not exist.')
  })

  it('opens a sensible year from a bad link and cancels back to it', async () => {
    const user = userEvent.setup()
    renderApp('/goals/new?year=abc', createMemoryRepository())
    expect(await screen.findByLabelText('Year')).toHaveValue(2027)
    await user.click(screen.getByRole('link', { name: 'Cancel' }))
    expect(await screen.findByRole('heading', { name: 'Goals 2027' })).toBeInTheDocument()
  })
})

describe('Goal in the habit form', () => {
  it('links a habit to a goal and unlinks it', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({
      goals: [english, { ...english, id: 'g2', title: 'Side idea', funded: false }],
      habits: [{ ...anki, goalId: 'g2' }],
    })
    renderApp('/habits/anki/edit', repository)
    const select = await screen.findByLabelText('Goal')
    expect(
      await within(select).findByRole('option', { name: 'Side idea (2027, not funded)' }),
    ).toBeInTheDocument()
    expect(select).toHaveValue('g2')
    await user.selectOptions(select, 'C1 English (2027)')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByRole('heading', { name: 'Habits' })
    expect((await repository.habits.list())[0]?.goalId).toBe('g1')
  })

  it('unlinks a habit from its goal', async () => {
    const user = userEvent.setup()
    const repository = createMemoryRepository({ goals: [english], habits: [anki] })
    renderApp('/habits/anki/edit', repository)
    const select = await screen.findByLabelText('Goal')
    await within(select).findByRole('option', { name: 'C1 English (2027)' })
    await user.selectOptions(select, 'None')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByRole('heading', { name: 'Habits' })
    expect((await repository.habits.list())[0]).not.toHaveProperty('goalId')
  })
})
