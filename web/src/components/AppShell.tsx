import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { VersionLink } from './Version.tsx'
import { ConnectionBanner } from './ConnectionBanner.tsx'
import { UpdateBanner } from './UpdateBanner.tsx'
import { NavLink, useNavigate } from 'react-router'
import type { Boat, BoatWithStatus } from '../api/schema.gen.ts'
import { boatName, isOwner } from '../app/boats.ts'
import { useLogout, useSession } from '../app/session.ts'
import { formatLastSeen, formatRelative } from '../format/time.ts'
import { i18n, t, type MessageKey } from '../i18n/index.ts'
import { Icon, type IconName } from './Icon.tsx'
import { ThemeToggle } from './ThemeToggle.tsx'
import { NotifyBell } from '../notify/NotifyBell.tsx'

const SECTIONS: Array<{ to: string; label: MessageKey; icon: IconName; end?: boolean }> = [
  { to: '', label: 'nav.dashboard', icon: 'dashboard', end: true },
  { to: 'tracks', label: 'nav.tracks', icon: 'tracks' },
  { to: 'routes', label: 'nav.routes', icon: 'routes' },
  { to: 'trips', label: 'nav.trips', icon: 'trips' },
  { to: 'stats', label: 'nav.stats', icon: 'stats' },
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
          {boat ? <NotifyBell boatId={boat.id} /> : null}
          <ThemeToggle />
          <UserMenu boatId={boat && isOwner(boat) ? boat.id : undefined} />
        </div>
      </header>
      <ConnectionBanner />
      <UpdateBanner />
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
  const when = status.lastSeenAt ? (online ? formatRelative : formatLastSeen)(status.lastSeenAt, i18n.language, new Date()) : null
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

/**
 * The user name opens a small menu: Settings, Shared links, Crew and Imports (of the current boat, owner only) and Log out. On narrow headers only the user icon
 * shows; the name stays in the menu.
 */
function UserMenu({ boatId }: { boatId?: string | undefined }) {
  const session = useSession().data
  const logout = useLogout()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  if (!session) return null
  const username = session.user.username
  return (
    <div className="user-menu menu" ref={root}>
      <button
        type="button"
        className="button-quiet user-name"
        aria-expanded={open}
        aria-controls={id}
        aria-label={t('user.menuFor', { username })}
        title={t('user.signedInAs', { username })}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="user" />
        <span>{username}</span>
        <Icon name="caret" size={16} />
      </button>
      {open ? (
        <div className="menu-popover user-popover" id={id} role="group" aria-label={t('user.menu')}>
          <p className="user-popover-name">{t('user.signedInAs', { username })}</p>
          <NavLink to="/settings" onClick={() => setOpen(false)}>
            <Icon name="settings" size={18} />
            <span className="menu-option">{t('user.settings')}</span>
          </NavLink>
          <NavLink to="/shares" onClick={() => setOpen(false)}>
            <Icon name="share" size={18} />
            <span className="menu-option">{t('user.shares')}</span>
          </NavLink>
          {boatId ? (
            // the owner's (boatId only then), of the current boat; rarely needed, so here rather than in the section nav
            <>
              <NavLink to={`/boats/${encodeURIComponent(boatId)}/crew`} onClick={() => setOpen(false)}>
                <Icon name="crew" size={18} />
                <span className="menu-option">{t('crew.title')}</span>
              </NavLink>
              <NavLink to={`/boats/${encodeURIComponent(boatId)}/imports`} onClick={() => setOpen(false)}>
                <Icon name="imports" size={18} />
                <span className="menu-option">{t('nav.imports')}</span>
              </NavLink>
            </>
          ) : null}
          <button
            type="button"
            disabled={logout.isPending}
            onClick={() => logout.mutate(undefined, { onSettled: () => navigate('/login', { replace: true }) })}
          >
            <Icon name="logout" size={18} />
            <span className="menu-option">{t('user.logout')}</span>
          </button>
          <VersionLink className="user-popover-version" />
        </div>
      ) : null}
    </div>
  )
}
