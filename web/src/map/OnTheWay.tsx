import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import type { OnTheWay as OnTheWayData, Position, RemovedWayItem, RouteBorder, RouteBridge, RouteHarbour, RouteLock, WayCorrection } from '../api/schema.gen.ts'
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
 * Bridges and locks can be renamed and removed (wrong, or listed twice), for the whole boat, and removed ones restored
 * (owner's decisions 2026-12-18; `onCorrect`, server seamap/corrections.ts).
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

/**
 * What of a route's bridges, locks and borders is still ahead of the boat (0.28, the dashboard's tab): in the order
 * sailed, `distance` = what is left to sail to each, the destination's harbour last. `along`: how far the boat is, in
 * the direction sailed.
 */
export function wayStillAhead(way: OnTheWayData, { length, along, reverse }: { length: number; along: number; reverse: boolean }): OnTheWayData {
  const ahead = <T extends { distance: number }>(items: T[]) =>
    items.map((x) => ({ ...x, distance: (reverse ? length - x.distance : x.distance) - along })).filter((x) => x.distance > 0)
  const bridges = ahead(way.bridges)
  return {
    ...way,
    bridges,
    locks: ahead(way.locks),
    borders: ahead(way.borders).map((b) => (reverse ? { ...b, from: b.to, to: b.from } : b)),
    harbours: way.harbours.filter((h) => h.end === (reverse ? 'start' : 'end')).map((h) => ({ ...h, end: 'end' as const, distance: Math.max(0, length - along) })),
    removed: ahead(way.removed),
    tooLow: bridges.filter((b) => b.verdict === 'tooLow').length,
  }
}

const UNNAMED = { bridge: 'way.unnamedBridge', lock: 'way.unnamedLock', harbour: 'way.unnamedHarbour' } as const
/** One side of a border: a country, or international waters. */
const sideName = (code: string | null) => (code ? countryName(code) : t('way.international'))
/** A border's name: "Netherlands → Germany", "Netherlands → International waters". */
const nameOf = (item: Item) => (item.kind === 'border' ? `${sideName(item.from)} → ${sideName(item.to)}` : (item.name ?? t(UNNAMED[item.kind])))

const ICONS: Record<Item['kind'], IconName> = { bridge: 'bridge', lock: 'lock', harbour: 'anchor', border: 'trips' }
/** A bridge that opens has its own icon (both leaves raised); fixed ones and those not known keep the arch. */
const iconOf = (item: Item): IconName => (item.kind === 'bridge' && item.opens ? 'bridgeOpening' : ICONS[item.kind])

/** A border: each country's flag before its name, "🇩🇰 Denmark → 🇩🇪 Germany", as in the track lists. */
function Name({ item }: { item: Item }) {
  if (item.kind !== 'border') return <>{nameOf(item)}</>
  return (
    <span className="way-border">
      <span className="way-country">
        {item.from && <Flag code={item.from} />}
        {sideName(item.from)}
      </span>
      <span>→</span>
      <span className="way-country">
        {item.to && <Flag code={item.to} />}
        {sideName(item.to)}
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
    icon: iconOf(item),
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
export function WayDetails({ way, id, subject = 'route' }: { way: OnTheWayData; id: string; subject?: 'route' | 'ahead' }) {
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
      {(item.kind === 'bridge' || item.kind === 'lock') && item.name !== item.mappedName ? (
        <p className="muted way-facts">{item.mappedName ? t('way.mappedAs', { name: item.mappedName }) : t('way.mappedUnnamed')}</p>
      ) : null}
      {item.kind !== 'harbour' ? <p className="muted way-facts">{t(subject === 'ahead' ? 'way.toGo' : 'way.fromStart', { distance: formatDistance(item.distance) })}</p> : null}
    </div>
  )
}

/** The warning's box: above the tabs, on every tab (owner's decision). */
function WarningBox({ role, text, onShow }: { role: 'alert' | 'note'; text: string; onShow: () => void }) {
  return (
    <p className="way-warning" role={role}>
      <Icon name="warning" size={18} />
      <span>{text}</span>
      <button type="button" className="link-button" onClick={onShow}>
        {t('way.show')}
      </button>
    </p>
  )
}

/** The route page: "1 fixed bridge on this route is lower than the boat's air height." */
export function WayWarning({ way, onShow }: { way: OnTheWayData | null | undefined; onShow: () => void }) {
  return way?.tooLow ? <WarningBox role="alert" text={tn('way.tooLowWarning', way.tooLow)} onShow={onShow} /> : null
}

/** A number and its unit stay on one line. */
const unbroken = (s: string) => s.replaceAll(' ', '\u00a0')

/**
 * The dashboard (0.28, owner's decision 2026-12-23): the nearest bridge too low by name, with the distance to go, its
 * clearance and what the boat needs, "And 1 more." No alert: the distance changes with every fix, and a screen reader
 * would read it out each time.
 */
export function AheadWarning({ way, airHeight, onShow }: { way: OnTheWayData | null; airHeight: number | null; onShow: () => void }) {
  const low = (way?.bridges ?? []).filter((b) => b.verdict === 'tooLow').sort((a, b) => a.distance - b.distance)
  const next = low[0]
  if (!next) return null
  const values = { name: next.name ?? t('way.aFixedBridge'), distance: unbroken(formatDistance(next.distance)), clearance: unbroken(formatBoatLength(next.clearance)) }
  const text = airHeight === null ? t('way.tooLowNext', values) : t('way.tooLowNextNeeds', { ...values, needs: unbroken(formatBoatLength(airHeight)) })
  return <WarningBox role="note" text={low.length > 1 ? `${text} ${t('way.andMore', { count: low.length - 1 })}` : text} onShow={onShow} />
}

/**
 * The "On the way" tab of a route, or (0.23) of a track: what it passed, bridges unchecked (`subject` track), or (0.28)
 * of the dashboard under way: what is still `ahead` (`wayStillAhead`), with the distance to go.
 */
export function OnTheWay({
  way,
  airHeight,
  owner,
  highlighted,
  onHighlight,
  onOpen,
  onCorrect,
  subject = 'route',
  timeAt,
}: {
  way: OnTheWayData
  airHeight: number | null
  owner: boolean
  highlighted: string | null
  onHighlight: (id: string | null) => void
  onOpen: (id: string) => void
  /** Renames, removes or restores a bridge or lock for the whole boat; none: not editable here. */
  onCorrect?: (id: string, change: WayCorrection) => Promise<unknown>
  /** `drawing`: beside a line being drawn (2026-12-24): short, and nothing said when there is nothing. */
  subject?: 'route' | 'track' | 'ahead' | 'drawing'
  /** Under way: when the boat gets to what is that far ahead (m). A route has no times (owner's decision, 0.22). */
  timeAt?: ((distance: number) => string) | undefined
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const track = subject === 'track'
  if (way.status === 'underway') return <p className="muted way-pending">{t('way.underway')}</p>
  if (way.status === 'pending') return <p className="muted way-pending">{t(track ? 'way.pendingTrack' : 'way.pending')}</p>
  const items = wayItems(way)
  return (
    <section className="way" aria-label={t('tabs.way')}>
      {subject === 'ahead' ? (
        <p className="muted way-hint">{t(timeAt ? 'way.aheadHintTimes' : 'way.aheadHint')}</p>
      ) : track ? (
        items.length ? null : <p className="muted">{t('way.noneTrack')}</p>
      ) : subject === 'drawing' || way.bridges.length + way.locks.length ? null : (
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
            <li key={item.id} className="way-item">
              {onCorrect && (item.kind === 'bridge' || item.kind === 'lock') && editing === item.id ? (
                <WayEditor item={item} onCorrect={(change) => onCorrect(item.id, change)} onDone={() => setEditing(null)} />
              ) : (
                <>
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
                    <WayIcon item={item} />
                    <span className="way-main">
                      <span className="way-name">
                        <Name item={item} />
                      </span>
                      <span className="way-verdict" data-tone={toneOf(item)}>
                        {verdictText(item, true)}
                      </span>
                      {item.kind === 'bridge' && subject !== 'drawing' ? <BridgeFacts bridge={item} /> : null}
                    </span>
                    <span className="way-distance muted">
                      {item.kind === 'harbour' && item.end === 'start' ? '' : formatDistance(item.distance)}
                      {/* the destination's own time is the ETA above the tabs */}
                      {timeAt && item.kind !== 'harbour' ? <span className="way-time">{t('way.about', { time: timeAt(item.distance) })}</span> : null}
                    </span>
                  </button>
                  {onCorrect && (item.kind === 'bridge' || item.kind === 'lock') ? (
                    <button
                      type="button"
                      className="icon-button way-edit"
                      onClick={() => setEditing(item.id)}
                      aria-label={`${t('way.edit')}: ${nameOf(item)}`}
                      title={t('way.editHint')}
                    >
                      <Icon name="pencil" size={15} />
                    </button>
                  ) : null}
                </>
              )}
            </li>
          ))}
        </ol>
      ) : null}
      {onCorrect && way.removed.length ? <Removed removed={way.removed} onRestore={(id) => onCorrect(id, { hidden: false })} /> : null}
      <p className="muted way-source">{t(subject === 'drawing' ? 'editor.way.source' : 'way.source')}</p>
    </section>
  )
}

/** A row's round icon; a bridge that must open has a badge on it. */
function WayIcon({ item }: { item: Item }) {
  return (
    <span className="way-icon" data-tone={toneOf(item)}>
      <Icon name={iconOf(item)} size={18} />
      {item.kind === 'bridge' && item.verdict === 'mustOpen' ? (
        <span className="way-badge" data-tone="open">
          <Icon name="opens" size={10} />
          <span className="visually-hidden">{t('way.mustOpenBadge')}</span>
        </span>
      ) : null}
    </span>
  )
}

/**
 * Renaming or removing one bridge or lock, in its row (owner's wish 2026-12-18: simple, one line): the name becomes the
 * field, with Save, Cancel and Remove as icons; Enter saves, Escape cancels; an empty field (or the mapped name) goes
 * back to the name as mapped. For every route and track of the boat that passes it (the pencil's tooltip says so).
 */
function WayEditor({
  item,
  onCorrect,
  onDone,
}: {
  item: ({ kind: 'bridge' } & RouteBridge) | ({ kind: 'lock' } & RouteLock)
  onCorrect: (change: WayCorrection) => Promise<unknown>
  onDone: () => void
}) {
  const [name, setName] = useState(item.name ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const send = async (change: WayCorrection) => {
    setBusy(true)
    setError(undefined)
    try {
      await onCorrect(change)
      onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = name.trim()
    // empty, or the mapped name again: the name as mapped
    void send({ name: trimmed === '' || trimmed === (item.mappedName ?? '') ? null : trimmed })
  }
  return (
    <form className="way-row way-editing" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && onDone()}>
      <WayIcon item={item} />
      <span className="way-main">
        <span className="way-edit-line">
          <input
            className="way-name-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-label={t('way.name')}
            placeholder={item.mappedName ?? t(UNNAMED[item.kind])}
            maxLength={100}
            autoFocus
          />
          <button type="submit" className="icon-button" disabled={busy} aria-label={t('way.save')} title={t('way.save')}>
            <Icon name="check" size={18} />
          </button>
          <button type="button" className="icon-button" onClick={onDone} aria-label={t('common.cancel')} title={t('common.cancel')}>
            <Icon name="close" size={18} />
          </button>
          <button
            type="button"
            className="icon-button way-remove"
            disabled={busy}
            onClick={() => void send({ hidden: true })}
            aria-label={t('way.remove')}
            title={t('way.remove')}
          >
            <Icon name="trash" size={17} />
          </button>
        </span>
        <span className="way-verdict muted">{verdictText(item, true)}</span>
        {error ? (
          <span className="form-error" role="alert">
            {error}
          </span>
        ) : null}
      </span>
    </form>
  )
}

/** "2 removed · Show": the bridges and locks taken off the list, each with a way back. */
function Removed({ removed, onRestore }: { removed: RemovedWayItem[]; onRestore: (id: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const restore = async (id: string) => {
    setBusy(id)
    try {
      await onRestore(id)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="way-removed">
      <p className="muted">
        {tn('way.removedCount', removed.length)} ·{' '}
        <button type="button" className="link-button" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? 'way.hideRemoved' : 'way.show')}
        </button>
      </p>
      {open ? (
        <ul className="way-removed-list">
          {removed.map((r) => (
            <li key={r.id}>
              <Icon name={ICONS[r.kind]} size={16} />
              <span className="way-removed-name">{r.name ?? t(UNNAMED[r.kind])}</span>
              <span className="muted way-distance">{formatDistance(r.distance)}</span>
              <button type="button" className="link-button" disabled={busy === r.id} onClick={() => void restore(r.id)}>
                {t('way.restore')}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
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
    () => (harbours.length ? { status: 'ready', bridges: [], locks: [], harbours, borders: [], removed: [], tooLow: 0 } : null),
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
