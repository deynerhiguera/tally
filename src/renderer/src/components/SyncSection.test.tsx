import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRepository } from '@shared/api/memory-repository'
import type { SyncStatus, TallyApi } from '@shared/api/tally-api'
import { renderApp } from '../test/render'

const signedOut: SyncStatus = {
  available: true,
  url: 'https://abc.supabase.co',
  email: null,
  lastSyncAt: null,
  pending: 0,
  needsFirstUpload: false,
  syncing: false,
  error: null,
  warning: null,
}
const signedIn: SyncStatus = { ...signedOut, email: 'me@example.com', lastSyncAt: '2026-12-26T15:30:00.000Z' }

/** A sync API whose status the test controls; every call is recorded. */
function fakeSync(initial: SyncStatus) {
  let status = initial
  const listeners = new Set<(dataChanged: boolean) => void>()
  const set = (next: Partial<SyncStatus>) => (status = { ...status, ...next })
  const sync: TallyApi['sync'] = {
    status: vi.fn(async () => status),
    configure: vi.fn(async ({ url }) => set({ url })),
    signIn: vi.fn(async (email: string) => set({ email })),
    signOut: vi.fn(async () => set({ email: null })),
    previewFirstUpload: vi.fn(async () => ({
      backupPath: '/Users/me/Library/Application Support/Tally/backups/before-first-sync.json',
      counts: [
        { kind: 'habit' as const, label: 'Habits', rows: 17, deleted: 0 },
        { kind: 'log' as const, label: 'Logs', rows: 240, deleted: 3 },
      ],
    })),
    syncNow: vi.fn(async () => set({ needsFirstUpload: false, pending: 0 })),
    onChanged: (next) => {
      listeners.add(next)
      return () => listeners.delete(next)
    },
  }
  return {
    sync,
    set,
    notify: (dataChanged: boolean) => listeners.forEach((listener) => listener(dataChanged)),
  }
}

const panel = () => within(screen.getByRole('region', { name: 'Cloud sync' }))

describe('Cloud sync settings', () => {
  it('asks for the Supabase project first', async () => {
    const { sync } = fakeSync({ ...signedOut, url: null })
    renderApp('/settings', createMemoryRepository(), { sync })
    await userEvent.type(await panel().findByLabelText('Project URL'), 'https://abc.supabase.co')
    await userEvent.type(panel().getByLabelText('Publishable key'), 'anon-key-0123456789-abcdef')
    await userEvent.click(panel().getByRole('button', { name: 'Save project' }))
    expect(sync.configure).toHaveBeenCalledWith({
      url: 'https://abc.supabase.co',
      anonKey: 'anon-key-0123456789-abcdef',
    })
    expect(await panel().findByLabelText('Email')).toBeInTheDocument()
  })

  it('signs in, and lets you change the project', async () => {
    const { sync } = fakeSync(signedOut)
    renderApp('/settings', createMemoryRepository(), { sync })
    await userEvent.type(await panel().findByLabelText('Email'), 'me@example.com')
    await userEvent.type(panel().getByLabelText('Password'), 'secret1')
    await userEvent.click(panel().getByRole('button', { name: 'Sign in' }))
    expect(sync.signIn).toHaveBeenCalledWith('me@example.com', 'secret1')
    expect(await panel().findByText('me@example.com')).toBeInTheDocument()
  })

  it('opens the project form from Change, and cancels', async () => {
    const { sync } = fakeSync(signedOut)
    renderApp('/settings', createMemoryRepository(), { sync })
    await userEvent.click(await panel().findByRole('button', { name: 'Change' }))
    expect(panel().getByLabelText('Project URL')).toHaveValue('https://abc.supabase.co')
    await userEvent.click(panel().getByRole('button', { name: 'Cancel' }))
    expect(panel().getByLabelText('Email')).toBeInTheDocument()
  })

  it('shows a backup and a dry run before the first upload, and waits for "run it"', async () => {
    const { sync } = fakeSync({ ...signedIn, lastSyncAt: null, pending: 260, needsFirstUpload: true })
    renderApp('/settings', createMemoryRepository(), { sync })
    expect(await panel().findByText(/Not synced yet\. 260 local changes to upload\./)).toBeInTheDocument()
    await userEvent.click(panel().getByRole('button', { name: 'Back up and preview' }))

    const preview = within(await screen.findByRole('region', { name: 'First upload preview' }))
    expect(preview.getByText(/before-first-sync\.json/)).toBeInTheDocument()
    expect(preview.getByRole('table', { name: 'Will be uploaded (260 rows)' })).toBeInTheDocument()
    expect(preview.getByRole('row', { name: 'Logs 240 3' })).toBeInTheDocument()
    const upload = preview.getByRole('button', { name: 'Upload my data' })
    expect(upload).toBeDisabled()
    await userEvent.type(preview.getByLabelText('Type “run it” to upload'), 'run i')
    expect(upload).toBeDisabled()
    await userEvent.type(preview.getByLabelText('Type “run it” to upload'), 't')
    await userEvent.click(upload)
    expect(sync.syncNow).toHaveBeenCalledWith('run it')
    expect(await panel().findByRole('button', { name: 'Sync now' })).toBeInTheDocument()
  })

  it('syncs now, shows errors and warnings, and signs out', async () => {
    const { sync, set, notify } = fakeSync({ ...signedIn, pending: 1, warning: 'Clock is off.' })
    renderApp('/settings', createMemoryRepository(), { sync })
    expect(await panel().findByText(/Last synced .*1 local change to upload\./)).toBeInTheDocument()
    expect(panel().getByText('Clock is off.')).toBeInTheDocument()

    vi.mocked(sync.syncNow).mockRejectedValueOnce(new Error('Could not reach Supabase.'))
    await userEvent.click(panel().getByRole('button', { name: 'Sync now' }))
    expect(await panel().findByRole('alert')).toHaveTextContent('Could not reach Supabase.')
    await userEvent.click(panel().getByRole('button', { name: 'Sync now' }))
    expect(await panel().findByText(/Everything is uploaded\./)).toBeInTheDocument()

    // An automatic sync that failed shows its error too.
    set({ error: 'Wrong email or password.' })
    await act(async () => notify(false))
    expect(await panel().findByText('Wrong email or password.')).toBeInTheDocument()

    await userEvent.click(panel().getByRole('button', { name: 'Sign out' }))
    expect(sync.signOut).toHaveBeenCalled()
    expect(await panel().findByLabelText('Email')).toBeInTheDocument()
  })

  it('says sync is paused in demo mode', async () => {
    const { sync } = fakeSync({ ...signedIn, available: false })
    renderApp('/settings', createMemoryRepository(), { sync })
    expect(await panel().findByText(/Demo data never syncs/)).toBeInTheDocument()
    expect(panel().queryByRole('button', { name: 'Sync now' })).not.toBeInTheDocument()
  })

  it('shows a status that fails to load as an error', async () => {
    const { sync } = fakeSync(signedIn)
    vi.mocked(sync.status).mockRejectedValueOnce(new Error('No connection to the app.'))
    renderApp('/settings', createMemoryRepository(), { sync })
    expect(await panel().findByRole('alert')).toHaveTextContent('No connection to the app.')
  })
})

describe('after a sync pulls data', () => {
  it('reloads the screen without leaving it', async () => {
    const repository = createMemoryRepository()
    const { sync, notify } = fakeSync(signedIn)
    renderApp('/habits', repository, { sync })
    expect(await screen.findByText(/No habits yet/i)).toBeInTheDocument()
    await repository.habits.create({
      name: 'Basketball',
      kind: 'BUILD',
      target: { type: 'DAILY_CHECK' },
      startDate: '2026-12-01',
    })
    // A status-only change doesn't reload; pulled data does.
    await act(async () => notify(false))
    expect(screen.queryByText('Basketball')).not.toBeInTheDocument()
    await act(async () => notify(true))
    expect(await screen.findByText('Basketball')).toBeInTheDocument()
  })
})
