import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { FIRST_UPLOAD_CONFIRMATION, type FirstUploadPreview, type SyncStatus } from '@shared/api/tally-api'
import { useApi } from '../api/useApi'
import { usePlatform } from '../api/usePlatform'
import { errorMessage } from '../lib/errors'

function formatSyncedAt(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
}

/**
 * Settings → Cloud sync: the Supabase project, sign in, Sync now, and the guarded first upload
 * (a backup and a dry run, then typing the confirmation).
 */
export function SyncSection() {
  const api = useApi()
  const phone = usePlatform() === 'android'
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editingProject, setEditingProject] = useState(false)
  const [preview, setPreview] = useState<FirstUploadPreview | null>(null)

  const load = useCallback(
    () => api.sync.status().then(setStatus, (e: unknown) => setError(errorMessage(e))),
    [api],
  )
  useEffect(() => {
    void load()
    return api.sync.onChanged(() => void load())
  }, [api, load])

  async function run(action: () => Promise<SyncStatus | null>) {
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      if (next) setStatus(next)
    } catch (e) {
      setError(errorMessage(e))
      await load()
    } finally {
      setBusy(false)
    }
  }

  const alerts = (
    <>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!error && status?.error && (
        <p role="alert" className="error">
          {status.error}
        </p>
      )}
      {status?.warning && <p className="warning">{status.warning}</p>}
    </>
  )

  if (!status) {
    return (
      <section className="panel" aria-label="Cloud sync">
        <h2>Cloud sync</h2>
        {alerts}
      </section>
    )
  }

  let body
  if (!status.available) {
    body = <p className="muted">Demo mode is on, so sync is paused. Demo data never syncs.</p>
  } else if (status.url === null || editingProject) {
    body = (
      <ProjectForm
        url={status.url ?? ''}
        busy={busy}
        onCancel={status.url === null ? null : () => setEditingProject(false)}
        onSave={(url, anonKey) =>
          run(async () => {
            const next = await api.sync.configure({ url, anonKey })
            setEditingProject(false)
            setPreview(null)
            return next
          })
        }
      />
    )
  } else if (status.email === null) {
    body = (
      <>
        <p className="muted">
          Project <code>{status.url}</code>.{' '}
          <button type="button" className="link" onClick={() => setEditingProject(true)}>
            Change
          </button>
        </p>
        <SignInForm busy={busy} onSignIn={(email, password) => run(() => api.sync.signIn(email, password))} />
      </>
    )
  } else {
    body = (
      <>
        <p>
          Signed in as <strong>{status.email}</strong> · <code>{status.url}</code>
        </p>
        <p className="muted" role="status">
          {status.lastSyncAt ? `Last synced ${formatSyncedAt(status.lastSyncAt)}.` : 'Not synced yet.'}{' '}
          {status.pending > 0
            ? `${status.pending} local ${status.pending === 1 ? 'change' : 'changes'} to upload.`
            : 'Everything is uploaded.'}
        </p>
        {status.needsFirstUpload ? (
          <FirstUpload
            preview={preview}
            busy={busy}
            device={phone ? 'phone' : 'Mac'}
            onPreview={() =>
              run(async () => {
                setPreview(await api.sync.previewFirstUpload())
                return null
              })
            }
            onUpload={(confirmation) =>
              run(async () => {
                const next = await api.sync.syncNow(confirmation)
                setPreview(null)
                return next
              })
            }
          />
        ) : (
          <div className="button-row">
            <button type="button" onClick={() => void run(() => api.sync.syncNow())} disabled={busy}>
              {busy || status.syncing ? 'Syncing…' : 'Sync now'}
            </button>
            <button type="button" onClick={() => void run(() => api.sync.signOut())} disabled={busy}>
              Sign out
            </button>
          </div>
        )}
      </>
    )
  }

  return (
    <section className="panel" aria-label="Cloud sync">
      <h2>Cloud sync</h2>
      {phone ? (
        <p className="muted">
          Keeps this phone and Tally on your Mac in step through your own Supabase project. Your data stays on
          this phone too and works offline; Tally syncs when it opens, when you come back to it, right after a
          change and every 5 minutes. Pull down on any screen to sync now. The newest edit wins.
        </p>
      ) : (
        <p className="muted">
          Keeps this Mac and the Tally phone app in step through your own Supabase project. Your data stays on
          this Mac too and works offline; Tally syncs when it opens and every 5 minutes. The newest edit wins.
        </p>
      )}
      {body}
      {alerts}
    </section>
  )
}

function ProjectForm({
  url,
  busy,
  onSave,
  onCancel,
}: {
  url: string
  busy: boolean
  onSave: (url: string, anonKey: string) => void
  onCancel: (() => void) | null
}) {
  const [draftUrl, setDraftUrl] = useState(url)
  const [anonKey, setAnonKey] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    onSave(draftUrl, anonKey)
  }
  return (
    <form className="sync-form" onSubmit={submit}>
      <label className="field">
        <span>Project URL</span>
        <input
          type="url"
          value={draftUrl}
          placeholder="https://your-project.supabase.co"
          onChange={(e) => setDraftUrl(e.target.value)}
          required
        />
      </label>
      <label className="field">
        <span>Publishable key</span>
        <input type="password" value={anonKey} onChange={(e) => setAnonKey(e.target.value)} required />
      </label>
      <p className="muted">
        In Supabase: Project Settings → API Keys. Use the publishable (or legacy anon) key, never the secret
        or service key. Push the Tally migrations first (npx supabase db push).
      </p>
      <div className="button-row">
        {onCancel && (
          <button type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
        <button type="submit" disabled={busy}>
          Save project
        </button>
      </div>
    </form>
  )
}

function SignInForm({
  busy,
  onSignIn,
}: {
  busy: boolean
  onSignIn: (email: string, password: string) => void
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  function submit(event: FormEvent) {
    event.preventDefault()
    onSignIn(email, password)
  }
  return (
    <form className="sync-form" onSubmit={submit}>
      <label className="field">
        <span>Email</span>
        <input
          type="email"
          autoComplete="username"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
      </label>
      <label className="field">
        <span>Password</span>
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
        />
      </label>
      <div className="button-row">
        <button type="submit" disabled={busy}>
          Sign in
        </button>
      </div>
    </form>
  )
}

function FirstUpload({
  preview,
  busy,
  onPreview,
  onUpload,
  device,
}: {
  preview: FirstUploadPreview | null
  device: 'Mac' | 'phone'
  busy: boolean
  onPreview: () => void
  onUpload: (confirmation: string) => void
}) {
  const [confirmation, setConfirmation] = useState('')
  if (!preview) {
    return (
      <div className="import-preview">
        <p>
          The first sync uploads the data on this {device} to your Supabase project. Tally makes a backup and
          shows what will be uploaded before anything leaves this {device}.
        </p>
        <div className="button-row">
          <button type="button" onClick={onPreview} disabled={busy}>
            Back up and preview
          </button>
        </div>
      </div>
    )
  }
  const total = preview.counts.reduce((sum, count) => sum + count.rows + count.deleted, 0)
  return (
    <div className="import-preview" role="region" aria-label="First upload preview">
      <p>
        Backup saved to <code>{preview.backupPath}</code>.
      </p>
      <table className="sync-counts">
        <caption>Will be uploaded ({total} rows)</caption>
        <thead>
          <tr>
            <th scope="col">Table</th>
            <th scope="col">Rows</th>
            <th scope="col">Deleted</th>
          </tr>
        </thead>
        <tbody>
          {preview.counts.map((count) => (
            <tr key={count.kind}>
              <th scope="row">{count.label}</th>
              <td>{count.rows}</td>
              <td>{count.deleted}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <label className="field">
        <span>Type “{FIRST_UPLOAD_CONFIRMATION}” to upload</span>
        <input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} autoComplete="off" />
      </label>
      <div className="button-row">
        <button
          type="button"
          className="danger"
          disabled={busy || confirmation !== FIRST_UPLOAD_CONFIRMATION}
          onClick={() => onUpload(confirmation)}
        >
          Upload my data
        </button>
      </div>
    </div>
  )
}
