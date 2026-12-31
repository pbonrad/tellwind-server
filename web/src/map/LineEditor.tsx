import { Marker, type GeoJSONSource, type Map as MapLibreMap, type MapMouseEvent, type MapTouchEvent } from 'maplibre-gl'
import { useEffect, useRef } from 'react'
import { iconElement } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { MAP_COLORS } from './mapStyle.ts'

type Point = [number, number]

export interface LineEditorOptions {
  points: Point[]
  selected: number | null
  /** Places the line's first and last point catch on (harbours other routes start or end at). */
  snapTo: Point[]
  onAppend: (at: Point) => void
  /** A point between `index` and the next. */
  onInsert: (index: number, at: Point) => void
  onMove: (index: number, to: Point) => void
  onSelect: (index: number | null) => void
  /** Moved with the arrow keys. */
  onNudge: (index: number, to: Point) => void
  onRemove: (index: number) => void
  /** The points a suggested route has to pass. */
  through?: number[]
  /** Those of them moved since the way there was worked out: paler. */
  moved?: number[]
  /** Finds the way through the selected point; left out where that cannot be asked for. */
  onThrough?: ((index: number) => void) | undefined
  /** Other suggested routes (0.33): grey under the line, a click takes one. */
  others?: Point[][]
  /** Counts the suggestions: with each the map shows all of the lines. */
  suggested?: number
  onOther?: (index: number) => void
  /** The way being worked out (owner, 2026-12-31): pale and dashed, to look at only; the line itself is faint meanwhile, unless only a part of it is worked out (no `fitDraft`). */
  draft?: Point[][]
  /** The map shows all of the draft once there is one. */
  fitDraft?: boolean
}

/** How near (px) a press must be to a point or an in-between dot; a finger covers more. */
const REACH = { mouse: 10, touch: 22 }
/** How near (px) an end must come to a place to catch on it. */
const SNAP = { mouse: 16, touch: 24 }
/** A press that moves less (px) is a click; as MapLibre's own for the mouse. */
const CLICK = { mouse: 3, touch: 8 }
/** Room (px) two points need between them for a dot. */
const DOT_ROOM = 56
/** Points closer than this (px) to one shown before are left out until the map is zoomed in: a white band otherwise. */
const APART = 14
/** The bin's centre beside the selected point (px), clear of a finger's reach around it, and the room it needs to the map's edge. */
const BIN = { x: 34, y: -34, edge: 58 }
/** "Route through here" is so much further out (px), beside the bin. */
const BESIDE_BIN = 46
/** The browser's click after a finger has dragged a point is none. */
const GHOST_CLICK_MS = 500

/** An arrow key moves the selected point this far (px), with Shift further. */
const NUDGE = { step: 4, far: 24 }
const ARROWS: Record<string, [x: number, y: number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

type Hit = { kind: 'point' | 'between'; index: number }
type By = 'mouse' | 'touch'

const SOURCES = ['edit-draft', 'edit-others', 'edit-snaps', 'edit-line', 'edit-points'] as const
const LAYERS = ['edit-draft-casing', 'edit-draft', 'edit-others-casing', 'edit-others', 'edit-snaps', 'edit-casing', 'edit-line', 'edit-between', 'edit-point'] as const

type Feature = { type: 'Feature'; properties: Record<string, unknown>; geometry: { type: 'Point'; coordinates: Point } | { type: 'LineString'; coordinates: Point[] } }
const collection = (features: Feature[]) => ({ type: 'FeatureCollection' as const, features })
const dot = (coordinates: Point, properties: Record<string, unknown> = {}): Feature => ({ type: 'Feature', properties, geometry: { type: 'Point', coordinates } })

/** The ring of a point to pass whose way is not worked out where it lies now (owner's decision 2026-12-25). */
const PALE = '#8db3da'

/** A route not chosen: grey on every map style. */
const OTHER = '#6b7780'

/** The line drawn while its new way is worked out. */
const FAINT = 0.12
const CASING = 0.85

/** From a place on the screen to a line (px). */
function pixelsTo(map: MapLibreMap, points: Point[], x: number, y: number): number {
  const px = points.map((p) => map.project(p))
  return Math.min(
    ...px.slice(1).map((b, i) => {
      const a = px[i]!
      const [dx, dy] = [b.x - a.x, b.y - a.y]
      const f = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)))
      return Math.hypot(x - a.x - f * dx, y - a.y - f * dy)
    }),
  )
}

/** Where the line is tight or too shallow (`BoatMap shoals`): over the line drawn, under its points. */
const SHOALS = ['shoal-casing', 'shoal-tight', 'shoal-shallow']

function addLayers(map: MapLibreMap): void {
  if (map.getSource('edit-line')) return
  for (const id of SOURCES) map.addSource(id, { type: 'geojson', data: collection([]) })
  const { track, casing, start, end } = MAP_COLORS
  const round = { 'line-cap': 'round', 'line-join': 'round' } as const
  map.addLayer({ id: 'edit-others-casing', type: 'line', source: 'edit-others', layout: round, paint: { 'line-color': casing, 'line-width': 7, 'line-opacity': 0.85 } })
  map.addLayer({ id: 'edit-others', type: 'line', source: 'edit-others', layout: round, paint: { 'line-color': OTHER, 'line-width': 4 } })
  map.addLayer({ id: 'edit-draft-casing', type: 'line', source: 'edit-draft', layout: round, paint: { 'line-color': casing, 'line-width': 5, 'line-opacity': 0.7 } })
  map.addLayer({ id: 'edit-draft', type: 'line', source: 'edit-draft', layout: { 'line-join': 'round' }, paint: { 'line-color': track, 'line-width': 2.5, 'line-opacity': 0.75, 'line-dasharray': [2.5, 2] } })
  map.addLayer({ id: 'edit-snaps', type: 'circle', source: 'edit-snaps', paint: { 'circle-radius': 9, 'circle-opacity': 0, 'circle-stroke-width': 2, 'circle-stroke-color': track, 'circle-stroke-opacity': 0.7 } })
  map.addLayer({ id: 'edit-casing', type: 'line', source: 'edit-line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': casing, 'line-width': 7, 'line-opacity': CASING } })
  map.addLayer({ id: 'edit-line', type: 'line', source: 'edit-line', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': track, 'line-width': 3.5 } })
  map.addLayer({
    id: 'edit-between',
    type: 'circle',
    source: 'edit-points',
    filter: ['==', ['get', 'kind'], 'between'],
    paint: { 'circle-radius': 4.5, 'circle-color': casing, 'circle-stroke-width': 1.5, 'circle-stroke-color': track, 'circle-opacity': 0.9 },
  })
  map.addLayer({
    id: 'edit-point',
    type: 'circle',
    source: 'edit-points',
    filter: ['==', ['get', 'kind'], 'point'],
    paint: {
      'circle-radius': ['case', ['get', 'selected'], 10, ['get', 'through'], 7, ['==', ['get', 'end'], ''], 6.5, 8],
      // the ends in the colours of the pins they become
      // one to pass is a ring
      'circle-color': ['case', ['get', 'through'], casing, ['match', ['get', 'end'], 'start', start, 'end', end, track]],
      'circle-stroke-width': ['case', ['any', ['get', 'selected'], ['get', 'through']], 4, 2],
      'circle-stroke-color': ['case', ['get', 'moved'], PALE, ['get', 'through'], track, casing],
    },
  })
  for (const id of SHOALS) if (map.getLayer(id)) map.moveLayer(id, 'edit-between')
}

/**
 * Drawing a line by hand (2026-12-24, owner's decisions): a click adds a point at the end, dragging a point moves it,
 * dragging or clicking the dot between two points adds one there, clicking a point selects it. The points are drawn by the map
 * (a route saved from a track has hundreds) and found by their distance on the screen. The page holds the line; while a
 * point is dragged it moves here only, and the page hears of it once it is let go: one step to undo.
 */
export function LineEditor({ map, ...options }: LineEditorOptions & { map: MapLibreMap }) {
  const latest = useRef(options)
  latest.current = options
  const draw = useRef<() => void>(() => {})

  useEffect(() => {
    let drag: { hit: Hit; by: By; from: { x: number; y: number }; at: Point | null } | null = null
    let draggedAt = -Infinity

    /** A button beside the selected point. */
    const button = (className: string, icon: 'trash' | 'through', act: (selected: number) => void) => {
      const element = document.createElement('button')
      element.type = 'button'
      element.className = `map-point-button ${className}`
      element.append(iconElement(icon, 18))
      element.addEventListener('click', () => {
        const { selected } = latest.current
        if (selected !== null) act(selected)
      })
      // its presses are not the map's: no new point under it, no panning
      for (const type of ['click', 'dblclick', 'mousedown', 'touchstart']) element.addEventListener(type, (e) => e.stopPropagation())
      return element
    }
    // the bin (owner's wish 2026-12-24: delete on the map, not in the panel), and "Route through here" (2026-12-25)
    const bin = button('map-point-bin', 'trash', (i) => latest.current.onRemove(i))
    const binMarker = new Marker({ element: bin })
    const ring = button('map-point-through', 'through', (i) => latest.current.onThrough?.(i))
    const ringMarker = new Marker({ element: ring })
    const placeButtons = (points: Point[], selected: number | null) => {
      const p = selected === null ? undefined : points[selected]
      if (!p || drag) {
        binMarker.remove()
        ringMarker.remove()
        return
      }
      const s = map.project(p)
      const { clientWidth } = map.getContainer()
      const between = selected! > 0 && selected! < points.length - 1 && !!latest.current.onThrough
      const side = s.x > clientWidth - BIN.edge - (between ? BESIDE_BIN : 0) ? -1 : 1
      const y = s.y < BIN.edge ? -BIN.y : BIN.y
      // MapLibre keeps an aria-label that is set, and would name an unnamed marker itself
      bin.setAttribute('aria-label', t('editor.removeNumber', { number: String(selected! + 1) }))
      bin.title = t('editor.remove')
      binMarker.setOffset([side * BIN.x, y]).setLngLat(p).addTo(map)
      if (!between) return void ringMarker.remove()
      ring.setAttribute('aria-label', t('editor.throughNumber', { number: String(selected! + 1) }))
      ring.title = t('editor.through')
      ringMarker.setOffset([side * (BIN.x + BESIDE_BIN), y]).setLngLat(p).addTo(map)
    }

    /** The line as it looks now, with the point under the finger. */
    const current = (): { points: Point[]; selected: number | null } => {
      const { points, selected } = latest.current
      if (!drag?.at) return { points, selected }
      const { kind, index } = drag.hit
      if (kind === 'point') return { points: points.map((p, i) => (i === index ? drag!.at! : p)), selected: index }
      return { points: [...points.slice(0, index + 1), drag.at, ...points.slice(index + 1)], selected: index + 1 }
    }

    const between = (points: Point[]): Array<{ index: number; at: Point }> => {
      const px = points.map((p) => map.project(p))
      return points.slice(1).flatMap((b, index) => {
        if (Math.hypot(px[index + 1]!.x - px[index]!.x, px[index + 1]!.y - px[index]!.y) < DOT_ROOM) return []
        const middle = map.unproject([(px[index]!.x + px[index + 1]!.x) / 2, (px[index]!.y + px[index + 1]!.y) / 2])
        return b ? [{ index, at: [middle.lng, middle.lat] as Point }] : []
      })
    }

    /** The points to pass, as the line looks now. */
    const passed = (through = latest.current.through ?? []) => {
      // one being added moves those behind it on
      const added = drag?.at && drag.hit.kind === 'between' ? drag.hit.index : Infinity
      return new Set(through.map((i) => (i > added ? i + 1 : i)))
    }

    /** The points drawn and within reach at this zoom: the ends, those to pass and the selected one always. */
    const visible = (points: Point[], selected: number | null): number[] => {
      const out: number[] = []
      const fixed = passed()
      let before: { x: number; y: number } | null = null
      points.forEach((p, i) => {
        const s = map.project(p)
        const always = i === 0 || i === points.length - 1 || i === selected || fixed.has(i)
        if (!always && before && Math.hypot(s.x - before.x, s.y - before.y) < APART) return
        out.push(i)
        before = s
      })
      return out
    }

    draw.current = () => {
      if (!map.getSource('edit-line')) return
      const { points, selected } = current()
      placeButtons(points, selected)
      const fixed = passed()
      const pale = passed(latest.current.moved ?? [])
      if (drag?.at && drag.hit.kind === 'point' && fixed.has(drag.hit.index)) pale.add(drag.hit.index)
      const last = points.length - 1
      ;(map.getSource('edit-line') as GeoJSONSource).setData(collection(points.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: points } }] : []))
      ;(map.getSource('edit-points') as GeoJSONSource).setData(
        collection([
          ...(drag?.at ? [] : between(points).map((m) => dot(m.at, { kind: 'between' }))),
          ...visible(points, selected).map((i) => dot(points[i]!, { kind: 'point', selected: i === selected, through: fixed.has(i), moved: pale.has(i), end: i === 0 ? 'start' : i === last ? 'end' : '' })),
        ]),
      )
      ;(map.getSource('edit-others') as GeoJSONSource).setData(collection((latest.current.others ?? []).map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }))))
      const draft = latest.current.draft ?? []
      ;(map.getSource('edit-draft') as GeoJSONSource).setData(collection(draft.map((coordinates) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }))))
      const faint = draft.length > 0 && !!latest.current.fitDraft
      map.setPaintProperty('edit-line', 'line-opacity', faint ? FAINT : 1)
      map.setPaintProperty('edit-casing', 'line-opacity', faint ? FAINT : CASING)
      ;(map.getSource('edit-snaps') as GeoJSONSource).setData(collection(latest.current.snapTo.map((p) => dot(p))))
    }

    const show = () => {
      addLayers(map)
      draw.current()
    }

    const hitAt = (x: number, y: number, by: By): Hit | null => {
      const { points, selected } = latest.current
      let best: Hit | null = null
      let least = REACH[by]
      visible(points, selected).forEach((index) => {
        const s = map.project(points[index]!)
        // the selected one wins among points close together
        const d = Math.hypot(s.x - x, s.y - y) - (index === selected ? 4 : 0)
        if (d <= least) [best, least] = [{ kind: 'point', index }, d]
      })
      if (best) return best
      for (const m of between(points)) {
        const s = map.project(m.at)
        const d = Math.hypot(s.x - x, s.y - y)
        if (d <= least) [best, least] = [{ kind: 'between', index: m.index }, d]
      }
      return best
    }

    /** The other route pressed, unless the line itself is as near (they often share a part). */
    const otherAt = (x: number, y: number, by: By): number | null => {
      const { others = [], points } = latest.current
      if (!others.length) return null
      const away = others.map((o) => pixelsTo(map, o, x, y))
      const least = Math.min(...away)
      return least <= REACH[by] && least < pixelsTo(map, points, x, y) ? away.indexOf(least) : null
    }

    /** Where a point goes: an end on the place near it, if there is one. */
    const placed = (x: number, y: number, isEnd: boolean, by: By): Point => {
      const { lng, lat } = map.unproject([x, y])
      let [at, least]: [Point, number] = [[lng, lat], SNAP[by]]
      if (isEnd) {
        for (const p of latest.current.snapTo) {
          const s = map.project(p)
          const d = Math.hypot(s.x - x, s.y - y)
          if (d < least) [at, least] = [p, d]
        }
      }
      return at
    }

    const press = (e: MapMouseEvent | MapTouchEvent, by: By) => {
      if (drag) return stop() // a second finger: the map's zoom, not ours
      if ('points' in e && e.points.length > 1) return
      if (by === 'mouse' && (e.originalEvent as MouseEvent).button !== 0) return
      const hit = hitAt(e.point.x, e.point.y, by)
      if (!hit) return
      e.preventDefault() // the map stays put
      drag = { hit, by, from: { x: e.point.x, y: e.point.y }, at: null }
    }
    const move = (clientX: number, clientY: number) => {
      if (!drag) return
      const box = map.getCanvas().getBoundingClientRect()
      const [x, y] = [clientX - box.left, clientY - box.top]
      if (!drag.at && Math.hypot(x - drag.from.x, y - drag.from.y) <= CLICK[drag.by]) return
      const { hit, by } = drag
      const isEnd = hit.kind === 'point' && (hit.index === 0 || hit.index === latest.current.points.length - 1)
      drag.at = placed(x, y, isEnd, by)
      map.getCanvas().style.cursor = 'grabbing'
      draw.current()
    }
    const release = () => {
      const done = drag
      drag = null
      if (!done?.at) return
      if (done.by === 'touch') draggedAt = performance.now()
      if (done.hit.kind === 'point') latest.current.onMove(done.hit.index, done.at)
      else latest.current.onInsert(done.hit.index, done.at)
      map.getCanvas().style.cursor = ''
    }
    const stop = () => {
      drag = null
      map.getCanvas().style.cursor = ''
      draw.current()
    }

    const onMouseDown = (e: MapMouseEvent) => press(e, 'mouse')
    const onTouchStart = (e: MapTouchEvent) => press(e, 'touch')
    const onMouseMove = (e: MouseEvent) => move(e.clientX, e.clientY)
    const onTouchMove = (e: TouchEvent) => {
      const finger = e.touches[0]
      if (!drag || !finger) return
      e.preventDefault() // neither the page nor the browser's own gestures
      move(finger.clientX, finger.clientY)
    }
    let lastBy: By = 'mouse'
    const remember = (e: PointerEvent) => void (lastBy = e.pointerType === 'mouse' ? 'mouse' : 'touch')
    const onClick = (e: MapMouseEvent) => {
      if (performance.now() - draggedAt < GHOST_CLICK_MS) return
      const { points, selected, onSelect, onInsert, onAppend, onOther } = latest.current
      const hit = hitAt(e.point.x, e.point.y, lastBy)
      const other = hit ? null : otherAt(e.point.x, e.point.y, lastBy)
      if (hit?.kind === 'point') onSelect(hit.index === selected ? null : hit.index)
      else if (hit) onInsert(hit.index, between(points).find((m) => m.index === hit.index)!.at)
      else if (other !== null) onOther?.(other)
      else onAppend(placed(e.point.x, e.point.y, true, lastBy))
    }
    const onHover = (e: MapMouseEvent) => {
      if (!drag) map.getCanvas().style.cursor = hitAt(e.point.x, e.point.y, 'mouse') ? 'grab' : otherAt(e.point.x, e.point.y, 'mouse') !== null ? 'pointer' : 'crosshair'
    }

    // the selected point by keyboard: arrows move it, Delete removes it, Escape lets go of it (capture: before the map's own keys)
    const onKey = (e: KeyboardEvent) => {
      const { points, selected } = latest.current
      const p = selected === null ? undefined : points[selected]
      if (!p || selected === null || e.altKey || e.ctrlKey || e.metaKey || document.querySelector('dialog[open]')) return
      const arrow = ARROWS[e.key]
      if (arrow) {
        const by = e.shiftKey ? NUDGE.far : NUDGE.step
        const s = map.project(p)
        const { lng, lat } = map.unproject([s.x + arrow[0] * by, s.y + arrow[1] * by])
        latest.current.onNudge(selected, [lng, lat])
      } else if (e.key === 'Delete' || e.key === 'Backspace') latest.current.onRemove(selected)
      else if (e.key === 'Escape') latest.current.onSelect(null)
      else return
      e.preventDefault()
      e.stopPropagation()
    }

    // two quick points are not a zoom
    const zoomsOnDoubleClick = map.doubleClickZoom.isEnabled()
    map.doubleClickZoom.disable()
    show()
    map.on('style.load', show)
    map.on('moveend', draw.current)
    map.on('mousedown', onMouseDown)
    map.on('touchstart', onTouchStart)
    map.on('click', onClick)
    map.on('mousemove', onHover)
    const canvas = map.getCanvasContainer()
    canvas.addEventListener('pointerdown', remember, true)
    // on the window: the point follows and is let go also outside the map
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', release)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', release)
    window.addEventListener('touchcancel', stop)
    window.addEventListener('keydown', onKey, true)
    const drawNow = draw.current
    return () => {
      map.off('style.load', show)
      map.off('moveend', drawNow)
      map.off('mousedown', onMouseDown)
      map.off('touchstart', onTouchStart)
      map.off('click', onClick)
      map.off('mousemove', onHover)
      canvas.removeEventListener('pointerdown', remember, true)
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', release)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', release)
      window.removeEventListener('touchcancel', stop)
      window.removeEventListener('keydown', onKey, true)
      binMarker.remove()
      ringMarker.remove()
      if (!map.style) return // the whole map is gone
      if (zoomsOnDoubleClick) map.doubleClickZoom.enable()
      map.getCanvas().style.cursor = ''
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id)
      for (const id of SOURCES) if (map.getSource(id)) map.removeSource(id)
    }
  }, [map])

  const { points, selected, snapTo, others, through, moved, draft } = options
  const asks = !!options.onThrough
  useEffect(() => draw.current(), [points, selected, snapTo, others, through, moved, asks, draft])
  // one selected in the list may lie outside the map
  useEffect(() => {
    const p = selected === null ? undefined : latest.current.points[selected]
    if (p && !map.getBounds().contains(p)) map.easeTo({ center: p, duration: 300 })
  }, [map, selected])
  return null
}
