import type { Map as MapLibreMap, GeoJSONSource } from 'maplibre-gl'
import { useEffect, useState, type RefObject } from 'react'
import { pointsOf, type Lines } from '../map/geometry.ts'
import { MAP_COLORS, MAP_STYLES, type MapStyleDef } from '../map/mapStyle.ts'

export type { Lines }

/**
 * Map thumbnails for the track list. One hidden MapLibre map (the "standard" style, the line
 * only) draws them one after another into pictures; a live map per card would run out of WebGL
 * contexts (the one track under way gets a live map instead: TrackThumb, LiveTrackMap). Pictures are kept in IndexedDB, keyed by track id with a signature of what was
 * drawn (line, style, size): a track whose line changes (late data, merge, rebuild) is drawn
 * again, so no picture goes stale. Without WebGL, or when tiles fail, cards keep the outline.
 */

/** Drawn at the largest size a card shows (CSS px); smaller cards scale it down. */
export const THUMB_WIDTH = 128
export const THUMB_HEIGHT = 88
/** Bump to redraw every stored thumbnail (look changed). */
const VERSION = 2
const PADDING = 16
const TIMEOUT_MS = 15_000

const DB_NAME = 'tellwind-thumbnails'
const STORE = 'thumbnails'

interface Stored {
  sig: string
  blob: Blob
}

/** FNV-1a over the coordinates: cheap and stable, enough to notice a changed line. */
function hash(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}

const pixelRatio = () => Math.min(2, Math.max(1, Math.round(globalThis.devicePixelRatio || 1)))

/** The style's URL, or its name when it is built in code. */
const styleId = (style: MapStyleDef['style']) => (typeof style === 'string' ? style : (style.name ?? 'inline'))

export function thumbnailSignature(lines: Lines): string {
  return [VERSION, styleId(MAP_STYLES.standard.style), `${THUMB_WIDTH}x${THUMB_HEIGHT}@${pixelRatio()}`, hash(JSON.stringify(lines.coordinates))].join('|')
}

/** Whether this browser can draw maps (WebGL); without it the outline stays. */
export function canDrawThumbnails(): boolean {
  if (typeof document === 'undefined' || typeof WebGLRenderingContext === 'undefined') return false
  try {
    const c = document.createElement('canvas')
    return Boolean(c.getContext('webgl2') ?? c.getContext('webgl'))
  } catch {
    return false
  }
}

// ---- storage (IndexedDB; without it, thumbnails live for the page's lifetime only) ----

let dbPromise: Promise<IDBDatabase | undefined> | undefined

function db(): Promise<IDBDatabase | undefined> {
  dbPromise ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') return resolve(undefined)
    try {
      const req = indexedDB.open(DB_NAME, 1)
      req.onupgradeneeded = () => req.result.createObjectStore(STORE)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(undefined)
      req.onblocked = () => resolve(undefined)
    } catch {
      resolve(undefined) // private mode in some browsers
    }
  })
  return dbPromise
}

async function load(key: string): Promise<Stored | undefined> {
  const d = await db()
  if (!d) return undefined
  return new Promise((resolve) => {
    try {
      const req = d.transaction(STORE).objectStore(STORE).get(key)
      req.onsuccess = () => resolve(req.result as Stored | undefined)
      req.onerror = () => resolve(undefined)
    } catch {
      resolve(undefined)
    }
  })
}

async function save(key: string, value: Stored): Promise<void> {
  const d = await db()
  if (!d) return
  try {
    d.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key)
  } catch {
    // quota or private mode: drawn again next time
  }
}

// ---- drawing: one hidden map, one picture at a time ----

let mapPromise: Promise<MapLibreMap> | undefined
let queue: Promise<unknown> = Promise.resolve()

/**
 * A small map in the thumbnails' look: the standard style without labels, road shields or icons
 * (clutter at this size), and the track line on top. Resolves once the style has loaded.
 * Used by the hidden map that draws the pictures and by the live map of a track under way.
 */
export async function createThumbnailMap(
  container: HTMLElement,
  options: { preserveDrawingBuffer?: boolean } = {},
): Promise<MapLibreMap> {
  const { Map, setWorkerUrl } = await import('maplibre-gl')
  const { default: workerUrl } = await import('maplibre-gl/dist/maplibre-gl-worker.mjs?url')
  setWorkerUrl(workerUrl)
  const map = new Map({
    container,
    style: MAP_STYLES.standard.style,
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    pixelRatio: pixelRatio(),
    canvasContextAttributes: { preserveDrawingBuffer: options.preserveDrawingBuffer ?? false, antialias: true },
    center: [10, 54],
    zoom: 2,
  })
  map.on('error', () => {}) // tile errors: a missing tile is no reason to fail loudly
  try {
    await new Promise<void>((resolve, reject) => {
      map.once('load', () => resolve())
      setTimeout(() => reject(new Error('map style did not load')), TIMEOUT_MS)
    })
  } catch (e) {
    map.remove()
    throw e
  }
  for (const layer of map.getStyle().layers) {
    if (layer.type === 'symbol') map.setLayoutProperty(layer.id, 'visibility', 'none')
  }
  map.addSource('track', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
  map.addLayer({
    id: 'track-casing',
    type: 'line',
    source: 'track',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': MAP_COLORS.casing, 'line-width': 5, 'line-opacity': 0.9 },
  })
  map.addLayer({
    id: 'track-line',
    type: 'line',
    source: 'track',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': MAP_COLORS.track, 'line-width': 2.5 },
  })
  return map
}

/** Puts the line on a thumbnail map and frames it. */
export function showLine(map: MapLibreMap, lines: Lines): void {
  ;(map.getSource('track') as GeoJSONSource).setData({ type: 'Feature', properties: {}, geometry: lines })
  const points = pointsOf(lines)
  if (points.length) map.fitBounds(bounds(points), { padding: PADDING, animate: false, maxZoom: 14 })
}

async function hiddenMap(): Promise<MapLibreMap> {
  mapPromise ??= (async () => {
    const container = document.createElement('div')
    container.setAttribute('aria-hidden', 'true')
    Object.assign(container.style, {
      position: 'fixed',
      left: '-10000px',
      top: '0',
      width: `${THUMB_WIDTH}px`,
      height: `${THUMB_HEIGHT}px`,
      pointerEvents: 'none',
    })
    document.body.append(container)
    try {
      return await createThumbnailMap(container, { preserveDrawingBuffer: true })
    } catch (e) {
      container.remove()
      throw e
    }
  })()
  mapPromise.catch(() => {
    mapPromise = undefined // try again later (e.g. offline at first)
  })
  return mapPromise
}

function bounds(coordinates: number[][]): [number, number, number, number] {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const [x, y] of coordinates) {
    if (x === undefined || y === undefined) continue
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }
  return [minX, minY, maxX, maxY]
}

async function draw(lines: Lines): Promise<Blob> {
  const map = await hiddenMap()
  showLine(map, lines)
  let failed = false
  const onError = () => (failed = true)
  map.on('error', onError)
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('map tiles did not load')), TIMEOUT_MS)
      map.once('idle', () => {
        clearTimeout(timer)
        resolve()
      })
      map.triggerRepaint()
    })
  } finally {
    map.off('error', onError)
  }
  if (failed) throw new Error('map tiles failed') // keep the outline; drawn again on a later visit
  return new Promise((resolve, reject) =>
    map.getCanvas().toBlob((b) => (b ? resolve(b) : reject(new Error('no picture'))), 'image/webp', 0.85),
  )
}

/** Draws after the pictures already queued; `stillWanted` is asked right before drawing. */
function enqueue(lines: Lines, stillWanted: () => boolean): Promise<Blob | undefined> {
  const job = queue.then(() => (stillWanted() ? draw(lines) : undefined))
  queue = job.catch(() => undefined)
  return job
}

// ---- the hook ----

/** Pictures already shown on this page, so a remount doesn't read IndexedDB again. */
const urls = new Map<string, string>()

/**
 * A map thumbnail of a finished track as an object URL, once it is in view and drawn (or
 * stored); undefined until then and when it can't be drawn.
 */
export function useThumbnail(
  /** Where the picture is stored: a track id, or `trip-<id>`. */
  cacheKey: string,
  lines: Lines | null,
  enabled: boolean,
  target: RefObject<Element | null>,
): string | undefined {
  const sig = enabled && lines ? thumbnailSignature(lines) : ''
  const [url, setUrl] = useState<string | undefined>(() => urls.get(`${cacheKey}|${sig}`))
  useEffect(() => {
    if (!sig || !lines || pointsOf(lines).length < 2) return
    const key = `${cacheKey}|${sig}`
    const known = urls.get(key)
    if (known) {
      setUrl(known)
      return
    }
    setUrl(undefined)
    let active = true
    const show = (blob: Blob) => {
      const u = URL.createObjectURL(blob)
      urls.set(key, u)
      if (active) setUrl(u)
    }
    const start = async () => {
      const stored = await load(cacheKey)
      if (!active) return
      if (stored?.sig === sig) return show(stored.blob)
      if (!canDrawThumbnails()) return
      const blob = await enqueue(lines, () => active).catch(() => undefined)
      if (!blob) return
      void save(cacheKey, { sig, blob })
      show(blob)
    }
    // only once the card comes near the screen
    const el = target.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      void start()
      return () => {
        active = false
      }
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect()
          void start()
        }
      },
      { rootMargin: '300px' },
    )
    io.observe(el)
    return () => {
      active = false
      io.disconnect()
    }
    // the lines are covered by sig
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, sig, target])
  return url
}
