import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import type { OnTheWay as OnTheWayData, Position, RouteBorder, RouteBridge, RouteHarbour, RouteLock } from '../api/schema.gen.ts'
import { Icon, type IconName } from '../components/Icon.tsx'
import { formatBoatLength, formatDistance } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { countryName, Flag } from '../stats/flags.tsx'
import type { WayMarker, WayMarkersOptions } from './WayMarkers.tsx'

/**
 * What a planned route passes (release 0.22, owner's decisions 2026-12-18): its bridges and locks in route order, each
 * bridge's clearance against the boat's air height, the distance from the start (no times at them). The same items
 * are markers on the route's map with a pop-up; pointing at a row raises its marker, a click opens its pop-up. From
 * OpenStreetMap: may be incomplete or old, so the tab says to check the chart (not for navigation). The harbours at
 * the start and end come first and last, with their name and kind only (owner's decision 2026-12-18).
 * 0.23: also on a track's page (what it passed; its bridges are not checked against the air height: the boat passed
 * them), and the borders a route or track crosses, with both flags (owner's decisions 2026-12-18).
 */
type Item = ({ kind: 'bridge' } & RouteBridge) | ({ kind: 'lock' } & RouteLock) | ({ kind: 'harbour' } & RouteHarbour) | ({ kind: 'border' } & RouteBorder)

/** The start harbour before anything at the same distance, the end harbour after. */
const rank = (item: Item) => (item.kind === 'harbour' ? (item.end === 'start' ? 0 : 2) : 1)

export function wayItems(way: OnTheWayData): Item[] {
  return [
    ...way.bridges.map((b) => ({ kind: 'bridge' as const, ...b })),
    ...way.locks.map((l) => ({ kind: 'lock' as const, ...l })),
    ...way.harbours.map((h) => ({ kind: 'harbour' as const, ...h })),
    ...way.borders.map((b) => ({ kind: 'border' as const, ...b })),
  ].sort((a, b) => (rank(a) !== 1 || rank(b) !== 1 ? rank(a) - rank(b) : 0) || a.distance - b.distance)
}

const UNNAMED = { bridge: 'way.unnamedBridge', lock: 'way.unnamedLock', harbour: 'way.unnamedHarbour' } as const
/** A border's name: "Netherlands → Germany". */
const nameOf = (item: Item) => (item.kind === 'border' ? `${countryName(item.from)} → ${countryName(item.to)}` : (item.name ?? t(UNNAMED[item.kind])))

const ICONS: Record<Item['kind'], IconName> = { bridge: 'bridge', lock: 'lock', harbour: 'anchor', border: 'trips' }

/** A border: each country's flag before its name, "🇩🇰 Denmark → 🇩🇪 Germany", as in the track lists. */
function Name({ item }: { item: Item }) {
  if (item.kind !== 'border') return <>{nameOf(item)}</>
  return (
    <span className="way-border">
      <span className="way-country">
        <Flag code={item.from} />
        {countryName(item.from)}
      </span>
      <span>→</span>
      <span className="way-country">
        <Flag code={item.to} />
        {countryName(item.to)}
      </span>
    </span>
  )
}

/** A harbour's kind as people say it: "Marina", "Fishing harbour"; "Harbour" for the rest. */
function harbourKind(h: RouteHarbour): string {
  const c = h.category ?? ''
  if (c.startsWith('marina') || c === 'yacht') return t('way.harbourKind.marina')
  if (c.startsWith('fishing')) return t('way.harbourKind.fishing')
  if (c.startsWith('ferry') || c.startsWith('passenger')) return t('way.harbourKind.ferry')
  return t('way.harbourKind.other')
}

/**
 * The short verdict with the clearance that decides it: "Fits under: 5.15 m", "Must open: 5.15 m closed · VHF 18",
 * "Too low: 1.65 m, fixed", "Clearance 5.15 m", "Clearance not mapped", "Lock"; a harbour's kind and end, "Marina ·
 * start". `inRow`: a bridge that must open says so by the badge on its icon (owner's wish), "5.15 m closed · VHF 18".
 */
export function verdictText(item: Item, inRow = false): string {
  if (item.kind === 'harbour') return `${harbourKind(item)} · ${t(item.end === 'start' ? 'way.atStart' : 'way.atEnd')}`
  if (item.kind === 'lock') return t('way.lock')
  if (item.kind === 'border') return t('way.border')
  const vhf = item.vhf ? ` · ${t('way.vhf', { channel: item.vhf })}` : ''
  switch (item.verdict) {
    case 'fits':
      return t('way.fits', { clearance: formatBoatLength(item.clearance) })
    case 'mustOpen':
      return `${t(inRow ? 'way.closed' : 'way.mustOpen', { clearance: formatBoatLength(item.clearance) })}${vhf}`
    case 'tooLow':
      return t('way.tooLow', { clearance: formatBoatLength(item.clearance) })
    default:
      if (item.clearance === null) return `${t(item.opens ? 'way.opensNoClearance' : 'way.noClearance')}${item.opens ? vhf : ''}`
      return `${t(item.opens ? 'way.clearanceClosed' : 'way.clearance', { clearance: formatBoatLength(item.clearance) })}${item.opens ? vhf : ''}`
  }
}

const toneOf = (item: Item): WayMarker['tone'] => (item.kind === 'bridge' ? (item.verdict === 'tooLow' ? 'alert' : item.verdict === 'mustOpen' ? 'open' : 'plain') : 'plain')

/**
 * Harbours get no marker of their own (the route's pins mark them, owner's decision): the pin at their end and their
 * row open their pop-up, at the pin (`ends`: the route's start and end).
 */
export function wayMarkers(way: OnTheWayData, ends?: { start: Position; end: Position }): WayMarker[] {
  return wayItems(way).map((item) => ({
    id: item.id,
    icon: ICONS[item.kind],
    position: item.kind === 'harbour' ? (ends?.[item.end] ?? item.position) : item.position,
    tone: toneOf(item),
    label: `${nameOf(item)}: ${verdictText(item)}`,
    marker: item.kind !== 'harbour',
    ...(item.kind === 'harbour' ? { pin: item.end } : {}),
  }))
}

/** A bridge's kind as people say it: "Bascule bridge", "Fixed bridge"; none when not mapped. */
function categoryText(b: RouteBridge): string | null {
  const known = ['fixed', 'opening', 'bascule', 'swing', 'lifting'] as const
  const c = known.find((k) => k === b.category)
  return c ? t(`way.category.${c}`) : b.opens ? t('way.category.opening') : null
}

/** The details under the verdict (a row, the map's pop-up): kind, clearance open, width, opening hours, the mapped note. */
function BridgeFacts({ bridge }: { bridge: RouteBridge }) {
  const facts = [
    categoryText(bridge),
    bridge.clearanceOpen !== null ? t('way.clearanceOpen', { clearance: formatBoatLength(bridge.clearanceOpen) }) : null,
    bridge.width !== null ? t('way.width', { width: formatBoatLength(bridge.width) }) : null,
  ].filter((f): f is string => !!f)
  return (
    <>
      {facts.length ? <p className="muted way-facts">{facts.join(' · ')}</p> : null}
      {bridge.openingHours ? <p className="muted way-facts">{t('way.openingHours', { hours: bridge.openingHours })}</p> : null}
      {bridge.note ? <p className="muted way-facts">{bridge.note}</p> : null}
    </>
  )
}

/** The map's pop-up for one bridge or lock. */
export function WayDetails({ way, id }: { way: OnTheWayData; id: string }) {
  const item = wayItems(way).find((i) => i.id === id)
  if (!item) return null
  return (
    <div className="way-details">
      <p className="way-name">
        <strong>
          <Name item={item} />
        </strong>
      </p>
      <p className="way-verdict" data-tone={toneOf(item)}>
        {verdictText(item)}
      </p>
      {item.kind === 'bridge' ? <BridgeFacts bridge={item} /> : null}
      {item.kind !== 'harbour' ? <p className="muted way-facts">{t('way.fromStart', { distance: formatDistance(item.distance) })}</p> : null}
      {(item.kind === 'bridge' || item.kind === 'harbour') && item.osmId !== null && item.osmType ? (
        <p className="way-facts">
          <a href={`https://www.openstreetmap.org/${item.osmType}/${item.osmId}`} target="_blank" rel="noopener noreferrer" className="way-osm">
            {t('way.osm')}
          </a>
        </p>
      ) : null}
    </div>
  )
}

/** "1 fixed bridge on this route is lower than the boat's air height" above the tabs, on every tab (owner's decision). */
export function WayWarning({ way, onShow }: { way: OnTheWayData | undefined; onShow: () => void }) {
  if (!way?.tooLow) return null
  return (
    <p className="way-warning" role="alert">
      <Icon name="warning" size={18} />
      <span>{tn('way.tooLowWarning', way.tooLow)}</span>
      <button type="button" className="link-button" onClick={onShow}>
        {t('way.show')}
      </button>
    </p>
  )
}

/** The "On the way" tab of a route, or (0.23) of a track: what it passed, bridges unchecked (`subject` track). */
export function OnTheWay({
  way,
  airHeight,
  owner,
  highlighted,
  onHighlight,
  onOpen,
  subject = 'route',
}: {
  way: OnTheWayData
  airHeight: number | null
  owner: boolean
  highlighted: string | null
  onHighlight: (id: string | null) => void
  onOpen: (id: string) => void
  subject?: 'route' | 'track'
}) {
  const track = subject === 'track'
  if (way.status === 'underway') return <p className="muted way-pending">{t('way.underway')}</p>
  if (way.status === 'pending') return <p className="muted way-pending">{t(track ? 'way.pendingTrack' : 'way.pending')}</p>
  const items = wayItems(way)
  return (
    <section className="way" aria-label={t('tabs.way')}>
      {track ? (
        items.length ? null : <p className="muted">{t('way.noneTrack')}</p>
      ) : way.bridges.length + way.locks.length ? null : (
        <p className="muted">{t('way.none')}</p>
      )}
      {!track && airHeight === null && way.bridges.length ? (
        <p className="muted way-hint">
          {t('way.noAirHeight')} {owner ? <Link to="/settings">{t('way.setAirHeight')}</Link> : null}
        </p>
      ) : null}
      {items.length ? (
        <ol className="way-list">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={`way-row${item.id === highlighted ? ' highlighted' : ''}`}
                data-tone={toneOf(item)}
                onPointerEnter={() => onHighlight(item.id)}
                onPointerLeave={() => onHighlight(null)}
                onFocus={() => onHighlight(item.id)}
                onBlur={() => onHighlight(null)}
                onClick={() => onOpen(item.id)}
              >
                <span className="way-icon" data-tone={toneOf(item)}>
                  <Icon name={ICONS[item.kind]} size={18} />
                  {item.kind === 'bridge' && item.verdict === 'mustOpen' ? (
                    <span className="way-badge" data-tone="open">
                      <Icon name="opens" size={10} />
                      <span className="visually-hidden">{t('way.mustOpenBadge')}</span>
                    </span>
                  ) : null}
                </span>
                <span className="way-main">
                  <span className="way-name">
                    <Name item={item} />
                  </span>
                  <span className="way-verdict" data-tone={toneOf(item)}>
                    {verdictText(item, true)}
                  </span>
                  {item.kind === 'bridge' ? <BridgeFacts bridge={item} /> : null}
                </span>
                <span className="way-distance muted">{item.kind === 'harbour' && item.end === 'start' ? '' : formatDistance(item.distance)}</span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="muted way-source">{t('way.source')}</p>
    </section>
  )
}

/** A track end as the maps get it: where, and the harbour there (0.23, null: none mapped or not looked up yet). */
interface PinEnd {
  position: Position
  harbour?: RouteHarbour | null
}

/**
 * The start and end pins of a track's map open the harbour there (0.23, owner's decision 2026-12-18: as a planned
 * route's pins do since 0.22), on the dashboard, track, trip and share maps. No markers of their own; `end` null: no
 * end pin (under way). For `BoatMap`'s `way`.
 */
export function useHarbourPins(start: PinEnd | null, end: PinEnd | null): WayMarkersOptions | null {
  const [opened, setOpened] = useState<string | null>(null)
  const harbours = [start?.harbour, end?.harbour].filter((h): h is RouteHarbour => !!h)
  // the data is fetched again now and then: the same harbours keep the same items
  const key = JSON.stringify([start?.position, end?.position, harbours.map((h) => [h.id, h.end])])
  const way = useMemo<OnTheWayData | null>(
    () => (harbours.length ? { status: 'ready', bridges: [], locks: [], harbours, borders: [], tooLow: 0 } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  )
  const items = useMemo(
    () => (way && start ? wayMarkers(way, { start: start.position, end: end?.position ?? start.position }).filter((i) => i.pin !== 'end' || end) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [way],
  )
  return way && items?.length ? { items, opened, onOpen: setOpened, details: (id) => <WayDetails way={way} id={id} /> } : null
}
