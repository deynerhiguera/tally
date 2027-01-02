import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SyncStatus, TallyApi } from '@shared/api/tally-api'
import { createMemoryRepository } from '@shared/api/memory-repository'
import { renderApp } from '../test/render'
import { PULL_THRESHOLD } from './PullToRefresh'

const status = (change: Partial<SyncStatus> = {}): SyncStatus => ({
  available: true,
  url: 'https://abc.supabase.co',
  email: 'me@example.com',
  lastSyncAt: null,
  pending: 0,
  needsFirstUpload: false,
  syncing: false,
  error: null,
  warning: null,
  ...change,
})

function fakeSync(current: SyncStatus): TallyApi['sync'] & { syncNow: ReturnType<typeof vi.fn> } {
  return {
    status: async () => current,
    configure: async () => current,
    signIn: async () => current,
    signOut: async () => current,
    previewFirstUpload: async () => ({ backupPath: '', counts: [] }),
    syncNow: vi.fn(async () => current),
    onChanged: () => () => undefined,
  }
}

/** A phone-sized screen: matchMedia says the phone query matches. */
function usePhoneScreen() {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    )
    vi.stubGlobal('scrollTo', vi.fn())
  })
  afterEach(() => vi.unstubAllGlobals())
}

function pull(distance: number) {
  fireEvent.touchStart(window, { touches: [{ clientY: 100 }] })
  fireEvent.touchMove(window, { touches: [{ clientY: 100 + distance }] })
  fireEvent.touchEnd(window, { touches: [] })
}

describe('phone layout', () => {
  usePhoneScreen()

  it('keeps working when scrollTo returns a Promise, as newer WebViews do', async () => {
    vi.stubGlobal(
      'scrollTo',
      vi.fn(() => Promise.resolve()),
    )
    const user = userEvent.setup()
    renderApp('/')
    const tabs = within(await screen.findByRole('navigation', { name: 'Main' }))
    await user.click(tabs.getByRole('link', { name: 'Month' }))
    expect(await screen.findByRole('heading', { level: 1, name: /\d{4}$/ })).toBeInTheDocument()
    await user.click(tabs.getByRole('link', { name: 'Habits' }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Habits' })).toBeInTheDocument()
  })

  it('puts the main screens in bottom tabs and Review and Settings in the top bar', async () => {
    renderApp('/')
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
    const tabs = screen.getByRole('navigation', { name: 'Main' })
    expect(
      within(tabs)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Today', 'Month', 'Habits', 'Goals'])
    await userEvent.click(within(tabs).getByRole('link', { name: 'Habits' }))
    expect(await screen.findByRole('heading', { name: 'Habits' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: 'Settings' }))
    expect(await screen.findByRole('heading', { name: 'Settings' })).toBeInTheDocument()
  })

  it('syncs on pull to refresh when the account is ready', async () => {
    const sync = fakeSync(status())
    renderApp('/', createMemoryRepository(), { sync })
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()

    pull(PULL_THRESHOLD - 10)
    expect(sync.syncNow).not.toHaveBeenCalled()

    fireEvent.touchStart(window, { touches: [{ clientY: 100 }] })
    fireEvent.touchMove(window, { touches: [{ clientY: 100 + PULL_THRESHOLD }] })
    expect(screen.getByRole('status')).toHaveTextContent('Release to sync')
    await act(async () => {
      fireEvent.touchEnd(window, { touches: [] })
    })
    expect(sync.syncNow).toHaveBeenCalledTimes(1)
    expect(sync.syncNow).toHaveBeenCalledWith()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('only reloads the screen on pull to refresh when sync is not ready', async () => {
    for (const current of [
      status({ email: null }),
      status({ needsFirstUpload: true }),
      status({ available: false }),
    ]) {
      const sync = fakeSync(current)
      const { unmount } = renderApp('/', createMemoryRepository(), { sync })
      expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
      await act(async () => pull(PULL_THRESHOLD + 20))
      expect(sync.syncNow).not.toHaveBeenCalled()
      unmount()
    }
  })

  it('hides the Mac-only settings on Android', async () => {
    renderApp('/settings', createMemoryRepository(), {
      app: {
        getInfo: async () => ({ name: 'Tally', version: 'test', platform: 'android' }),
        onNavigate: () => () => undefined,
      },
    })
    expect(await screen.findByRole('region', { name: 'Demo mode' })).toBeInTheDocument()
    await act(async () => undefined)
    for (const name of ['Daily reminder', 'Never miss twice', 'Menu bar', 'Backup']) {
      expect(screen.queryByRole('region', { name })).not.toBeInTheDocument()
    }
  })
})

describe('desktop layout', () => {
  it('keeps the sidebar with every screen and no tab bar', async () => {
    renderApp('/')
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument()
    const nav = screen.getByRole('navigation', { name: 'Main' })
    expect(within(nav).getAllByRole('link')).toHaveLength(6)
    expect(document.querySelector('.tabbar')).toBeNull()
  })
})
