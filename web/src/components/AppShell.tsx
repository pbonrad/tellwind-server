import type { ReactNode } from 'react'
import { NavLink, useNavigate } from 'react-router'
import type { Boat, BoatWithStatus } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { useLogout, useSession } from '../app/session.ts'
import { formatRelative } from '../format/time.ts'
import { i18n, t, type MessageKey } from '../i18n/index.ts'
import { Icon, type IconName } from './Icon.tsx'
import { ThemeToggle } from './ThemeToggle.tsx'

const SECTIONS: Array<{ to: string; label: MessageKey; icon: IconName; end?: boolean }> = [
  { to: '', label: 'nav.dashboard', icon: 'dashboard', end: true },
  { to: 'tracks', label: 'nav.tracks', icon: 'tracks' },
  { to: 'trips', label: 'nav.trips', icon: 'trips' },
  { to: 'imports', label: 'nav.imports', icon: 'imports' },
]

/**
 * Frame of every logged-in page: header (name, boat switcher, account) and the section
 * navigation, a top bar on wide screens and a tab bar at the bottom on phones.
 */
export function AppShell({ boat, boats = [], children }: { boat?: Boat | BoatWithStatus; boats?: Boat[]; children: ReactNode }) {
  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        {t('app.skipToContent')}
      </a>
      <header className="topbar">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={28} height={28} />
          <span>{t('app.name')}</span>
        </div>
        {boat ? <BoatSwitcher boat={boat} boats={boats} /> : null}
        {boat ? <SectionNav boatId={boat.id} className="nav-top" /> : null}
        <div className="topbar-end">
          <ThemeToggle />
          <UserMenu />
        </div>
      </header>
      <main id="main" className="content" tabIndex={-1}>
        {children}
      </main>
      {boat ? <SectionNav boatId={boat.id} className="nav-bottom" /> : null}
    </div>
  )
}

function SectionNav({ boatId, className }: { boatId: string; className: string }) {
  const base = `/boats/${encodeURIComponent(boatId)}`
  return (
    <nav className={className} aria-label={t('nav.main')}>
      {SECTIONS.map((s) => (
        <NavLink key={s.to} to={s.to ? `${base}/${s.to}` : base} end={s.end ?? false}>
          <Icon name={s.icon} />
          <span>{t(s.label)}</span>
        </NavLink>
      ))}
    </nav>
  )
}

function BoatSwitcher({ boat, boats }: { boat: Boat | BoatWithStatus; boats: Boat[] }) {
  const navigate = useNavigate()
  if (boats.length < 2) {
    return (
      <div className="boat-name">
        <BoatIcon boat={boat} />
        <span>{boatName(boat)}</span>
      </div>
    )
  }
  return (
    <div className="boat-name">
      <BoatIcon boat={boat} />
      <label>
        <span className="visually-hidden">{t('boat.switch')}</span>
        <select value={boat.id} onChange={(e) => navigate(`/boats/${encodeURIComponent(e.target.value)}`)}>
          {boats.map((b) => (
            <option key={b.id} value={b.id}>
              {boatName(b)}
            </option>
          ))}
        </select>
      </label>
    </div>
  )
}

/**
 * The boat icon with a dot: green while the boat sends data (last upload under 30 min ago, i.e.
 * sailing or moored), grey when offline. Said in words as a tooltip and for screen readers.
 */
function BoatIcon({ boat }: { boat: Boat | BoatWithStatus }) {
  const status = 'status' in boat ? boat.status : undefined
  if (!status) return <Icon name="boat" />
  const online = status.state !== 'offline'
  const when = status.lastSeenAt ? formatRelative(status.lastSeenAt, i18n.language, new Date()) : null
  const label =
    when === null ? t('boat.neverSeen') : online ? t('boat.online', { when }) : t('boat.offline', { when })
  return (
    <span className="boat-icon" title={label}>
      <Icon name="boat" />
      <span className={online ? 'boat-dot boat-dot-online' : 'boat-dot'} aria-hidden="true" />
      <span className="visually-hidden">{label}</span>
    </span>
  )
}

function UserMenu() {
  const session = useSession().data
  const logout = useLogout()
  const navigate = useNavigate()
  if (!session) return null
  return (
    <div className="user-menu">
      <span className="user-name" title={t('user.signedInAs', { username: session.user.username })}>
        <Icon name="user" />
        <span>{session.user.username}</span>
      </span>
      <button
        type="button"
        className="button-quiet"
        aria-label={t('user.logout')}
        title={t('user.logout')}
        onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })}
        disabled={logout.isPending}
      >
        <Icon name="logout" />
        <span>{t('user.logout')}</span>
      </button>
    </div>
  )
}
