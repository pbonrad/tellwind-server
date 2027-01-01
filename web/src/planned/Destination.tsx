import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Destination, DestinationProposal, Position, SharedDestination } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { shortEndName, type NamedEnd } from '../dashboard/values.ts'
import { formatEta } from '../format/eta.ts'
import { formatClock } from '../format/time.ts'
import { formatDistance, formatDuration } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { errorText, Loading } from '../pages/misc.tsx'
import { countryName, FlaggedName } from '../stats/flags.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { closedOnTheWay } from './closed.ts'
import { useDestinationSentence, useDestinations, useRemoveDestination, useSetDestination } from './queries.ts'

/**
 * Where the boat is bound for, as the last line of a track's start and end: hollow pin, name, ETA, then time
 * and distance to go. Offline the numbers are as of the last position. `action`: the pencil (owner and crew).
 */
export function DestinationRow({
  destination: d,
  now,
  offline,
  action,
  route,
  level,
  stops = [],
  closed,
}: {
  destination: SharedDestination
  now: Date
  offline: boolean
  action?: ReactNode
  /** Owner and crew: the name opens the destination's route. */
  route?: { boatId: string; routeId: string; reverse: boolean }
  /** Owner and crew: how demanding the way ahead is (0.28). */
  level?: ReactNode
  /** Owner and crew: the locks and bridges ahead that the ETA counts (0.37). */
  stops?: Destination['stops'] | undefined
  /** Owner and crew: why there is no ETA. */
  closed?: Destination['closed'] | undefined
}) {
  const count = (kind: 'lock' | 'bridge') => stops.filter((s) => s.kind === kind).length
  const [locks, bridges] = offline ? [0, 0] : [count('lock'), count('bridge')]
  const left = d.eta && !offline ? (Date.parse(d.eta) - now.getTime()) / 1000 : 0
  const details = [
    left >= 60 ? formatDuration(left) : null,
    d.distance !== null ? formatDistance(d.distance) : null,
    offline && d.eta && d.asOf ? t('destination.asOf', { time: formatClock(d.asOf, now) }) : null,
  ].filter(Boolean)
  return (
    <li className="destination-row">
      <PinIcon kind="destination" home={d.home} />
      <span className="end-name">
        <span className="visually-hidden">{t('destination.notThereYet')}: </span>
        {route ? (
          <RouteName {...route}>
            <FlaggedName end={d} />
          </RouteName>
        ) : (
          <FlaggedName end={d} />
        )}
        {action}
      </span>
      {d.eta ? <span className="end-time">{t('destination.eta', { time: formatEta(d.eta, now) })}</span> : closed && !offline ? <span className="end-time route-closed">{closedOnTheWay(closed, now)}</span> : null}
      {details.length ? (
        <span className="destination-details muted">
          {details.join(' · ')}
          {left >= 60 || d.distance !== null ? ` ${t('destination.toGo')}` : ''}
          {locks ? ` · ${tn('destination.locks', locks)}` : ''}
          {bridges ? ` · ${tn('destination.bridges', bridges)}` : ''}
        </span>
      ) : null}
      {level ? <span className="destination-level">{level}</span> : null}
    </li>
  )
}

/** The destination on its own: no track yet, or a shared trip (which shows no start and end). */
export function DestinationSection({ children }: { children: ReactNode }) {
  return (
    <section className="destination-section" aria-label={t('destination.title')}>
      <h2 className="section-label">{t('destination.title')}</h2>
      <ol className="track-ends">{children}</ol>
    </section>
  )
}

/** The destination's name as a link to its route (dashboard); the route page's back link then leads to the dashboard. */
function RouteName({ boatId, routeId, reverse, children }: { boatId: string; routeId: string; reverse: boolean; children: ReactNode }) {
  const dashboard = `/boats/${encodeURIComponent(boatId)}`
  return (
    <Link
      className="route-name-link"
      to={`${dashboard}/routes/${encodeURIComponent(routeId)}${reverse ? '?reverse=1' : ''}`}
      state={{ back: { to: dashboard, label: t('nav.dashboard') } } satisfies BackState}
      title={t('destination.openRoute')}
    >
      {children}
    </Link>
  )
}

/** Owner's and crew's dashboard under way: the row with its pencil (the name opens the route), or "Set destination". */
export function UnderwayDestination({
  boatId,
  destination,
  now,
  offline,
  onEdit,
  level,
}: {
  boatId: string
  destination: Destination | null
  now: Date
  offline: boolean
  onEdit: () => void
  level?: ReactNode
}) {
  return destination ? (
    <DestinationRow
      destination={destination}
      now={now}
      offline={offline}
      action={<EditButton onClick={onEdit} />}
      route={{ boatId, routeId: destination.routeId, reverse: destination.reverse }}
      level={level}
      stops={destination.stops}
      closed={destination.closed}
    />
  ) : (
    <li className="destination-row">
      <PinIcon kind="destination" />
      <button type="button" className="button-quiet button-small destination-set" onClick={onEdit}>
        {t('destination.set')}
      </button>
    </li>
  )
}

/** Mooring mode (owner and crew only): where the boat goes next. `level`: how demanding leaving now is (0.28). */
export function NextDestination({ boatId, destination: d, onEdit, level }: { boatId: string; destination: Destination | null; onEdit: () => void; level?: ReactNode }) {
  return d ? (
    <div className="next-destination">
      <PinIcon kind="destination" home={d.home} size={20} />
      <div className="next-destination-text">
        <h2 className="next-destination-label">{t('destination.next')}</h2>
        <p>
          <span className="end-name">
            <RouteName boatId={boatId} routeId={d.routeId} reverse={d.reverse}>
              <FlaggedName end={d} />
            </RouteName>
          </span>
          {d.distance !== null ? <span className="muted">{formatDistance(d.distance)}</span> : null}
          {level}
        </p>
      </div>
      <EditButton onClick={onEdit} />
    </div>
  ) : (
    <button type="button" className="add-row next-destination-add" onClick={onEdit}>
      <PinIcon kind="destination" size={20} />
      <span>{t('destination.setNext')}</span>
    </button>
  )
}

function EditButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="icon-button end-edit" onClick={onClick} aria-label={t('destination.change')} title={t('destination.change')}>
      <Icon name="pencil" size={15} />
    </button>
  )
}

/** Whether every word typed is in the place or its country. */
function matches(p: NamedEnd, q: string): boolean {
  const text = [shortEndName(p), p.place?.state, p.place ? countryName(p.place.country) : null].filter(Boolean).join(' ').toLocaleLowerCase()
  return q.toLocaleLowerCase().trim().split(/\s+/).every((word) => text.includes(word))
}

/** Comparing the way to a place with the one sailed now; without one it is picked on the map there. */
export const sailHref = (boatId: string, to?: Pick<Position, 'latitude' | 'longitude'>) => `/boats/${encodeURIComponent(boatId)}/sail${to ? `?to=${to.latitude.toFixed(6)},${to.longitude.toFixed(6)}` : ''}`

/** In "Where to?", also where no route leads anywhere from here. */
export function PickOnMap({ boatId }: { boatId: string }) {
  return (
    <Link className="button-secondary destination-pick" to={sailHref(boatId)}>
      <PinIcon kind="destination" size={18} />
      {t('destination.pickOnMap')}
    </Link>
  )
}

/** One place to choose. */
export interface Choice {
  key: string
  end: NamedEnd & { home: boolean }
  current: boolean
  /** At the end of the row, and below the name. */
  aside?: string
  details?: string
}

/** Places to choose from: typing filters them by name, state and country; a click, or the arrow keys and Enter, chooses. `children`: between the field and the list. */
export function ChoiceList({ label, choices, notFound, onChoose, children }: { label: string; choices: Choice[]; notFound: string; onChoose: (key: string) => void; children?: ReactNode }) {
  const [typed, setTyped] = useState('')
  const [active, setActive] = useState(0)
  const id = useId()
  const shown = choices.filter((c) => matches(c.end, typed))
  const current = Math.min(active, shown.length - 1)
  const move = (to: number) => {
    setActive(to)
    document.getElementById(`${id}-${to}`)?.scrollIntoView({ block: 'nearest' })
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') move(Math.min(current + 1, shown.length - 1))
    else if (e.key === 'ArrowUp') move(Math.max(current - 1, 0))
    else if (e.key === 'Enter') {
      if (shown[current]) onChoose(shown[current].key)
    } else return
    e.preventDefault()
  }
  return (
    <>
      <label className="field">
        <span>{label}</span>
        <input
          role="combobox"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={`${id}-list`}
          {...(shown.length ? { 'aria-activedescendant': `${id}-${current}` } : {})}
          value={typed}
          placeholder={t('destination.placeholder')}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          onChange={(e) => {
            setTyped(e.target.value)
            setActive(0)
          }}
          onKeyDown={onKey}
        />
      </label>
      {children}
      <ul id={`${id}-list`} className="destination-list" role="listbox" aria-label={t('destination.title')}>
        {shown.map((c, i) => (
          <li key={c.key} id={`${id}-${i}`} role="option" aria-selected={i === current} onMouseMove={() => setActive(i)} onClick={() => onChoose(c.key)}>
            <PinIcon kind="destination" home={c.end.home} />
            <span className="end-name">
              <FlaggedName end={c.end} />
              {c.current ? <span className="badge">{t('destination.current')}</span> : null}
            </span>
            {c.aside ? <span>{c.aside}</span> : null}
            {c.details ? <span className="destination-details muted">{c.details}</span> : null}
          </li>
        ))}
      </ul>
      <p className="muted destination-found" role="status">
        {shown.length ? '' : notFound}
      </p>
    </>
  )
}

/**
 * Chooses the destination: typing filters the ends of the routes that can be taken from here; a click, or
 * the arrow keys and Enter, sets it. Anywhere else is picked on the map (owner, 2027-01-01). `hasDestination` adds "Remove destination".
 */
export function DestinationPicker({ boatId, hasDestination, onClose }: { boatId: string; hasDestination: boolean; onClose: () => void }) {
  const proposals = useDestinations(boatId)
  const set = useSetDestination(boatId)
  const remove = useRemoveDestination(boatId)
  const busy = set.isPending || remove.isPending
  const error = set.error ?? remove.error
  const choose = (p: DestinationProposal | undefined) => {
    if (p && !busy) set.mutate({ routeId: p.routeId, reverse: p.reverse }, { onSuccess: onClose })
  }
  const keyOf = (p: DestinationProposal) => `${p.routeId}-${p.reverse}`
  return (
    <Dialog
      title={t('destination.choose')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          {hasDestination ? (
            <button type="button" className="button-quiet destination-remove" disabled={busy} onClick={() => remove.mutate(undefined, { onSuccess: onClose })}>
              {t('destination.remove')}
            </button>
          ) : null}
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </>
      }
    >
      {proposals.isPending ? (
        <Loading />
      ) : proposals.isError ? (
        <p className="form-error" role="alert">
          {errorText(proposals.error)}
        </p>
      ) : proposals.data.length === 0 ? (
        <>
          <p>
            {t('destination.none')} <Link to={`/boats/${encodeURIComponent(boatId)}/routes`}>{t('destination.toRoutes')}</Link>
          </p>
          <PickOnMap boatId={boatId} />
        </>
      ) : (
        <ChoiceList
          label={t('destination.where')}
          notFound={t('destination.notFound')}
          onChoose={(key) => choose(proposals.data.find((p) => keyOf(p) === key))}
          choices={proposals.data.map((p) => ({
            key: keyOf(p),
            end: p,
            current: p.current,
            aside: formatDistance(p.distance),
            details: [p.nextLegOf ? t('destination.nextLegOf', { trip: p.nextLegOf }) : null, t('destination.from', { place: shortEndName(p.from) }), p.creator].filter(Boolean).join(' · '),
          }))}
        >
          <PickOnMap boatId={boatId} />
        </ChoiceList>
      )}
      {error ? (
        <p className="form-error" role="alert">
          {errorText(error)}
        </p>
      ) : null}
    </Dialog>
  )
}

/**
 * A route's page: one icon among its actions (owner's wish 2026-12-24: the words took a row of their own), which opens the
 * ends the boat can head for, by name: an icon alone would not say which, and choosing one changes the dashboard for all.
 * Filled while the route leads to the destination; away from the route it says why there is nothing to choose.
 */
export function DestinationMenu({ boatId, routeId }: { boatId: string; routeId: string }) {
  const proposals = useDestinations(boatId)
  const set = useSetDestination(boatId)
  const sentence = useDestinationSentence(boatId, true)
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key !== 'Escape' : root.current?.contains(e.target as Node)) return
      setOpen(false)
      if (e instanceof KeyboardEvent) button.current?.focus()
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  if (!proposals.data) return null
  const mine = proposals.data.filter((p) => p.routeId === routeId)
  const current = mine.find((p) => p.current)
  const label = current ? sentence(shortEndName(current)) : t('destination.set')
  return (
    <div className="menu" ref={root}>
      <button
        ref={button}
        type="button"
        className="button-secondary button-icon route-destination"
        data-current={current ? true : undefined}
        aria-expanded={open}
        aria-controls={id}
        aria-label={label}
        title={label}
        onClick={() => setOpen(!open)}
      >
        <PinIcon kind={current ? 'end' : 'destination'} size={18} />
      </button>
      {open ? (
        <div className="menu-popover route-destination-menu" id={id} role="group" aria-label={t('destination.title')}>
          {mine.map((p) =>
            p.current ? (
              <p key={String(p.reverse)} className="menu-option route-is-destination" role="status">
                <Icon name="check" size={18} />
                {sentence(shortEndName(p))}
              </p>
            ) : (
              <button key={String(p.reverse)} type="button" className="menu-option" disabled={set.isPending} onClick={() => set.mutate({ routeId, reverse: p.reverse })}>
                {t('destination.sailTo', { place: shortEndName(p) })}
              </button>
            ),
          )}
          {mine.length ? null : <p className="muted">{t('destination.routeNotNear')}</p>}
          {set.error ? (
            <p className="form-error" role="alert">
              {errorText(set.error)}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/** A trip's next leg: makes its end the destination, sailed that way (`only`: reverse or not); nothing while the boat is elsewhere. */
export function SetAsDestination({ boatId, routeId, only }: { boatId: string; routeId: string; only: boolean }) {
  const proposals = useDestinations(boatId)
  const set = useSetDestination(boatId)
  const sentence = useDestinationSentence(boatId, true)
  if (!proposals.data) return null
  const mine = proposals.data.filter((p) => p.routeId === routeId && p.reverse === only)
  if (!mine.length) return null
  return (
    <>
      {mine.map((p) =>
        p.current ? (
          <span key={String(p.reverse)} className="route-is-destination" role="status">
            <Icon name="check" size={18} />
            <span className="route-is-destination-text">{sentence(shortEndName(p))}</span>
          </span>
        ) : (
          <button
            key={String(p.reverse)}
            type="button"
            className="button-secondary route-sail-to"
            disabled={set.isPending}
            onClick={() => set.mutate({ routeId, reverse: p.reverse })}
            title={t('destination.sailTo', { place: shortEndName(p) })}
          >
            {t('destination.sailTo', { place: shortEndName(p) })}
          </button>
        ),
      )}
      {set.error ? (
        <p className="form-error" role="alert">
          {errorText(set.error)}
        </p>
      ) : null}
    </>
  )
}
