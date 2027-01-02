import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import type { OnTheWay as OnTheWayData, Position, RemovedWayItem, RouteArea, RouteBorder, RouteBreakwater, RouteBridge, RouteDepth, RouteDepths, RouteFairway, RouteHarbour, RouteLand, RouteLanes, RouteLock, RouteRock, RouteStop, WayClosure, WayCorrection } from '../api/schema.gen.ts'
import { Icon, type IconName } from '../components/Icon.tsx'
import { Working } from '../components/Working.tsx'
import { OnRequest } from '../components/OnRequest.tsx'
import { formatBoatLength, formatDepth, formatDistance, formatDuration, formatNear } from '../format/units.ts'
import { formatDay } from '../format/time.ts'
import { t, tn } from '../i18n/index.ts'
import { foundAt } from '../planned/closed.ts'
import { countryName, Flag } from '../stats/flags.tsx'
import { NavilyLink } from './NavilyLink.tsx'
import { BORDER_ZOOM, type WayMarker, type WayMarkersOptions } from './WayMarkers.tsx'

/**
 * What a planned route passes (release 0.22, owner's decisions 2026-12-18): its bridges and locks in route order, each
 * bridge's clearance against the boat's air height, the distance from the start and (0.37) when the boat gets there. The same items
 * are markers on the route's map with a pop-up; pointing at a row raises its marker, a click opens its pop-up. From
 * OpenStreetMap: may be incomplete or old, so the tab says to check the chart (not for navigation). The harbours at
 * the start and end come first and last, with their name and kind only (owner's decision 2026-12-18).
 * 0.23: also on a track's page (what it passed; its bridges are not checked against the air height: the boat passed
 * them), and the borders a route or track crosses, with both flags (owner's decisions 2026-12-18).
 * Bridges and locks can be renamed and removed (wrong, or listed twice), for the whole boat, and removed ones restored
 * (owner's decisions 2026-12-18; `onCorrect`, server seamap/corrections.ts).
 * 0.33: a planned route also where the water is tight or too shallow for the draft at the lowest tide, and mapped rocks near the
 * line (owner's decisions 2026-12-24); since 0.36.0 the depths when the boat passes at the chosen departure (`passing`); a line being drawn is judged at an ordinary high water (0.37). They mark, they never say that the boat fits.
 * 0.34: from an official register (so far the Dutch one) the phone number and what is out of service, now or soon: shown, the route stays (owner, 2026-12-25).
 */
type Item = ({ kind: 'bridge' } & RouteBridge) | ({ kind: 'lock' } & RouteLock) | ({ kind: 'harbour' } & RouteHarbour) | ({ kind: 'border' } & RouteBorder) | ({ kind: 'rock' } & RouteRock) | ({ kind: 'land' } & RouteLand) | ({ kind: 'area' } & RouteArea) | ({ kind: 'lanes' } & RouteLanes) | ({ kind: 'fairway' } & RouteFairway) | ({ kind: 'breakwater' } & RouteBreakwater) | ({ kind: 'depth'; tight: boolean; /** Too shallow only by a survey, at a harbour: orange as well, no alarm (owner, 2026-12-27). */ unsure: boolean } & Omit<RouteDepth, 'kind'>)

/** The start harbour before anything at the same distance, the end harbour after. */
const rank = (item: Item) => (item.kind === 'harbour' ? (item.end === 'start' ? 0 : 2) : 1)

/** The water gets tight before it is too shallow: that short edge of a shoal is marked on the line, but no news of its own (m). */
const EDGE = { length: 500, apart: 200 }

function depthItems(depths: RouteDepths | undefined): Item[] {
  const all = depths?.stretches ?? []
  const edge = (d: RouteDepth) =>
    d.kind === 'tight' && d.length < EDGE.length && all.some((s) => s.kind === 'shallow' && s.distance - (d.distance + d.length) < EDGE.apart && d.distance - (s.distance + s.length) < EDGE.apart)
  return all.filter((d) => !edge(d)).map((d) => ({ ...d, kind: 'depth' as const, tight: d.kind !== 'shallow', unsure: d.kind === 'unsure' }))
}

export function wayItems(way: OnTheWayData): Item[] {
  return [
    ...way.bridges.map((b) => ({ kind: 'bridge' as const, ...b })),
    ...way.locks.map((l) => ({ kind: 'lock' as const, ...l })),
    ...way.harbours.map((h) => ({ kind: 'harbour' as const, ...h })),
    ...way.borders.map((b) => ({ kind: 'border' as const, ...b })),
    ...(way.rocks ?? []).map((r) => ({ kind: 'rock' as const, ...r })),
    ...(way.land ?? []).map((l) => ({ kind: 'land' as const, ...l })),
    ...(way.breakwaters ?? []).map((b) => ({ kind: 'breakwater' as const, ...b })),
    ...(way.areas ?? []).map((a) => ({ kind: 'area' as const, ...a })),
    ...(way.lanes ?? []).map((l) => ({ kind: 'lanes' as const, ...l })),
    ...(way.fairways ?? []).map((f) => ({ kind: 'fairway' as const, ...f })),
    ...depthItems(way.depths),
  ].sort((a, b) => (rank(a) !== 1 || rank(b) !== 1 ? rank(a) - rank(b) : 0) || a.distance - b.distance)
}

/**
 * What of a route's bridges, locks and borders is still ahead of the boat (0.28, the dashboard's tab): in the order
 * sailed, `distance` = what is left to sail to each, the destination's harbour last. `along`: how far the boat is, in
 * the direction sailed. Without rocks, depths, land, breakwaters, restricted areas, traffic lanes and fairways: under way those would come close to navigation.
 */
export function wayStillAhead(way: OnTheWayData, { length, along, reverse }: { length: number; along: number; reverse: boolean }): OnTheWayData {
  const ahead = <T extends { distance: number }>(items: T[]) =>
    items.map((x) => ({ ...x, distance: (reverse ? length - x.distance : x.distance) - along })).filter((x) => x.distance > 0)
  const bridges = ahead(way.bridges)
  const { rocks: _rocks, depths: _depths, land: _land, breakwaters: _breakwaters, areas: _areas, lanes: _lanes, fairways: _fairways, ...rest } = way
  return {
    ...rest,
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
const nameOf = (item: Item): string => {
  if (item.kind === 'border') return `${sideName(item.from)} → ${sideName(item.to)}`
  if (item.kind === 'land') return t('way.land')
  if (item.kind === 'breakwater') return t('way.breakwater')
  if (item.kind === 'area') return t(`way.area.${goneRound(item) ?? item.entry}`)
  if (item.kind === 'lanes') return !item.type ? t('way.lanes') : item.name ? t(`way.lanes.${item.type}.named`, { name: item.name }) : t(`way.lanes.${item.type}`)
  if (item.kind === 'depth') return t(item.tide !== undefined ? 'way.depth.tide' : item.unsure ? 'way.depth.unsure' : item.tight ? 'way.depth.tight' : 'way.depth.shallow')
  if (item.kind === 'rock') return item.name ?? rockName(item)
  if (item.kind === 'fairway') return item.name
  return item.name ?? t(UNNAMED[item.kind])
}
/** "Rock", "4 rocks", "2 wrecks"; of several kinds "3 rocks and wrecks". */
function rockName({ types, count }: RouteRock): string {
  const only = types.length === 1 ? types[0] : undefined
  if (only) return tn(`way.rock.${only}`, count)
  return tn('way.rock.mixed', count)
}

/** A depth rounded down: 1.86 m must not read as 1.9 m beside a draft of 1.9 m. */
export const depthText = (m: number) => formatDepth(Math.floor(m * 10 + 1e-6) / 10)

const ICONS: Record<Item['kind'], IconName> = { bridge: 'bridge', lock: 'lock', harbour: 'anchor', border: 'trips', rock: 'rock', depth: 'depth', land: 'land', breakwater: 'breakwater', area: 'restricted', lanes: 'lanes', fairway: 'fairway' }
/** A bridge that opens has its own icon (both leaves raised); fixed ones and those not known keep the arch. */
const iconOf = (item: Item): IconName => (item.kind === 'bridge' && item.opens ? 'bridgeOpening' : ICONS[item.kind])

/** A border: each country's flag before its name, "🇩🇰 Denmark → 🇩🇪 Germany", as in the track lists. */
function Name({ item }: { item: Item }) {
  // a ships' route's name is smaller, on a line of its own (owner, 2026-12-30)
  if (item.kind === 'lanes' && item.name && item.type) {
    return (
      <>
        {t(`way.lanes.${item.type}`)}
        <span className="way-route-name">{item.name[0]!.toUpperCase() + item.name.slice(1)}</span>
      </>
    )
  }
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

/** Swimming areas and marine farms (0.38): suggested routes go round them, but the map prohibits nothing there. */
export const goneRound = ({ entry, categories }: RouteArea) => (entry === 'limited' ? (['swimming_area', 'marine_farm'] as const).find((k) => categories.includes(k)) : undefined)

/** What a restricted area is for, where it is mapped and known here. */
function areaKinds({ categories }: RouteArea): string[] {
  const known = ['military', 'firing', 'nature_reserve', 'bird_sanctuary', 'seal_sanctuary', 'safety'] as const
  return known.filter((k) => categories.includes(k)).map((k) => t(`way.area.kind.${k}`))
}

/** Less (m) would read "0.0 m": called dry. */
const DRY_M = 0.1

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
export function verdictText(item: Item, inRow = false, withVhf = true): string {
  if (item.kind === 'harbour') return `${harbourKind(item)} · ${t(item.end === 'start' ? 'way.atStart' : 'way.atEnd')}`
  const vhf = withVhf && (item.kind === 'bridge' || item.kind === 'lock') && item.vhf ? ` · ${t('way.vhf', { channel: item.vhf })}` : ''
  if (item.kind === 'lock') return `${t(item.open ? 'way.openLock' : 'way.lock')}${vhf}`
  if (item.kind === 'border') return t('way.border')
  if (item.kind === 'land') return t('way.land.for', { length: formatDistance(item.length) })
  // no more than that (owner, 2026-12-28)
  if (item.kind === 'lanes') return t('way.area.for', { length: formatDistance(item.length) })
  if (item.kind === 'fairway') return t('way.fairway', { length: formatDistance(item.length) })
  if (item.kind === 'breakwater') return [item.name, t('way.breakwater.hint')].filter(Boolean).join(' · ')
  if (item.kind === 'area') {
    const text = [item.name, ...areaKinds(item), t('way.area.for', { length: formatDistance(item.length) }).toLowerCase()].filter(Boolean).join(', ')
    return text[0]!.toUpperCase() + text.slice(1)
  }
  if (item.kind === 'depth') {
    // not for how long (owner, 2026-12-27)
    if (item.tide !== undefined) return formatDepth(item.tide)
    if (item.unsure) return t('way.depth.check')
    if (item.depth < DRY_M) return t(item.highWater ? 'way.depth.dryHigh' : 'way.depth.dry')
    return t(item.highWater ? 'way.depth.leastHigh' : 'way.depth.least', { depth: depthText(item.depth) })
  }
  if (item.kind === 'rock') {
    const off = t(item.count > 1 ? 'way.rock.nearest' : 'way.rock.off', { off: formatNear(item.off) })
    return item.depth === null ? off : `${off} · ${t(item.depth <= 0 ? 'way.rock.dry' : 'way.rock.depth', { depth: depthText(item.depth) })}`
  }
  switch (item.verdict) {
    case 'fits':
      return t('way.fits', { clearance: formatBoatLength(item.clearance) })
    case 'mustOpen':
      if (item.clearance === null) return `${t('way.opensNoClearance')}${vhf}`
      return `${t(inRow ? 'way.closed' : 'way.mustOpen', { clearance: formatBoatLength(item.clearance) })}${vhf}`
    case 'tooLow':
      return t('way.tooLow', { clearance: formatBoatLength(item.clearance) })
    default:
      if (item.clearance === null) return `${t(item.opens ? 'way.opensNoClearance' : 'way.noClearance')}${item.opens ? vhf : ''}`
      return `${t(item.opens ? 'way.clearanceClosed' : 'way.clearance', { clearance: formatBoatLength(item.clearance) })}${item.opens ? vhf : ''}`
  }
}

/**
 * Whether a bridge or lock being out of service matters to the boat: a bridge it fits under closed may stay closed. Only
 * once it has begun: `started`.
 */
function stops(item: Item, now = new Date()): 'now' | 'later' | null {
  if ((item.kind !== 'bridge' && item.kind !== 'lock') || !item.closure) return null
  if (item.kind === 'bridge' && item.closure.effect === 'noService' && (item.verdict === 'fits' || item.opens === false)) return null
  // not worked, but its gates stand open
  if (item.kind === 'lock' && item.closure.effect === 'noService' && item.open) return null
  return new Date(item.closure.from) <= now ? 'now' : 'later'
}

/** "Out of service until further notice, since 11 Aug", "Closed to boats 3 Jan – 12 Mar". */
export function closureText({ effect, from, until }: WayClosure, now = new Date()): string {
  const day = (v: string) => (new Date(v).getFullYear() === now.getFullYear() ? formatDay(v) : `${formatDay(v)} ${new Date(v).getFullYear()}`)
  const started = new Date(from) <= now
  const key = until ? (started ? 'until' : 'between') : started ? 'since' : 'from'
  return t(`way.closure.${effect}.${key}`, { from: day(from), until: until ? day(until) : '' })
}

const toneOf = (item: Item): WayMarker['tone'] => {
  if (stops(item) === 'now' || (item.kind === 'lock' && item.unused)) return 'alert'
  if (stops(item) === 'later') return 'open'
  if (item.kind === 'bridge') return item.verdict === 'tooLow' ? 'alert' : item.verdict === 'mustOpen' ? 'open' : 'plain'
  if (item.kind === 'land' || item.kind === 'breakwater') return 'alert'
  if (item.kind === 'area') return item.entry === 'closed' ? 'alert' : 'open'
  if (item.kind === 'depth') return item.tide !== undefined ? 'plain' : item.tight ? 'open' : 'alert'
  return item.kind === 'rock' ? 'open' : 'plain'
}

/**
 * Harbours get no marker of their own (the route's pins mark them, owner's decision): the pin at their end and their
 * row open their pop-up, at the pin (`ends`: the route's start and end).
 * `brief`: beside the weather only land, breakwaters, prohibited areas and the too shallow stretches, no rocks, traffic lanes or fairways: the line has its colours there.
 */
export function wayMarkers(way: OnTheWayData, ends?: { start: Position; end: Position }, brief = false): WayMarker[] {
  const items = wayItems(way).filter((i) => !brief || (i.kind !== 'rock' && i.kind !== 'lanes' && i.kind !== 'fairway' && !(i.kind === 'depth' && i.tight) && !(i.kind === 'area' && i.entry === 'limited')))
  return items.map((item) => ({
    id: item.id,
    icon: iconOf(item),
    position: item.kind === 'harbour' ? (ends?.[item.end] ?? item.position) : item.position,
    tone: toneOf(item),
    label: `${nameOf(item)}: ${verdictText(item)}`,
    // what the tide solves has no mark on the map (owner, 2026-12-27); a fairway's name stands on the sea chart
    marker: item.kind !== 'harbour' && item.kind !== 'fairway' && !(item.kind === 'depth' && item.tide !== undefined),
    ...(item.kind === 'harbour' ? { pin: item.end } : {}),
    ...(item.kind === 'depth' || item.kind === 'land' || item.kind === 'area' || item.kind === 'lanes' || item.kind === 'fairway' ? { line: item.line } : {}),
    ...(item.kind === 'border' ? { zoom: BORDER_ZOOM } : {}),
  }))
}

/** What is drawn over a planned route's line: tight, unsure or entry restricted (orange), too shallow, land or entry prohibited (red dashes). */
export const badStretches = (way: OnTheWayData | null | undefined): Pick<RouteDepth, 'kind' | 'line'>[] | null =>
  way ? [...(way.depths?.stretches ?? []).filter((d) => d.kind !== 'tide'), ...(way.land ?? []).map((l) => ({ kind: 'shallow' as const, line: l.line })), ...(way.areas ?? []).map((a) => ({ kind: a.entry === 'closed' ? ('shallow' as const) : ('tight' as const), line: a.line }))] : null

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

/** Out of service, a lock not worked for passing boats, and the phone number: `link` where it can be one (not in a row, itself a button). */
function RegisterFacts({ item, link, stops: found }: { item: Item; link: boolean; stops?: RouteStop[] | undefined }) {
  if (item.kind !== 'bridge' && item.kind !== 'lock') return null
  const stop = stops(item)
  // on call its number stands there already
  const phone = (item.kind === 'lock' || item.opens) && !isOnCall(item, found) ? item.phone : null
  return (
    <>
      {item.kind === 'lock' && item.unused ? <span className="way-verdict way-closure" data-tone="alert">{t('way.unusedLock')}</span> : null}
      {item.kind === 'bridge' && item.verdict === 'mustOpen' && item.openingAside !== null ? <span className="way-facts way-closure">{t('way.openingAside', { distance: formatNear(item.openingAside) })}</span> : null}
      {stop ? <span className="way-verdict way-closure" data-tone={stop === 'now' ? 'alert' : 'open'}>{closureText(item.closure!)}</span> : null}
      {item.kind === 'lock' && item.note ? <span className="muted way-facts way-closure">{item.note}</span> : null}
      {phone ? <span className="muted way-facts way-closure">{link ? <a href={`tel:${phone.replace(/[^+\d]/g, '')}`}>{t('way.phone', { phone })}</a> : t('way.phone', { phone })}</span> : null}
    </>
  )
}

const isOnCall = (item: Item, found: RouteStop[] | undefined) => {
  const there = foundAt(found, item.id)
  return !!there && 'call' in there
}

/** A row's verdict with the time it takes: a lock's and the bridges' at it once, on the first. On call the VHF channel stands there. */
function rowText(item: Item, found: RouteStop[] | undefined): string {
  const what = verdictText(item, true, !isOnCall(item, found))
  const stop = found?.find((s) => s.ids[0] === item.id)
  return stop ? t('way.takes', { what, time: formatDuration(stop.seconds) }) : what
}

const rowTone = (item: Item, found: RouteStop[] | undefined): WayMarker['tone'] => {
  const there = foundAt(found, item.id)
  return there && 'tone' in there && there.tone === 'alert' ? 'alert' : toneOf(item)
}

/** How the boat finds it by its opening times (0.37): "Opens 18:00, 50 min wait", "Closed until Tue 06:00", "On call: VHF 20 · 0900 1". */
function FoundThere({ item, stops: found }: { item: Item; stops: RouteStop[] | undefined }) {
  const there = foundAt(found, item.id)
  if (!there || (item.kind !== 'bridge' && item.kind !== 'lock')) return null
  if ('call' in there) {
    const ways = [item.vhf ? t('way.vhf', { channel: item.vhf }) : null, item.phone].filter(Boolean).join(' · ')
    return <span className="way-found">{ways ? `${t('closed.onCall')}: ${ways}` : t('closed.onCall')}</span>
  }
  return (
    <span className="way-found" data-tone={there.tone}>
      {there.text}
    </span>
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
      <RegisterFacts item={item} link />
      {item.kind === 'bridge' ? <BridgeFacts bridge={item} /> : null}
      {item.kind === 'area' && item.entry === 'limited' && !goneRound(item) ? <p className="muted way-facts">{t('way.area.limitedHint')}</p> : null}
      {(item.kind === 'bridge' || item.kind === 'lock') && item.name !== item.mappedName ? (
        <p className="muted way-facts">{item.mappedName ? t('way.mappedAs', { name: item.mappedName }) : t('way.mappedUnnamed')}</p>
      ) : null}
      {item.kind !== 'harbour' ? <p className="muted way-facts">{t(subject === 'ahead' ? 'way.toGo' : 'way.fromStart', { distance: formatDistance(item.distance) })}</p> : <NavilyLink {...item.position} />}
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

/**
 * The route page: "1.4 nm of this route crosses land.", "1 fixed bridge on this route is lower than the boat's air height.", "Too shallow for the boat at
 * lowest tide.", of a line being drawn "Too shallow, even at high water." `onShow` gets the first such bridge or stretch.
 */
export function WayWarning({ way, shallows = true, closures = true, onShow }: { way: OnTheWayData | null | undefined; /** The too shallow stretches too (not where the water by departure is known, 0.36.0). */ shallows?: boolean; /** What is out of service too (not where a suggestion says so already). */ closures?: boolean; onShow: (id: string | null) => void }) {
  const shallow = way?.depths?.stretches.find((d) => d.kind === 'shallow')
  const land = way?.land?.[0]
  const breakwaters = way?.breakwaters ?? []
  const closed = (way?.areas ?? []).filter((a) => a.entry === 'closed')
  const shut = way && closures ? wayItems(way).filter((i) => stops(i) === 'now') : []
  return (
    <>
      {land ? <WarningBox role="alert" text={landWarning(way!.land!.reduce((sum, l) => sum + l.length, 0))} onShow={() => onShow(land.id)} /> : null}
      {breakwaters[0] ? <WarningBox role="alert" text={breakwaterWarning(breakwaters.length)} onShow={() => onShow(breakwaters[0]!.id)} /> : null}
      {closed[0] ? <WarningBox role="alert" text={t('way.area.warning', { length: formatDistance(closed.reduce((sum, a) => sum + a.length, 0)) })} onShow={() => onShow(closed[0]!.id)} /> : null}
      {way?.tooLow ? (
        <WarningBox role="alert" text={tn('way.tooLowWarning', way.tooLow)} onShow={() => onShow(way.bridges.find((b) => b.verdict === 'tooLow')?.id ?? null)} />
      ) : null}
      {shut[0] ? <WarningBox role="alert" text={tn('way.closure.warning', shut.length)} onShow={() => onShow(shut[0]!.id)} /> : null}
      {shallow && shallows ? <WarningBox role="alert" text={shallow.highWater ? t('way.depth.warningHigh') : way!.depths!.tide === undefined ? shallowWarning() : t('way.depth.warningAlways')} onShow={() => onShow(shallow.id)} /> : null}
    </>
  )
}

/** That a route is too shallow at the lowest tide, in words (its page, the routes list). */
export const shallowWarning = () => t('way.depth.warning')

export const landWarning = (metres: number) => t('way.land.warning', { length: formatDistance(metres) })

export const breakwaterWarning = (count: number) => tn('way.breakwater.warning', count)

/** Why there are no depths. */
function DepthHints({ depths, owner }: { depths: RouteDepths; owner: boolean }) {
  if (depths.status === 'pending') return <Working>{t('way.depth.pending')}</Working>
  if (depths.status === 'failed') return <p className="muted way-hint">{t('way.depth.failed')}</p>
  if (depths.status === 'no_draft') {
    return (
      <p className="muted way-hint">
        {t('way.depth.noDraft')} {owner ? <Link to="/settings">{t('way.setAirHeight')}</Link> : t('way.depth.askOwner')}
      </p>
    )
  }
  return null
}

/** What is to be said once about the list, below it, in a line; how it was made and from what on request (owner, 2026-12-27). */
function WayNotes({ way, items, subject, then }: { way: OnTheWayData; items: Item[]; subject: 'route' | 'ahead' | 'drawing'; /** The depths are those at a departure. */ then: boolean }) {
  const depths = way.depths?.status === 'ready'
  const off = way.status === 'off'
  // the switched-off bridges and locks have their own line, and there is no source
  if (off && !depths) return null
  const found = items.some((i) => i.kind !== 'harbour' && i.kind !== 'border')
  const lead = found || way.status !== 'ready' ? null : depths ? t(items.length ? 'way.nothingElse' : 'way.nothing') : subject === 'route' ? t('way.none') : null
  const details = [
    ...(depths ? [t(then ? 'way.depth.hintThen' : way.depths!.tide === undefined ? 'way.depth.hint' : 'way.depth.hintHigh'), t('way.depth.hintMap'), t('way.depth.rocks')] : []),
    ...(way.depths && way.depths.noDepth >= NO_DEPTH_FROM_M ? [t('way.depth.noneWhy')] : []),
    ...(off ? [] : [t(subject === 'drawing' ? 'editor.way.source' : 'way.source')]),
    ...(way.depths ? [t('way.depth.source')] : []),
    ...(then ? [`${t('weather.creditTide')}.`] : []),
  ]
  return (
    <OnRequest className="way-hint way-notes" details={details}>
      {lead || !depths ? [lead, t('way.check')].filter((x) => x !== null).join(' ') : t('way.depth.approx')}
    </OnRequest>
  )
}

/** Less of a line without a known depth is not worth a word (m): every route starts in a harbour. */
const NO_DEPTH_FROM_M = 200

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
  leaving,
  stops: found,
  passing = false,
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
  /**
   * When the boat gets to what is that far ahead (under way), or that far along the route at a departure (0.37, owner's
   * decision 2026-12-27); null: no time there.
   */
  timeAt?: ((distance: number) => string | null) | undefined
  /** A route's times: when it sets out and from which end, at that harbour's row (owner, 2026-12-27), or above the list where there is none. Its destination has a time too. */
  leaving?: { end: 'start' | 'end'; when: string } | undefined
  /** How the boat finds the locks and opening bridges, and how long they take (0.37). */
  stops?: RouteStop[] | undefined
  /** The depths are those at the departure (0.36.0), not at the lowest tide. No switch between the two (owner, 2026-12-27). */
  passing?: boolean
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const track = subject === 'track'
  const pending = way.status === 'pending' ? <Working>{t(track ? 'way.pendingTrack' : 'way.pending')}</Working> : null
  // the depths have their own source: shown as soon as they are there
  if (pending && (!way.depths || way.depths.status === 'pending')) return pending
  const items = wayItems(way)
  // a track under way: the harbour it started in, the rest once it has ended
  const underway = way.status === 'underway' ? <p className="muted way-pending">{t('way.underway')}</p> : null
  if (underway && !items.length) return underway
  return (
    <section className="way" aria-label={t('tabs.way')}>
      {underway ? (
        underway
      ) : track ? (
        items.length ? null : <p className="muted">{t('way.noneTrack')}</p>
      ) : pending ? (
        pending
      ) : way.status === 'off' ? (
        <p className="muted way-hint">{t('way.off')}</p>
      ) : null}
      {way.depths ? <DepthHints depths={way.depths} owner={owner} /> : null}
      {!track && airHeight === null && way.bridges.length ? (
        <p className="muted way-hint">
          {t('way.noAirHeight')} {owner ? <Link to="/settings">{t('way.setAirHeight')}</Link> : null}
        </p>
      ) : null}
      {leaving && items.length && !items.some((i) => i.kind === 'harbour' && i.end === leaving.end) ? <p className="muted way-hint">{t('way.leaving', { when: leaving.when })}</p> : null}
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
                    data-tone={rowTone(item, found)}
                    onPointerEnter={() => onHighlight(item.id)}
                    onPointerLeave={() => onHighlight(null)}
                    onFocus={() => onHighlight(item.id)}
                    onBlur={() => onHighlight(null)}
                    onClick={() => onOpen(item.id)}
                  >
                    <WayIcon item={item} tone={rowTone(item, found)} />
                    <span className="way-main">
                      <span className="way-name">
                        <Name item={item} />
                      </span>
                      <span className="way-verdict" data-tone={toneOf(item)}>
                        {rowText(item, found)}
                      </span>
                      <FoundThere item={item} stops={found} />
                      <RegisterFacts item={item} link={false} stops={found} />
                      {item.kind === 'bridge' && subject !== 'drawing' ? <BridgeFacts bridge={item} /> : null}
                    </span>
                    <span className="way-distance muted">
                      {item.kind === 'harbour' && item.end === 'start' ? '' : formatDistance(item.distance)}
                      {/* under way the destination's own time is the ETA above the tabs */}
                      {timeAt && (leaving || item.kind !== 'harbour') ? <span className="way-time">{item.kind === 'harbour' && item.end === leaving?.end ? leaving.when : timeAt(item.distance)}</span> : null}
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
      {way.depths && way.depths.noDepth >= NO_DEPTH_FROM_M ? <p className="muted way-no-depth">{t('way.depth.none', { length: formatDistance(way.depths.noDepth) })}</p> : null}
      {/* below the list (owner, 2026-12-27) */}
      {track ? null : <WayNotes way={way} items={items} subject={subject} then={passing} />}
      {onCorrect && way.removed.length ? <Removed removed={way.removed} onRestore={(id) => onCorrect(id, { hidden: false })} /> : null}
      {track ? <p className="muted way-source">{t('way.source')}</p> : null}
    </section>
  )
}

/** A row's round icon; a bridge that must open has a badge on it. */
function WayIcon({ item, tone = toneOf(item) }: { item: Item; tone?: WayMarker['tone'] }) {
  return (
    <span className="way-icon" data-tone={tone}>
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
