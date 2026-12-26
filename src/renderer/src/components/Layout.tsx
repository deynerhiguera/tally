import { useEffect, useState } from 'react'
import { NavLink, Outlet, useNavigate } from 'react-router'
import { DataVersionContext } from '../api/data-version'
import { useApi } from '../api/useApi'
import { useDemo } from '../api/useDemo'

const links = [
  { to: '/', label: 'Today', end: true },
  { to: '/month', label: 'Month', end: false },
  { to: '/habits', label: 'Habits', end: false },
  { to: '/goals', label: 'Goals', end: false },
  { to: '/review', label: 'Review', end: false },
  { to: '/settings', label: 'Settings', end: false },
]

export function Layout() {
  const { enabled: demo } = useDemo()
  const api = useApi()
  const navigate = useNavigate()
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
      <main className="content">
        <DataVersionContext value={dataVersion}>
          <Outlet />
        </DataVersionContext>
      </main>
    </div>
  )
}
