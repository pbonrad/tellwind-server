import {
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  ScaleControl,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type LngLatBoundsLike,
  type MapMouseEvent,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { setWindOverlay, useWindOverlay } from './windField.ts'
import { WindOverlay } from './WindOverlay.tsx'
import { PointPick, type PickOptions } from './PointWeather.tsx'
import { CurrentArrows } from './CurrentArrows.tsx'
import { shipAt, Ships } from './Ships.tsx'
import type { Ship } from '../onboard/signalk.ts'
import { TideGauges, type TideGaugesOptions } from './TideGauges.tsx'
import { WayMarkers, type WayMarkersOptions } from './WayMarkers.tsx'
import { LineEditor, type LineEditorOptions } from './LineEditor.tsx'
import { SeamarkPick, seamarkReach } from './SeamarkPick.tsx'
import { SeamarkBadges } from './SeamarkBadges.tsx'
import { SeamarkStatus } from './SeamarkStatus.tsx'
import { SEAMAP_ATTRIBUTION, SEAMARK_HITS, SEAMAP_TILEJSON, seamarkHitLayers, seamarkHoverLayers, seamarksAt } from './seamarks.ts'
import type { LineString, MultiLineString, Position, RouteDepth, SharedDestination } from '../api/schema.gen.ts'
import { pointsOf } from './geometry.ts'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { format } from '../format/units.ts'
import { badgeTurn, markerWhen, type TopicBadge } from '../weather/badges.ts'
import { BADGE_GAP, BOAT_BADGE_GAP, badgeOffset, badgePlaces, badgeRect, boatBadgeSides, placeBadges, placeBoatBadge, preferredSides, type BadgePlace, type Rect } from './badgePlacement.ts'
import { formatWeekdayTime } from '../format/time.ts'
import { addBorders } from './borders.ts'
import { scrollToMap, usePageScroll } from './pageScroll.ts'
import { drawMapStyle, setDrawMapStyle, setMapShips, setMapStyle, setMapTides, useMapShips, useMapStyle, useMapTides } from './mapPreference.ts'
import { DEPTH_COLORS, LEVEL_COLORS, MAP_COLORS, MAP_STYLE_KEYS, MAP_STYLES, SEAMARK_ATTRIBUTION, SEAMARK_TILES, type MapStyleKey } from './mapStyle.ts'

// The worker is bundled as a file of its own (/assets/…): served by this server like the app.
setWorkerUrl(workerUrl)

export interface BoatMapProps {
  /** The track to draw (GeoJSON, [lon, lat]); a trip's tracks as a MultiLineString. */
  track?: LineString | MultiLineString | null
  /** Pins at the track's start and end (end only once the track has ended). */
  start?: Position | null
  end?: Position | null
  /** The start / end lies in the boat's home harbour: a house pin in its own colour. */
  startHome?: boolean
  endHome?: boolean
  /** The home harbour on its own (Settings): a house pin the map is fitted to. */
  home?: Position | null
  /** The boat: position and the direction it points (rad, heading or course). */
  boat?: { position: Position; direction: number | null } | null
  /** Changes when a different track is shown: the map fits it again. */
  fitKey?: string
  /** The closest "fit" zooms in (default 14). Mooring mode: the boat alone, close up (about 0.1 nm around it). */
  maxZoom?: number
  /** Map style until the user picks one (remembered per browser): nautical in the app, standard on share pages. */
  defaultStyle?: MapStyleKey
  /** The whole route, drawn faintly under `track` (the replay: what is still to come). "Show all" fits it. */
  ghost?: LineString | null
  /** The way still ahead, dashed, and where the boat is bound for: a hollow pin (none for a trip's planned legs). "Show all" fits both. */
  ahead?: (Partial<Pick<SharedDestination, 'position' | 'home'>> & { line: LineString | MultiLineString | null }) | null
  /** The next waypoint of the course on the boat's instruments: a small ring. */
  waypoint?: Position | null
  /** Stretches under engine, drawn dashed in their own colour over the track. */
  motoring?: MultiLineString | null
  /**
   * Where the boat is expected at a moment (the weather along a planned route): an outlined boat, never taken for
   * the real one, and with `wind` a badge next to it, Windy-like: an arrow blowing downwind and the speed (0.17).
   * Null hides it. Never fitted to.
   */
  expected?: ExpectedBoat | null
  /**
   * The route line by how demanding each stretch is (0.18): drawn over the line in the level's colour (1 … 5,
   * calm to red; 0 = beyond the forecast, grey). `ahead` (0.28): the way still ahead, dashed in place of its blue
   * line; the track keeps its own colours. Empty or null: the line as it is.
   */
  levels?: Array<{ type: 'Feature'; properties: { level: number; ahead?: boolean }; geometry: { type: 'LineString'; coordinates: number[][] } }> | null
  /** Where a planned route is tight, or too shallow or on land (0.33): orange, and red dashes, over its line. Never with `levels`. */
  shoals?: Pick<RouteDepth, 'kind' | 'line'>[] | null
  /**
   * Stretches of the route to mark (2026-12-17: the alert hovered or tapped on a planned route's weather): a wide,
   * soft band under the level colours, so they stay readable. Empty or null: none.
   */
  marked?: Array<{ type: 'Feature'; properties: Record<string, never>; geometry: { type: 'LineString'; coordinates: number[][] } }> | null
  /** Moves the map to show all of this line, once per object: an alert tapped (2026-12-27). The one it begins with moves nothing. */
  look?: { line: number[][] } | null
  /** Tracks selected in a list (0.29): at full strength, the others faded. Empty or null: all alike. */
  picked?: BoatMapProps['marked']
  /**
   * What the chosen topic says along a planned route (0.18): a small badge at each marker place, the alert colour
   * where it has one; those the outlined boat's badge would cover are hidden while it shows.
   */
  badges?: MapBadge[] | null
  /**
   * The mouse near the `levels` line, or a tap on it (2026-12-18, owner's wish: as on the chart, the moment there
   * shows); without levels near the track's own line (0.20, a track's Boat tab): the point and how far the pointer
   * reaches there (m), null once the mouse leaves the line. A tap there is not taken as a point to show the weather at.
   */
  onLineAt?: ((at: { longitude: number; latitude: number; reach: number } | null) => void) | undefined
  /**
   * Many updates a second (the replay): following moves without animation, and "fit" fits only
   * when `fitKey` changes, so the view stays still while the line grows.
   */
  instant?: boolean
  /**
   * Zoom buttons, scale, "Show all" / "Follow boat" and the style menu. Off for a small preview
   * (the home harbour in Settings), which then also ignores the mouse wheel, so the page scrolls past it.
   */
  controls?: boolean
  /** In the middle of a page that scrolls, also on a computer: the wheel scrolls the page (`usePageScroll`). */
  inPage?: boolean
  /**
   * One track of several (a trip's, 0.21): the track pointed at in the list, with a wide band under it and the
   * others faded. The map doesn't move for it.
   */
  focus?: LineString | null
  /**
   * The owner's / crew's dashboard and a planned route (0.21): a wind button on the map turns the wind overlay on and
   * off. A route asks for more `hours` (default 48) and shows the hour of `at` (its departure or the moment pointed at).
   */
  wind?: { boatId: string; hours?: number; at?: string | null }
  /**
   * The owner's / crew's dashboard and route page: a click on the map shows the weather there now (0.15.1;
   * never on share pages). `from` = the boat's position, for "… from the boat".
   */
  pick?: PickOptions
  /** Tide gauges (0.36.0) and current arrows (dashboard and route page, never share pages): how high the water is now, or at a route's departure. */
  gauges?: TideGaugesOptions
  /**
   * Live on board (2027-01-02): the ships around the boat, which then moves every second, so the map only follows once
   * it has moved some way. Undefined: not live.
   */
  ships?: Ship[] | undefined
  /** A planned route's bridges and locks (0.22): markers on the line, a pop-up with the details. */
  way?: WayMarkersOptions | null
  /**
   * A click on a seamark opens its details (0.22: planned routes; the other maps next release), on the maps that show
   * seamarks (Sea chart, Nautical). Nautical gets Seamap's seamarks as invisible layers for it.
   */
  seamarks?: boolean
  /**
   * A line drawn or changed by hand: clicks and drags belong to it, so nothing else on the map reacts (weather at a point,
   * seamarks, bridges, the wind) and the map never moves by itself. `full`: over the whole window (phones, tablets).
   */
  edit?: (LineEditorOptions & { full: boolean }) | null
  /** Fitted to, not drawn: where to begin when there is nothing else to show. */
  view?: LineString | null
  className?: string
}

interface LineFeature {
  type: 'Feature'
  properties: Record<string, never>
  geometry: { type: 'LineString'; coordinates: number[][] } | { type: 'MultiLineString'; coordinates: number[][][] }
}

const EMPTY_LINE: LineFeature = {
  type: 'Feature',
  properties: {},
  geometry: { type: 'LineString', coordinates: [] },
}

interface LevelCollection {
  type: 'FeatureCollection'
  features: NonNullable<BoatMapProps['levels']>
}
type ShoalCollection = { type: 'FeatureCollection'; features: Array<{ type: 'Feature'; properties: { kind: RouteDepth['kind'] }; geometry: { type: 'LineString'; coordinates: number[][] } }> }
const shoalCollection = (shoals: BoatMapProps['shoals']): ShoalCollection => ({
  type: 'FeatureCollection',
  // the red ones last: over the orange where they meet
  features: [...(shoals ?? [])]
    .sort((a, b) => Number(a.kind === 'shallow') - Number(b.kind === 'shallow'))
    .map((s) => ({ type: 'Feature', properties: { kind: s.kind }, geometry: { type: 'LineString', coordinates: s.line } })),
})
const levelCollection = (levels: BoatMapProps['levels']): LevelCollection => ({ type: 'FeatureCollection', features: levels ?? [] })
interface MarkedCollection {
  type: 'FeatureCollection'
  features: NonNullable<BoatMapProps['marked']>
}
const markedCollection = (marked: BoatMapProps['marked']): MarkedCollection => ({ type: 'FeatureCollection', features: marked ?? [] })
/** No closer for an alert's stretch: where it lies along the way stays plain. */
const LOOK_ZOOM = 12
/** How close (px) the mouse (a finger: twice that) must come to the line to show the moment there. */
const LINE_REACH = 8
/** The lines a moment can be pointed at on: the level line (a route's or a track's weather), else a track's own (0.20). */
const HOVER_LAYERS = ['levels-line', 'track-line', 'motoring-line']
/** With the way ahead by level (0.28) only that: the track beside it is not what the moments lie on. */
const AHEAD_LAYERS = ['levels-ahead']

/** Whether a point on the map (px) lies on the level line or the track, within `LINE_REACH` (times `stretch`). */
function onHoverLine(map: MapLibreMap, x: number, y: number, ahead: boolean, stretch = 1): boolean {
  const layers = (ahead ? AHEAD_LAYERS : HOVER_LAYERS).filter((l) => map.getLayer(l))
  if (!layers.length) return false
  const reach = (window.matchMedia?.('(pointer: coarse)').matches ? 2 : 1) * stretch * LINE_REACH
  return map.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers }).length > 0
}
/** A stretch beyond the forecast: no level, grey. */
const LEVEL_NONE = '#94a3b8'

const lineFeature = (track: LineString | MultiLineString | null | undefined): LineFeature =>
  !track || pointsOf(track).length < 2
    ? EMPTY_LINE
    : track.type === 'MultiLineString'
      ? { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: track.coordinates } }
      : { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: track.coordinates } }

export function boundsOf(points: number[][]): LngLatBoundsLike | undefined {
  if (!points.length) return undefined
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of points) {
    if (x === undefined || y === undefined) continue
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : undefined
}

/** Our layers on top of the base map (added again after every style change). */
function addOverlay(
  map: MapLibreMap,
  track: LineFeature,
  seamarks: boolean,
  ghost: LineFeature,
  motoring: LineFeature,
  ahead: LineFeature,
  levels: LevelCollection,
  marked: MarkedCollection,
  focus: LineFeature,
  picked: MarkedCollection,
  shoals: ShoalCollection,
) {
  const colors = MAP_COLORS
  if (seamarks && !map.getSource('seamarks')) {
    map.addSource('seamarks', { type: 'raster', tiles: [SEAMARK_TILES], tileSize: 256, maxzoom: 18, attribution: SEAMARK_ATTRIBUTION })
    map.addLayer({ id: 'seamarks', type: 'raster', source: 'seamarks', minzoom: 9, paint: { 'raster-opacity': 0.9 } })
  }
  if (!map.getSource('ghost')) {
    map.addSource('ghost', { type: 'geojson', data: ghost })
    map.addLayer({
      id: 'ghost-line',
      type: 'line',
      source: 'ghost',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 3, 'line-opacity': 0.3, 'line-dasharray': [2, 2] },
    })
  }
  if (!map.getSource('ahead')) {
    map.addSource('ahead', { type: 'geojson', data: ahead })
    map.addLayer({
      id: 'ahead-casing',
      type: 'line',
      source: 'ahead',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.casing, 'line-width': 5, 'line-opacity': 0.6 },
    })
    map.addLayer({
      id: 'ahead-line',
      type: 'line',
      source: 'ahead',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 2.5, 'line-dasharray': [2.5, 2] },
    })
  }
  if (!map.getSource('track')) {
    map.addSource('track', { type: 'geojson', data: track })
    map.addLayer({
      id: 'track-casing',
      type: 'line',
      source: 'track',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.casing, 'line-width': 7, 'line-opacity': 0.85 },
    })
    map.addLayer({
      id: 'track-line',
      type: 'line',
      source: 'track',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 3.5 },
    })
  }
  if (!map.getSource('marked')) {
    map.addSource('marked', { type: 'geojson', data: marked })
    // under the level colours, wider: an alert's stretch (2026-12-17); blue like a selection, as amber would vanish
    // next to the levels' yellow and orange
    map.addLayer({
      id: 'marked-line',
      type: 'line',
      source: 'marked',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 18, 'line-opacity': 0.55, 'line-blur': 1 },
    })
  }
  if (!map.getSource('levels')) {
    map.addSource('levels', { type: 'geojson', data: levels })
    // over the line, as wide: the route in the colour of its level (0.18)
    const color: ExpressionSpecification = ['match', ['get', 'level'], 1, LEVEL_COLORS[0], 2, LEVEL_COLORS[1], 3, LEVEL_COLORS[2], 4, LEVEL_COLORS[3], 5, LEVEL_COLORS[4], LEVEL_NONE]
    map.addLayer({
      id: 'levels-line',
      type: 'line',
      source: 'levels',
      filter: ['!', ['has', 'ahead']],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': 4 },
    })
    // the way still ahead (0.28): dashes, on a casing that covers the blue ones under it
    map.addLayer({
      id: 'levels-ahead-casing',
      type: 'line',
      source: 'levels',
      filter: ['has', 'ahead'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': colors.casing, 'line-width': 6 },
    })
    map.addLayer({
      id: 'levels-ahead',
      type: 'line',
      source: 'levels',
      filter: ['has', 'ahead'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': color, 'line-width': 4, 'line-dasharray': [2, 1] },
    })
  }
  if (!map.getSource('shoals')) {
    map.addSource('shoals', { type: 'geojson', data: shoals })
    // tight and too shallow stretches of a planned route (0.33) over its line; the red dashes on white, so they do not
    // depend on the colour alone. While a line is drawn they lie over that one (LineEditor)
    map.addLayer({
      id: 'shoal-casing',
      type: 'line',
      source: 'shoals',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': colors.casing, 'line-width': 6 },
    })
    map.addLayer({
      id: 'shoal-tight',
      type: 'line',
      source: 'shoals',
      filter: ['!=', ['get', 'kind'], 'shallow'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': DEPTH_COLORS.tight, 'line-width': 4.5 },
    })
    map.addLayer({
      id: 'shoal-shallow',
      type: 'line',
      source: 'shoals',
      filter: ['==', ['get', 'kind'], 'shallow'],
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': DEPTH_COLORS.shallow, 'line-width': 4.5, 'line-dasharray': [1.6, 0.8] },
    })
  }
  if (!map.getSource('motoring')) {
    map.addSource('motoring', { type: 'geojson', data: motoring })
    // under engine the line turns a lighter blue (owner's choice in 0.15): still the boat's own colour, solid like
    // all of the past, since dashes mean the way ahead to the destination
    map.addLayer({
      id: 'motoring-line',
      type: 'line',
      source: 'motoring',
      layout: { 'line-cap': 'butt', 'line-join': 'round' },
      paint: { 'line-color': colors.motoring, 'line-width': 3.5 },
    })
  }
  if (!map.getSource('picked')) {
    map.addSource('picked', { type: 'geojson', data: picked })
    map.addLayer({
      id: 'picked-line',
      type: 'line',
      source: 'picked',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 3.5 },
    })
  }
  if (!map.getSource('focus')) {
    map.addSource('focus', { type: 'geojson', data: focus })
    // a trip's track pointed at in the list (0.21): the alert's band under it, the line itself at full strength over
    // the faded others (`FADED_LAYERS`)
    map.addLayer({
      id: 'focus-band',
      type: 'line',
      source: 'focus',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 18, 'line-opacity': 0.55, 'line-blur': 1 },
    })
    map.addLayer({
      id: 'focus-line',
      type: 'line',
      source: 'focus',
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colors.track, 'line-width': 3.5 },
    })
  }
}

/** The lines faded while one track is in focus or some are picked, with their opacity otherwise. */
const FADED_LAYERS: Array<[layer: string, opacity: number]> = [
  ['track-casing', 0.85],
  ['track-line', 1],
  ['motoring-line', 1],
]
/** How much of their opacity the other tracks keep. */
const FADED = 0.35

function pinElement(kind: 'start' | 'end'): HTMLElement {
  const el = document.createElement('div')
  el.className = `map-pin map-pin-${kind}`
  el.setAttribute('role', 'img')
  return el
}

/** Colour, house and label of a pin: home harbour or not (may change while the map is open). */
function stylePin(el: HTMLElement, kind: 'start' | 'end', home: boolean): void {
  el.style.setProperty('--pin', home ? 'var(--pin-home)' : `var(--pin-${kind})`) // the same colours as the panel's dots
  el.classList.toggle('map-pin-home', home)
  const label = kind === 'start' ? t('map.start') : t('map.end')
  el.setAttribute('aria-label', home ? t('map.homeHarbour', { pin: label }) : label)
}

/** The destination's pin: hollow, the boat is not there yet. */
function destinationElement(): HTMLElement {
  const el = document.createElement('div')
  el.className = 'map-pin map-pin-destination'
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', t('destination.title'))
  return el
}

/** The next waypoint of the course on the instruments (0.26): a small ring. */
function waypointElement(): HTMLElement {
  const el = document.createElement('div')
  el.className = 'map-waypoint'
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', t('course.nextWaypoint'))
  el.title = t('course.nextWaypoint')
  return el
}

/**
 * The outlined boat: where, heading which way, and the forecast wind there (`from` rad, `speed` m/s; `angle` = the
 * wind angle to the course where the page has one: a route before departure and under way, never after arrival;
 * `measured` = the boat's own wind, a track's History).
 */
export interface ExpectedBoat {
  position: Position
  direction: number | null
  /** The chosen topic's badge (0.18), as on the markers. */
  badge?: TopicBadge | null
  /**
   * With `badge`: the moment lies in alerts, in words for screen readers (no mark on the badge since 2026-12-19,
   * owner's decision: the highlighted stretch and the lit alert row say it).
   */
  alert?: { label: string } | null
  /**
   * With `badge`: the moment's time and how far along the passage (m), the second row as on the markers
   * (2026-12-19, owner's wish: every badge alike); `firstTs` = the first marker's time (the weekday after its day).
   */
  when?: { ts: string; along: number | null; firstTs: string } | null
}

/** A marker along a planned route (0.18): the topic's badge at a place and the time the boat is there. */
export interface MapBadge {
  position: Position
  ts: string
  /** How far along the passage (m, in its direction): under the value with the time (2026-12-19); none: the time alone. */
  along?: number | null
  badge: TopicBadge
  /** The place lies in alerts (2026-12-18): the alert list's mark, as on the outlined boat's badge. */
  alert?: ExpectedBoat['alert']
  /** The route's line there (rad, true; null: none): the badge goes beside it, across that course (2026-12-18). */
  direction: number | null
}

/**
 * The arrow, the value and the angle of a topic badge into a badge element (`windElement`'s layout) and, with
 * `when`, the second row (2026-12-19, owner's decisions): the time under the value, the distance under the angle, each
 * centred in its column (`data-rows`); without an angle both under the value. The markers and the outlined boat's
 * badge alike.
 */
function fillBadge(el: HTMLElement, b: TopicBadge, when?: { time: string; distance: string | null } | null): void {
  const svg = el.querySelector('svg')!
  const rad = badgeTurn(b)
  const turn = rad === null ? null : (rad * 180) / Math.PI
  svg.style.display = turn === null ? 'none' : ''
  if (turn !== null) svg.style.transform = `rotate(${turn}deg)`
  el.querySelector('.map-badge-value')!.textContent = b.text
  const angleEl = el.querySelector<HTMLElement>('.map-expected-angle')!
  // plain text: on the map red and green are the levels' (owner's choice)
  angleEl.textContent = b.angle ?? ''
  angleEl.hidden = !b.angle
  const time = el.querySelector<HTMLElement>('.map-topic-time')!
  const distance = el.querySelector<HTMLElement>('.map-topic-distance')!
  el.toggleAttribute('data-rows', !!when)
  el.toggleAttribute('data-no-angle', !b.angle)
  time.hidden = !when
  distance.hidden = !when || !b.angle || !when.distance
  if (!when) return
  if (b.angle) {
    time.textContent = when.time
    distance.textContent = when.distance ?? ''
  } else time.textContent = when.distance ? `${when.time} · ${when.distance}` : when.time
}

/**
 * A marker (2026-12-18, owner's decision): a dot on the line at its place and the outlined boat's badge, a little
 * smaller, beside the line with a tail to the dot (`data-side`, set by `layoutBadges`), so the line's level colours
 * stay visible.
 */
function markerElement(m: MapBadge, firstTs: string): HTMLElement {
  const el = document.createElement('div')
  el.className = 'map-topic-marker'
  const dot = document.createElement('span')
  dot.className = 'map-topic-dot'
  el.append(dot, badgeElement(m, firstTs))
  return el
}

/** A marker's badge: the outlined boat's badge, a little smaller, with a tail to its place. */
function badgeElement(m: MapBadge, firstTs: string): HTMLElement {
  const el = windElement()
  el.classList.add('map-topic-badge')
  el.dataset.side = 'above'
  const when = markerWhen(m.ts, m.along, firstTs)
  fillBadge(el, m.badge, when)
  const where = when.distance ? ` · ${when.distance}` : ''
  const label = `${formatWeekdayTime(m.ts)}${where}: ${m.badge.label}${m.alert ? `. ${t('map.inAlert', { alerts: m.alert.label })}` : ''}`
  el.setAttribute('aria-label', label)
  el.title = label
  return el
}

/** The map's markers other than the topic's: pins, the boat, the outlined boat and its badge (`wind`). */
type MapMarkers = { start?: Marker; end?: Marker; boat?: Marker; home?: Marker; destination?: Marker; waypoint?: Marker; expected?: Marker; wind?: Marker }

/** The map's lines a badge keeps off where it can. */
const LINE_LAYERS = ['levels-line', 'levels-ahead', 'track-line', 'ghost-line', 'ahead-line', 'motoring-line']

/** Whether `r` (map pixels, a few px inside: a badge's tail may touch a line) covers a line as drawn. */
function onLines(map: MapLibreMap, r: Rect): boolean {
  const layers = LINE_LAYERS.filter((id) => map.getLayer(id))
  return layers.length > 0 && map.queryRenderedFeatures([[r.x0 + 2, r.y0 + 2], [r.x1 - 2, r.y1 - 2]], { layers }).length > 0
}

/**
 * The badges beside what they belong to (2026-12-18, owner's wishes: they never hide the line nor the pins).
 * - The outlined boat's badge first, the moment the page is about: across the boat's course (`boatDirection`), clear
 *   of the line and the pins where it can be, always shown (`placeBoatBadge`).
 * - Then each marker's badge on a side of its dot: across the route's course where it can, clear of the line
 *   (`clear`, worked out again once the map has drawn), of the pins (start, end, home, destination), the outlined
 *   boat with its badge, the other badges and inside the map; where no side fits at the near gap, a little further
 *   out with a longer tail (`BADGE_GAPS`, 0.20). A marker with no such place is hidden (zoomed out,
 *   where they crowd: zooming in brings it back; the outlined boat's badge and the table have every place's values).
 * - A marker at the outlined boat's moment (`boatTs`) is hidden while the boat stands there (2026-12-19, owner's
 *   wish: never the same badge twice); it takes no room.
 */
function layoutBadges(
  map: MapLibreMap,
  markers: Marker[],
  badges: MapBadge[] | null | undefined,
  clear: Map<Marker, BadgePlace[]>,
  fresh: boolean,
  pins: MapMarkers,
  boatDirection: number | null,
  boatTs: string | null,
): void {
  const canvas = map.getContainer()
  const box = { width: canvas.clientWidth, height: canvas.clientHeight }
  const origin = canvas.getBoundingClientRect()
  // where a marker is drawn, in the map's pixels (its outer 2 px may be touched: a badge beside a pin at its own
  // place, the arrival's, would otherwise never fit)
  const rectOf = (m: Marker | undefined): Rect[] => {
    if (!m) return []
    const r = m.getElement().getBoundingClientRect()
    return r.width ? [{ x0: r.left - origin.left + 2, y0: r.top - origin.top + 2, x1: r.right - origin.left - 2, y1: r.bottom - origin.top - 2 }] : []
  }
  const pinRects = [pins.start, pins.end, pins.home, pins.destination, pins.boat].flatMap(rectOf)
  const avoid = [...pinRects]
  if (pins.expected && pins.wind) {
    const el = pins.wind.getElement()
    const [w, h] = [el.offsetWidth, el.offsetHeight]
    const p = map.project(pins.expected.getLngLat())
    const side = placeBoatBadge(p.x, p.y, w, h, boatBadgeSides(boatDirection), box, pinRects, (r) => onLines(map, r))
    pins.wind.setOffset(badgeOffset(w, h, side, BOAT_BADGE_GAP))
    avoid.push(badgeRect(p.x, p.y, w, h, side, BOAT_BADGE_GAP), ...rectOf(pins.expected))
  }
  if (!badges || markers.length !== badges.length) return
  // read every size before writing anything: one layout
  const items = markers.map((m, i) => {
    const pill = m.getElement().querySelector<HTMLElement>('.map-topic-badge')!
    const p = map.project(m.getLngLat())
    return { x: p.x, y: p.y, w: pill.offsetWidth, h: pill.offsetHeight, places: badgePlaces(preferredSides(badges[i]!.direction)), marker: m }
  })
  for (const it of items) {
    let places = clear.get(it.marker)
    if (fresh || !places) {
      // only the places whose badge stays off the line
      places = it.places.filter((c) => !onLines(map, badgeRect(it.x, it.y, it.w, it.h, c.side, c.gap)))
      clear.set(it.marker, places)
    }
    it.places = places
  }
  // the outlined boat's own moment: its badge says it already
  items.forEach((it, i) => {
    if (boatTs !== null && badges[i]!.ts === boatTs) it.places = []
  })
  const placed = placeBadges(items, box, avoid)
  items.forEach((it, i) => {
    const el = it.marker.getElement()
    const place = placed[i]
    el.classList.toggle('covered', place === null)
    if (!place) return
    const pill = el.querySelector<HTMLElement>('.map-topic-badge')!
    pill.dataset.side = place.side
    // further out (0.20): the CSS moves the badge and draws the longer tail back to the dot
    pill.style.setProperty('--badge-gap', `${place.gap}px`)
    pill.toggleAttribute('data-far', place.gap > BADGE_GAP)
  })
}

/** The wind at the outlined boat: an arrow pointing downwind (as `WindArrow`) and the speed in the user's unit. */
function windElement(): HTMLElement {
  const el = document.createElement('div')
  el.className = 'map-expected-wind'
  el.setAttribute('role', 'img')
  el.innerHTML =
    '<span class="map-topic-head"><svg viewBox="0 0 12 12" width="14" height="14" aria-hidden="true"><path d="M6 1v9M2.5 6.5 6 10l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg><span class="map-badge-value"></span></span><span class="map-expected-angle"></span><span class="map-topic-time" hidden></span><span class="map-topic-distance" hidden></span>'
  return el
}

function boatElement(expected = false): HTMLElement {
  const el = document.createElement('div')
  el.className = expected ? 'map-boat map-boat-expected' : 'map-boat'
  el.style.setProperty('--boat', MAP_COLORS.boat)
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', t(expected ? 'map.expected' : 'map.boat'))
  el.innerHTML =
    '<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><path d="M16 3 L25 27 L16 22 L7 27 Z" /></svg>'
  return el
}

/**
 * How the map moves with new data:
 * - `fit`: shows the whole track and the boat (start; "Show all")
 * - `follow`: keeps the boat in the centre at the user's zoom ("Follow boat"; zooming keeps it)
 * - `free`: stays where the user dragged or zoomed it (zooming in `fit` turns "Show all" off, owner's decision)
 */
export type FollowMode = 'fit' | 'follow' | 'free'
export type FollowEvent = 'drag' | 'zoom' | 'followButton' | 'showAll' | 'look'

/** The next mode after something the user did. Zooming keeps following; dragging stops it; zooming ends "Show all". */
export function nextFollowMode(mode: FollowMode, event: FollowEvent, hasBoat: boolean): FollowMode {
  switch (event) {
    case 'drag':
    case 'look': // a row of "On the way" clicked: the map went there
      return 'free'
    case 'zoom':
      return mode === 'follow' && hasBoat ? 'follow' : 'free'
    case 'followButton':
      return hasBoat ? 'follow' : mode
    case 'showAll':
      return 'fit'
  }
}

/** How far (px) a boat moving every second gets before the map follows: each move of the map makes the overlays look again. */
const FOLLOW_PX = 40

/** Live: may the map stay as it is? Following: the boat is near the middle; else it is well inside. */
function staysInView(map: MapLibreMap, boat: BoatMapProps['boat'], mode: FollowMode): boolean {
  if (!boat || mode === 'free') return true
  const p = map.project([boat.position.longitude, boat.position.latitude])
  const { clientWidth: w, clientHeight: h } = map.getContainer()
  if (mode === 'follow') return Math.hypot(p.x - w / 2, p.y - h / 2) < FOLLOW_PX
  return p.x > FOLLOW_PX && p.y > FOLLOW_PX && p.x < w - FOLLOW_PX && p.y < h - FOLLOW_PX
}

/** A pin and a little air (px), kept free under the map's buttons. */
const PIN_HEIGHT = 40

/**
 * Map with a track, start/end pins and the boat. It shows the whole track first; zooming keeps the
 * boat in the centre, dragging lets the user look around; "Follow boat" and "Show all" go back.
 * Without network (at sea) the base map may be missing: the track and boat are still drawn.
 */
export function BoatMap({ track, start, end, startHome = false, endHome = false, home, boat, fitKey, maxZoom, className, defaultStyle = 'nautical', ghost, ahead, waypoint, motoring, expected, levels, shoals, marked, look = null, picked, badges, onLineAt, focus, instant = false, controls = true, inPage = false, wind, pick, gauges, ships, way, seamarks = false, edit = null, view = null }: BoatMapProps) {
  const container = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MapLibreMap | undefined>(undefined)
  const markers = useRef<MapMarkers>({})
  const badgeMarkers = useRef<Marker[]>([])
  // each marker's sides clear of the route's line: worked out again once the map has drawn
  const badgeSides = useRef(new Map<Marker, BadgePlace[]>())
  const badgesRef = useRef(badges)
  badgesRef.current = badges
  const boatDirectionRef = useRef(expected?.direction ?? null)
  boatDirectionRef.current = expected?.direction ?? null
  // the outlined boat's moment while its badge shows: the marker there hides (2026-12-19)
  const boatTsRef = useRef<string | null>(null)
  boatTsRef.current = expected?.badge ? (expected.when?.ts ?? null) : null
  const [mode, setModeState] = useState<FollowMode>('fit')
  const modeRef = useRef<FollowMode>('fit')
  const boatRef = useRef(boat)
  boatRef.current = boat
  const fitted = useRef<string | undefined>(undefined)
  const shipsRef = useRef(ships)
  shipsRef.current = ships
  const preferred = useMapStyle(defaultStyle)
  const [drawStyle, setDrawStyle] = useState(drawMapStyle)
  const mapStyle = edit ? drawStyle : preferred
  const shown = useRef(mapStyle)
  const trackRef = useRef(lineFeature(track))
  trackRef.current = lineFeature(track)
  const ghostRef = useRef(lineFeature(ghost))
  ghostRef.current = lineFeature(ghost)
  const aheadRef = useRef(lineFeature(ahead?.line))
  aheadRef.current = lineFeature(ahead?.line)
  const motoringRef = useRef(lineFeature(motoring))
  motoringRef.current = lineFeature(motoring)
  const levelsRef = useRef(levelCollection(levels))
  levelsRef.current = levelCollection(levels)
  const shoalsRef = useRef(shoalCollection(shoals))
  shoalsRef.current = shoalCollection(shoals)
  const markedRef = useRef(markedCollection(marked))
  markedRef.current = markedCollection(marked)
  const pickedRef = useRef(markedCollection(picked))
  pickedRef.current = markedCollection(picked)
  const focusRef = useRef(lineFeature(focus))
  focusRef.current = lineFeature(focus)
  const onLineAtRef = useRef(onLineAt)
  onLineAtRef.current = onLineAt
  const seamarksRef = useRef(seamarks)
  seamarksRef.current = seamarks
  const [ready, setReady] = useState(false)
  const windOn = useWindOverlay()
  const tidesOn = useMapTides()
  const shipsOn = useMapShips()
  const [userFull, setFull] = useState(false)
  const full = edit ? edit.full || userFull : userFull
  const editRef = useRef(!!edit)
  editRef.current = !!edit
  const seamarksShown = seamarks && !edit && controls && MAP_STYLES[mapStyle].seamarkPopups
  // the route's own bridges and locks have markers: no badges beside them
  const wayPositions = useMemo(() => (way?.items ?? []).map((i) => i.position), [way?.items])

  // the tide gauges' symbols keep clear of the pins, the boat and the route's own markers
  const gaugePins = useMemo(
    () => [start, end, home, boat?.position, ahead?.position].filter((p) => !!p).concat(wayPositions),
    [start, end, home, boat?.position, ahead?.position, wayPositions],
  )
  // and of the wind badges, wherever those have just been put
  const relayoutGauges = useRef(() => {})
  const relayoutCurrents = useRef(() => {})
  const relayout = () => {
    relayoutGauges.current()
    relayoutCurrents.current()
  }
  // one panel at a time
  const [panel, setPanel] = useState<'gauge' | 'current' | null>(null)
  const gaugeOpen = panel !== null
  /** The hour the wind overlay shows. */
  const [windHour, setWindHour] = useState<string | null>(null)
  const closeWay = way?.onOpen
  const openPanel = (which: 'gauge' | 'current') => (open: boolean) => {
    setPanel((was) => (open ? which : was === which ? null : was))
    if (open) closeWay?.(null)
  }

  // create once
  useEffect(() => {
    if (!container.current) return
    const map = new MapLibreMap({
      container: container.current,
      style: MAP_STYLES[shown.current].style,
      center: [10.15, 54.35],
      zoom: 9,
      attributionControl: { compact: true },
      locale: {
        'CooperativeGesturesHandler.MacHelpText': t('map.scrollMac'),
        'CooperativeGesturesHandler.WindowsHelpText': t('map.scrollWindows'),
        'CooperativeGesturesHandler.MobileHelpText': t('map.scrollTouch'),
      },
      dragRotate: false,
      pitchWithRotate: false,
    })
    map.touchZoomRotate.disableRotation()
    if (controls) {
      map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
      map.addControl(new ScaleControl({ unit: 'nautical' }), 'bottom-left')
    }
    map.on('style.load', () => {
      addBorders(map, shown.current)
      addOverlay(map, trackRef.current, MAP_STYLES[shown.current].seamarks, ghostRef.current, motoringRef.current, aheadRef.current, levelsRef.current, markedRef.current, focusRef.current, pickedRef.current, shoalsRef.current)
      // seamarks drawn as pictures (Nautical): Seamap's, invisible, tell what was clicked; the Sea chart has its own
      if (seamarksRef.current && MAP_STYLES[shown.current].seamarkPopups && !map.getSource('seamap') && !map.getSource(SEAMARK_HITS)) {
        map.addSource(SEAMARK_HITS, { type: 'vector', url: SEAMAP_TILEJSON, attribution: SEAMAP_ATTRIBUTION })
        for (const layer of seamarkHitLayers()) map.addLayer(layer)
      }
      // the seamark pointed at or opened: ring, line or area, from the same tiles
      if (seamarksRef.current && MAP_STYLES[shown.current].seamarkPopups && !map.getLayer('seamark-hover-ring')) {
        for (const layer of seamarkHoverLayers(map.getSource('seamap') ? 'seamap' : SEAMARK_HITS)) map.addLayer(layer)
      }
      setReady(true)
    })
    // attribution folded behind its (i) button, so it doesn't cover the map on phones
    map.once('load', () => {
      container.current?.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show')
    })
    // tiles fail at sea without network: keep the map usable, don't flood the console
    map.on('error', () => {})
    // only the user's gestures change the mode (our own fitBounds/easeTo have no originalEvent)
    map.on('dragstart', (e) => {
      if (e.originalEvent) changeMode('drag')
    })
    map.on('zoomstart', (e) => {
      if (e.originalEvent) changeMode('zoom')
    })
    // double-click zooms around the click point: back to the boat afterwards
    map.on('zoomend', (e) => {
      const b = boatRef.current
      if (e.originalEvent && modeRef.current === 'follow' && b) {
        map.easeTo({ center: [b.position.longitude, b.position.latitude], duration: 300 })
      }
    })
    mapRef.current = map
    applyZoomAround(map, modeRef.current)
    return () => {
      map.remove()
      mapRef.current = undefined
      markers.current = {}
      badgeMarkers.current = []
    }
  }, [])

  usePageScroll(mapRef, { inPage, full })

  // nautical/standard: a new base map, our layers are added again on style.load
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (shown.current === mapStyle) return
    shown.current = mapStyle
    map.setStyle(MAP_STYLES[mapStyle].style)
    for (const m of Object.values(markers.current)) m?.remove()
    markers.current = {}
    for (const m of badgeMarkers.current) m.remove()
    badgeMarkers.current = []
  }, [mapStyle])

  // the whole route under the replay's line
  useEffect(() => {
    const source = mapRef.current?.getSource('ghost') as GeoJSONSource | undefined
    source?.setData(lineFeature(ghost))
  }, [ghost, ready])

  // the way still ahead
  useEffect(() => {
    const source = mapRef.current?.getSource('ahead') as GeoJSONSource | undefined
    source?.setData(lineFeature(ahead?.line))
  }, [ahead?.line, ready])

  // stretches under engine
  useEffect(() => {
    const source = mapRef.current?.getSource('motoring') as GeoJSONSource | undefined
    source?.setData(lineFeature(motoring))
  }, [motoring, ready])

  // the route by level (0.18)
  useEffect(() => {
    const source = mapRef.current?.getSource('levels') as GeoJSONSource | undefined
    source?.setData(levelCollection(levels))
  }, [levels, ready])

  // where the route is tight or too shallow (0.33)
  useEffect(() => {
    const source = mapRef.current?.getSource('shoals') as GeoJSONSource | undefined
    source?.setData(shoalCollection(shoals))
  }, [shoals, ready])

  // the mouse along the route by level, or a tap on it (2026-12-18): within a few pixels of the line, so it is easy
  // to stay on; null only when the mouse leaves the line, so a moment shown otherwise (a tapped alert) stays while
  // the mouse is elsewhere
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    let on = false
    const leave = (e?: MapMouseEvent) => {
      // onto a marker or badge over the map (the canvas' mouseout): still on the map, not off the line
      const to = e?.originalEvent?.relatedTarget
      if (!on || (to instanceof Node && map.getContainer().contains(to))) return
      on = false
      map.getCanvas().style.cursor = ''
      onLineAtRef.current?.(null)
    }
    const at = (e: MapMouseEvent) => {
      // once on the line, it takes twice as far to leave it: no flicker at the edge
      if (!onLineAtRef.current || !onHoverLine(map, e.point.x, e.point.y, !!levelsRef.current.features[0]?.properties.ahead, on ? 2 : 1)) return false
      on = true
      map.getCanvas().style.cursor = 'crosshair'
      // the reach in metres there (0.20: which pass of a track that crosses itself is meant)
      const perPixel = (40_075_016.686 * Math.cos((e.lngLat.lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom())
      const reach = (window.matchMedia?.('(pointer: coarse)').matches ? 2 : 1) * 2 * LINE_REACH * perPixel
      onLineAtRef.current({ longitude: e.lngLat.lng, latitude: e.lngLat.lat, reach })
      return true
    }
    const move = (e: MapMouseEvent) => {
      if (!at(e)) leave()
    }
    map.on('mousemove', move)
    map.on('click', at)
    map.on('mouseout', leave)
    return () => {
      map.off('mousemove', move)
      map.off('click', at)
      map.off('mouseout', leave)
    }
  }, [ready])

  // an alert's stretch (2026-12-17)
  useEffect(() => {
    const source = mapRef.current?.getSource('marked') as GeoJSONSource | undefined
    source?.setData(markedCollection(marked))
  }, [marked, ready])

  // tracks selected in a list (0.29)
  const anyPicked = !!picked?.length
  useEffect(() => {
    const source = mapRef.current?.getSource('picked') as GeoJSONSource | undefined
    source?.setData(markedCollection(picked))
  }, [picked, ready])

  // a trip's track pointed at in the list (0.21): its band and line, the others faded
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    ;(map.getSource('focus') as GeoJSONSource | undefined)?.setData(lineFeature(focus))
    for (const [layer, opacity] of FADED_LAYERS) {
      if (map.getLayer(layer)) map.setPaintProperty(layer, 'line-opacity', focus || anyPicked ? opacity * FADED : opacity)
    }
  }, [focus, anyPicked, ready, mapStyle])

  // the topic's badges along a route (0.18): few (at most 12), made anew when they change
  useEffect(() => {
    const map = mapRef.current
    for (const m of badgeMarkers.current) m.remove()
    badgeMarkers.current = []
    if (!map || !ready || !badges) return
    badgeMarkers.current = badges.map((b) => new Marker({ element: markerElement(b, badges[0]!.ts), anchor: 'center' }).setLngLat([b.position.longitude, b.position.latitude]).addTo(map))
    badgeSides.current = new Map()
    layoutBadges(map, badgeMarkers.current, badges, badgeSides.current, true, markers.current, boatDirectionRef.current, boatTsRef.current)
    relayout()
  }, [badges, ready, mapStyle])

  // the markers' badges again once the map has drawn (2026-12-18): after it moved or changed size, and once the line
  // is on the screen (the side's test asks the drawn line)
  useEffect(() => {
    const map = mapRef.current
    if (!map || !ready) return
    const again = () => {
      layoutBadges(map, badgeMarkers.current, badgesRef.current, badgeSides.current, true, markers.current, boatDirectionRef.current, boatTsRef.current)
      relayout()
    }
    map.on('idle', again)
    return () => {
      map.off('idle', again)
    }
  }, [ready])

  // track line
  useEffect(() => {
    const source = mapRef.current?.getSource('track') as GeoJSONSource | undefined
    source?.setData(lineFeature(track))
  }, [track, ready])

  // pins and boat
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const place = (key: 'start' | 'end' | 'boat' | 'home' | 'destination' | 'waypoint' | 'expected' | 'wind', position: Position | null | undefined, make: () => HTMLElement, rotation = 0) => {
      const existing = markers.current[key]
      if (!position) {
        existing?.remove()
        delete markers.current[key]
        return
      }
      const lngLat: [number, number] = [position.longitude, position.latitude]
      if (existing) {
        existing.setLngLat(lngLat).setRotation(rotation)
      } else {
        markers.current[key] = new Marker({
          element: make(),
          rotation,
          rotationAlignment: 'map',
          // the outlined boat's badge never turned with it; `layoutBadges` puts it beside the boat (`setOffset`)
          anchor: key === 'boat' || key === 'waypoint' || key === 'expected' || key === 'wind' ? 'center' : 'bottom',
        })
          .setLngLat(lngLat)
          .addTo(map)
      }
    }
    place('start', start, () => pinElement('start'))
    place('end', end, () => pinElement('end'))
    place('home', home, () => {
      const el = pinElement('start')
      stylePin(el, 'start', true)
      el.setAttribute('aria-label', t('track.homeHarbourMeta'))
      return el
    })
    place('waypoint', waypoint, waypointElement)
    place('destination', ahead?.position, destinationElement)
    const destinationEl = markers.current.destination?.getElement()
    if (destinationEl) {
      destinationEl.style.setProperty('--pin', ahead?.home ? 'var(--pin-home)' : 'var(--pin-end)')
      destinationEl.classList.toggle('map-pin-home', ahead?.home ?? false)
    }
    const startEl = markers.current.start?.getElement()
    if (startEl) stylePin(startEl, 'start', startHome)
    const endEl = markers.current.end?.getElement()
    if (endEl) stylePin(endEl, 'end', endHome)
    const direction = boat?.direction
    place('boat', boat?.position, () => boatElement(), direction == null ? 0 : (direction * 180) / Math.PI)
    markers.current.boat?.getElement().classList.toggle('no-direction', direction == null)
    const expectedDirection = expected?.direction
    place('expected', expected?.position, () => boatElement(true), expectedDirection == null ? 0 : (expectedDirection * 180) / Math.PI)
    markers.current.expected?.getElement().classList.toggle('no-direction', expectedDirection == null)
    const badge = expected?.badge
    place('wind', badge ? expected!.position : null, windElement)
    const windEl = markers.current.wind?.getElement()
    if (windEl && badge) {
      const at = expected?.when
      const when = at ? markerWhen(at.ts, at.along, at.firstTs) : null
      fillBadge(windEl, badge, when)
      const alert = expected?.alert
      const said = alert ? `${badge.label}. ${t('map.inAlert', { alerts: alert.label })}` : badge.label
      windEl.setAttribute('aria-label', at ? `${formatWeekdayTime(at.ts)}${when?.distance ? ` · ${when.distance}` : ''}: ${said}` : said)
    }
    // the outlined boat's badge beside it, then the markers' badges around it (their sides off the line kept)
    layoutBadges(map, badgeMarkers.current, badges, badgeSides.current, false, markers.current, boatDirectionRef.current, boatTsRef.current)
    relayout()
  }, [start, end, startHome, endHome, home, boat, ahead, waypoint, expected, badges, ready, mapStyle])

  // a planned route's pins open the pop-up of the harbour at their end (0.22, owner's wish); the harbour's row in the
  // list does the same, so keyboard users have it there
  const wayItems = way?.items
  const onWayOpen = way?.onOpen
  useEffect(() => {
    if (!ready || !wayItems || !onWayOpen) return
    const undo: Array<() => void> = []
    for (const key of ['start', 'end', 'destination'] as const) {
      const el = markers.current[key]?.getElement()
      const item = wayItems.find((i) => i.pin === key)
      if (!el || !item) continue
      const open = (e: MouseEvent) => {
        e.stopPropagation()
        onWayOpen(item.id)
      }
      el.addEventListener('click', open)
      el.classList.add('map-pin-link')
      el.title = item.label
      undo.push(() => {
        el.removeEventListener('click', open)
        el.classList.remove('map-pin-link')
        el.removeAttribute('title')
      })
    }
    return () => undo.forEach((u) => u())
  }, [wayItems, onWayOpen, start, end, ahead?.position, ready, mapStyle])

  /** While following, scroll and pinch zoom around the centre (the boat) instead of the pointer. */
  function applyZoomAround(map: MapLibreMap, m: FollowMode) {
    const around = m === 'follow' ? 'center' : undefined
    if (controls) map.scrollZoom.enable(around ? { around } : undefined)
    else map.scrollZoom.disable()
    map.touchZoomRotate.enable(around ? { around } : undefined)
    map.touchZoomRotate.disableRotation()
  }

  function changeMode(event: FollowEvent) {
    const next = nextFollowMode(modeRef.current, event, !!boatRef.current)
    if (next === modeRef.current) return
    modeRef.current = next
    setModeState(next)
    if (mapRef.current) applyZoomAround(mapRef.current, next)
  }

  const center = (animate: boolean) => {
    const map = mapRef.current
    if (!map || !boat) return
    if (instant && !animate) map.jumpTo({ center: [boat.position.longitude, boat.position.latitude] })
    else map.easeTo({ center: [boat.position.longitude, boat.position.latitude], duration: animate ? 600 : 0 })
  }

  // fit to the data
  const fit = (animate: boolean) => {
    const map = mapRef.current
    if (!map) return
    // a line being drawn: that alone, once there is one
    const drawn: number[][] = [...(edit?.points ?? []), ...(edit?.others ?? []).flat(), ...(edit?.fitDraft ? (edit.draft ?? []).flat() : [])]
    const points = drawn.length > 1 ? [...drawn] : [...pointsOf(track), ...(view ? pointsOf(view) : pointsOf(ghost))]
    if (boat && drawn.length < 2) points.push([boat.position.longitude, boat.position.latitude])
    if (home && drawn.length < 2) points.push([home.longitude, home.latitude])
    if (ahead) points.push(...pointsOf(ahead.line), ...(ahead.position ? [[ahead.position.longitude, ahead.position.latitude]] : []))
    fitTo(points, maxZoom ?? 14, animate)
  }
  // clear of the buttons and the wind's panel
  const fitTo = (points: number[][], closest: number, animate: boolean) => {
    const map = mapRef.current
    const bounds = boundsOf(points)
    if (!map || !bounds) return
    const el = map.getContainer()
    const padding = Math.min(60, Math.round(Math.min(el.clientWidth, el.clientHeight) / 6))
    // the wind overlay's panel at the bottom left (0.21): the line's end shouldn't lie under it
    const panel = el.parentElement?.querySelector<HTMLElement>('.wind-panel')
    const bottom = panel ? Math.min(Math.round(el.clientHeight / 3), Math.max(padding, Math.round(el.getBoundingClientRect().bottom - panel.getBoundingClientRect().top) + 8)) : padding
    // the box of a way being worked out, at the bottom while its draft is shown (2026-12-31)
    const box = el.closest('.dash-map')?.querySelector<HTMLElement>('.map-working[data-draft]')
    const below = box ? Math.min(Math.round(el.clientHeight / 2), Math.max(bottom, Math.round(el.getBoundingClientRect().bottom - box.getBoundingClientRect().top) + 16)) : bottom
    // room for the buttons at the top left and a pin's height under them: on a low map "Show all" hid the destination
    const buttons = el.parentElement?.querySelector<HTMLElement>('.map-buttons')
    const top = buttons?.offsetHeight
      ? Math.min(Math.round(el.clientHeight / 3), Math.max(padding, Math.round(buttons.getBoundingClientRect().bottom - el.getBoundingClientRect().top) + PIN_HEIGHT))
      : padding
    map.fitBounds(bounds, { padding: { top, right: padding, left: padding, bottom: below }, maxZoom: closest, animate, duration: animate ? 600 : 0 })
  }
  // the wind overlay on or off, its panel loaded: "Show all" again, with or without room for the panel
  const showsWind = !!wind && !edit && windOn
  const windWas = useRef(showsWind)
  useEffect(() => {
    if (!ready) return
    let frame = 0
    const again = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => modeRef.current === 'fit' && fit(true))
    }
    if (windWas.current !== showsWind) again()
    windWas.current = showsWind
    const panel = showsWind ? container.current?.parentElement?.querySelector('.wind-panel') : null
    let height = panel?.clientHeight
    const observer = panel && typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => {
          if (panel.clientHeight === height) return
          height = panel.clientHeight
          again()
        })
      : undefined
    if (panel) observer?.observe(panel)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showsWind, ready])
  // an alert tapped: all of its stretches; as after a row of "On the way", the map stays there until "Show all"
  const looked = useRef(look)
  useEffect(() => {
    if (look === looked.current || !ready || !mapRef.current) return
    looked.current = look
    if (!look?.line.length) return
    scrollToMap(mapRef.current)
    changeMode('look')
    fitTo(look.line, LOOK_ZOOM, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [look, ready])
  // a route was suggested: all of it, wherever the map was (other changes of the line leave the map alone)
  const suggested = edit?.suggested ?? 0
  useEffect(() => {
    if (ready && suggested) fit(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, suggested])
  // so its draft, once: later ones are more exact, not elsewhere
  const drafted = !!edit?.fitDraft && !!edit.draft?.length
  useEffect(() => {
    if (ready && drafted) fit(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, drafted])
  // the map got bigger or smaller (full screen): keep showing what the mode shows
  const resized = () => {
    mapRef.current?.resize()
    if (editRef.current && !edit?.full) return
    if (modeRef.current === 'fit') fit(false)
    else if (modeRef.current === 'follow') center(false)
  }
  const hasData = !!(pointsOf(track).length || pointsOf(ghost).length || pointsOf(ahead?.line).length || pointsOf(view).length || edit?.points.length || boat || home)
  // the boat alone (mooring mode): "Follow boat" and "Show all" would do the same, so one button centres it
  const onlyBoat = !!boat && !pointsOf(track).length && !pointsOf(ghost).length && !home && !ahead
  const wasOnlyBoat = useRef(onlyBoat)
  useEffect(() => {
    const key = fitKey ?? 'default'
    if (!ready || !hasData) return
    const first = fitted.current === undefined
    const changed = fitted.current !== key
    fitted.current = key
    if (editRef.current && !first) return // the line is being drawn: the map stays where the user has it
    if (shipsRef.current && !first && !changed && wasOnlyBoat.current === onlyBoat && staysInView(mapRef.current!, boat, modeRef.current)) return
    // switching between the boat alone and a track (moored ↔ under way) is a new picture: back to "Show all"
    if (wasOnlyBoat.current !== onlyBoat) {
      wasOnlyBoat.current = onlyBoat
      if (modeRef.current !== 'fit') changeMode('showAll')
      if (!first) {
        fit(true)
        return
      }
    }
    if (first) fit(false)
    else if (instant) {
      if (modeRef.current === 'fit' && changed) fit(true)
      else if (modeRef.current === 'follow') center(false)
    } else if (modeRef.current === 'fit') fit(true)
    else if (modeRef.current === 'follow') center(true)
    // free: stays where the user put it, also when a new track starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hasData, onlyBoat, fitKey, track, boat, home, ahead])

  return (
    <div className={`boat-map ${className ?? ''}${full ? ' boat-map-full' : ''}${edit ? ' boat-map-edit' : ''}`} data-focus={focus ? 'track' : undefined}>
      <div ref={container} className="boat-map-canvas" role="region" aria-label={t('map.label')} />
      {hasData && controls ? (
        <div className="map-buttons">
          {boat && !onlyBoat ? (
            <button
              type="button"
              className="map-button"
              aria-pressed={mode === 'follow'}
              onClick={() => {
                changeMode('followButton')
                center(true)
              }}
            >
              <Icon name="target" size={16} />
              {t('map.follow')}
            </button>
          ) : null}
          <button
            type="button"
            className="map-button"
            aria-pressed={edit ? undefined : mode === 'fit'}
            onClick={() => {
              changeMode('showAll')
              fit(true)
            }}
          >
            <Icon name={onlyBoat ? 'target' : 'expand'} size={16} />
            {t(onlyBoat ? 'map.centreBoat' : 'map.showAll')}
          </button>
        </div>
      ) : null}
      {controls ? <FullscreenToggle full={full} fixed={!!edit?.full} onChange={(on) => setFull(on)} onResize={resized} /> : null}
      {controls && gauges && !edit ? <TidesToggle /> : null}
      {controls && wind && !edit ? <WindToggle /> : null}
      {controls && ships && !edit ? <ShipsToggle /> : null}
      {controls ? (
        <StyleMenu
          style={mapStyle}
          {...(edit
            ? {
                onChoose: (style: MapStyleKey) => {
                  setDrawMapStyle(style)
                  setDrawStyle(style)
                },
              }
            : {})}
        />
      ) : null}
      {wind && !edit && windOn && ready && mapRef.current ? <WindOverlay map={mapRef.current} boatId={wind.boatId} hours={wind.hours} at={wind.at} onHour={setWindHour} /> : null}
      {edit && ready && mapRef.current ? <LineEditor map={mapRef.current} {...edit} /> : null}
      {gauges && tidesOn && !edit && controls && ready && mapRef.current ? <TideGauges map={mapRef.current} {...gauges} pins={gaugePins} relayout={relayoutGauges} aside={way?.opened ?? (panel === 'current' ? panel : null)} onOpen={openPanel('gauge')} onPlaced={() => relayoutCurrents.current()} /> : null}
      {gauges && tidesOn && !edit && controls && ready && mapRef.current ? (
        <CurrentArrows map={mapRef.current} {...gauges} at={windHour ?? wind?.at ?? gauges.at ?? null} onLine={(r) => onLines(mapRef.current!, r)} relayout={relayoutCurrents} aside={way?.opened ?? (panel === 'gauge' ? panel : null)} onOpen={openPanel('current')} />
      ) : null}
      {ships && shipsOn && !edit && ready && mapRef.current ? <Ships map={mapRef.current} ships={ships} from={boat?.position ?? null} /> : null}
      {way && ready && mapRef.current ? <WayMarkers map={mapRef.current} aside={!!edit} onLook={() => changeMode('look')} {...way} /> : null}
      {seamarksShown && ready && mapRef.current ? <SeamarkBadges map={mapRef.current} exclude={wayPositions} /> : null}
      {seamarksShown && ready && mapRef.current ? <SeamarkStatus map={mapRef.current} /> : null}
      {seamarksShown && ready && mapRef.current ? <SeamarkPick map={mapRef.current} skip={(x, y) => shipAt(mapRef.current!, x, y) !== null || (!!onLineAtRef.current && onHoverLine(mapRef.current!, x, y, !!levelsRef.current.features[0]?.properties.ahead))} /> : null}
      {pick && !edit && controls && ready && mapRef.current ? (
        <PointPick
          map={mapRef.current}
          // the level line, the seamarks and the ships take their clicks themselves
          skip={(x, y) => shipAt(mapRef.current!, x, y) !== null || (!!onLineAtRef.current && onHoverLine(mapRef.current!, x, y, !!levelsRef.current.features[0]?.properties.ahead)) || (seamarksShown && seamarksAt(mapRef.current!, x, y, seamarkReach()).length > 0)}
          boatId={pick.boatId}
          from={pick.from ?? null}
          aside={gaugeOpen}
          {...(pick.setHome ? { setHome: true } : {})}
          onSail={pick.onSail}
        />
      ) : null}
    </div>
  )
}

/**
 * The map over the whole window (owner's wish, mainly for phones), by CSS rather than the Fullscreen API,
 * which iPhones don't offer for pages. Escape leaves it; the page behind doesn't scroll meanwhile.
 */
export function FullscreenToggle({ full, fixed = false, onChange, onResize }: { full: boolean; /** Full screen belongs to what is being done (drawing a route): no button, and Escape doesn't leave it. */ fixed?: boolean; onChange: (full: boolean) => void; onResize?: () => void }) {
  useEffect(() => {
    onResize?.()
    if (!full) return
    const root = document.documentElement
    root.classList.add('map-full')
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !fixed) onChange(false)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      root.classList.remove('map-full')
      window.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full, fixed])
  if (fixed) return null
  const label = t(full ? 'map.fullscreenExit' : 'map.fullscreen')
  return (
    <button type="button" className="map-button map-fullscreen-toggle" aria-pressed={full} aria-label={label} title={label} onClick={() => onChange(!full)}>
      <Icon name={full ? 'fullscreenExit' : 'fullscreen'} size={18} />
    </button>
  )
}

/** The wind overlay on or off, one press (owner's wish: not wanted all the time); remembered in this browser. */
export function WindToggle() {
  const on = useWindOverlay()
  return (
    <button
      type="button"
      className="map-button map-wind-toggle"
      aria-pressed={on}
      aria-label={t('map.wind')}
      title={t('map.windHint')}
      onClick={() => setWindOverlay(!on)}
    >
      <Icon name="wind" size={18} />
    </button>
  )
}

/** The ships around the boat on or off, one press; remembered in this browser. */
export function ShipsToggle() {
  const on = useMapShips()
  return (
    <button type="button" className="map-button map-ships-toggle" aria-pressed={on} aria-label={t('map.ships')} title={t('map.shipsHint')} onClick={() => setMapShips(!on)}>
      <Icon name="ship" size={18} />
    </button>
  )
}

/** The tide gauges and current arrows on or off, one press (owner's wish: they may cover seamarks); remembered in this browser. */
export function TidesToggle() {
  const on = useMapTides()
  return (
    <button
      type="button"
      className="map-button map-tides-toggle"
      aria-pressed={on}
      aria-label={t('map.tides')}
      title={t('map.tidesHint')}
      onClick={() => setMapTides(!on)}
    >
      <Icon name="waves" size={18} />
    </button>
  )
}

/** "Map" button with the map styles; the choice is remembered in this browser. */
export function StyleMenu({ style, onChoose = setMapStyle }: { style: MapStyleKey; onChoose?: (style: MapStyleKey) => void }) {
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
  return (
    <div className="map-style" ref={root}>
      <button
        type="button"
        className="map-button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        aria-label={`${t('map.style.label')}: ${t(MAP_STYLES[style].name)}`}
      >
        <Icon name="layers" size={16} />
        <span className="map-style-name">{t(MAP_STYLES[style].name)}</span>
      </button>
      {open ? (
        <div className="map-style-menu" id={id} role="group" aria-label={t('map.style.label')}>
          {MAP_STYLE_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              aria-pressed={key === style}
              onClick={() => {
                onChoose(key)
                setOpen(false)
              }}
            >
              <span className="map-style-option">{t(MAP_STYLES[key].name)}</span>
              <span className="map-style-hint">{t(MAP_STYLES[key].hint)}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
