import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { DataVersionContext } from '../api/data-version'
import { useApi } from '../api/useApi'
import { useDemo } from '../api/useDemo'
import { usePhoneLayout } from '../lib/usePhoneLayout'
import { PullToRefresh } from './PullToRefresh'

const links = [
  { to: '/', label: 'Today', end: true },
  { to: '/month', label: 'Month', end: false },
  { to: '/habits', label: 'Habits', end: false },
  { to: '/goals', label: 'Goals', end: false },
  { to: '/review', label: 'Review', end: false },
  { to: '/settings', label: 'Settings', end: false },
]

/** Phone layout: the four main screens are bottom tabs; Review and Settings sit in the top bar. */
const tabs: { to: string; label: string; end: boolean; icon: ReactNode }[] = [
  {
    to: '/',
    label: 'Today',
    end: true,
    icon: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="m8 12.5 2.8 2.8L16.5 9.5" />
      </>
    ),
  },
  {
    to: '/month',
    label: 'Month',
    end: false,
    icon: (
      <>
        <rect x="3.5" y="5" width="17" height="15" rx="2" />
        <path d="M3.5 10h17M8 3v4M16 3v4" />
      </>
    ),
  },
  {
    to: '/habits',
    label: 'Habits',
    end: false,
    icon: <path d="M9 6.5h11M9 12h11M9 17.5h11M4.5 6.5h.01M4.5 12h.01M4.5 17.5h.01" />,
  },
  {
    to: '/goals',
    label: 'Goals',
    end: false,
    icon: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="0.8" />
      </>
    ),
  },
]

export function Layout() {
  const { enabled: demo } = useDemo()
  const api = useApi()
  const navigate = useNavigate()
  const phone = usePhoneLayout()
  const [dataVersion, setDataVersion] = useState(0)

  // The platform can ask for a screen, e.g. Today when a reminder notification is clicked.
  useEffect(
    () =>
      api.app.onNavigate((path) => {
        if (path.startsWith('/')) void navigate(path)
      }),
    [api, navigate],
  )
  // Data pulled by a sync: screens reload (see useDataVersion).
  useEffect(
    () =>
      api.sync.onChanged((dataChanged) => {
        if (dataChanged) setDataVersion((n) => n + 1)
      }),
    [api],
  )
  // Pull to refresh: sync when the account is ready for it, then reload the screen either way.
  const refresh = useCallback(async () => {
    try {
      const status = await api.sync.status()
      if (status.available && status.email !== null && !status.needsFirstUpload) {
        await api.sync.syncNow()
      }
    } finally {
      setDataVersion((n) => n + 1)
    }
  }, [api])

  const content = (
    <DataVersionContext value={dataVersion}>
      <Outlet />
    </DataVersionContext>
  )
  if (phone) return <PhoneLayout demo={demo === true} content={content} onRefresh={refresh} />
  return (
    <div className="layout">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">Tally</div>
        {demo && (
          <NavLink
            to="/settings"
            className="demo-badge"
            title="Showing example data. Turn it off in Settings."
          >
            Demo data
          </NavLink>
        )}
        {links.map((link) => (
          <NavLink key={link.to} to={link.to} end={link.end} className="nav-link">
            {link.label}
          </NavLink>
        ))}
      </nav>
      <main className="content">{content}</main>
    </div>
  )
}

function PhoneLayout({
  demo,
  content,
  onRefresh,
}: {
  demo: boolean
  content: ReactNode
  onRefresh: () => Promise<void>
}) {
  const { pathname } = useLocation()
  // A new screen starts at the top, like a native app. The braces matter: newer WebViews return a
  // Promise from scrollTo, and an effect must return nothing or a clean-up function.
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [pathname])
  return (
    <div className="layout phone">
      <header className="topbar">
        <span className="brand">Tally</span>
        {demo && (
          <NavLink to="/settings" className="demo-badge">
            Demo data
          </NavLink>
        )}
        <span className="topbar-links">
          <NavLink to="/review" className="topbar-link">
            Review
          </NavLink>
          <NavLink to="/settings" className="topbar-link">
            Settings
          </NavLink>
        </span>
      </header>
      <PullToRefresh onRefresh={onRefresh} />
      <main className="content">{content}</main>
      <nav className="tabbar" aria-label="Main">
        {tabs.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.end} className="tab">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {tab.icon}
            </svg>
            <span>{tab.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}
