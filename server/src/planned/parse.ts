import { LONGEST_LINE_M, tooLong } from '../geo/line.ts'
import { csvRows, detectFormat, LAT_KEYS, LON_KEYS, parseTime, toNum, unprocessable, unzipKml, xmlParser } from '../import/parse.ts'

/** A planned route as read from a file: a line, no times and no name (it is named by its ends, like a track). */
export interface ParsedRoute {
  /** The app that made the file (GPX `creator`). */
  creator: string | null
  /** creator + the route's own `<time>`: stays the same when the route is edited in Navionics; null without. */
  externalKey: string | null
  /** [lon, lat] */
  coordinates: Array<[number, number]>
}

export const MAX_ROUTES_PER_FILE = 100
export const MAX_POINTS_PER_ROUTE = 20_000
const MAX_TEXT = 200

type Raw = { coordinates: Array<[unknown, unknown]>; time?: unknown }

const text = (v: unknown): string | null => {
  const s = typeof v === 'string' ? v.trim().slice(0, MAX_TEXT) : ''
  return s === '' ? null : s
}

/** Valid positions only, without repeated ones. */
export function clean(raw: Raw['coordinates']): ParsedRoute['coordinates'] {
  const out: ParsedRoute['coordinates'] = []
  for (const [x, y] of raw) {
    const lon = toNum(x)
    const lat = toNum(y)
    if (lon === undefined || lat === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue
    const last = out[out.length - 1]
    if (last && last[0] === lon && last[1] === lat) continue
    out.push([lon, lat])
  }
  return out
}

type XmlPoint = Record<string, unknown>
const xmlPoint = (p: XmlPoint): [unknown, unknown] => [p['@_lon'], p['@_lat']]

/** `<rte>` elements; a file without any (some tools write routes as tracks): its `<trk>` elements, segments joined. */
function readGpx(source: string): { creator: string | null; routes: Raw[] } {
  const gpx = xmlParser().parse(source).gpx
  if (!gpx) throw unprocessable('not a GPX file')
  const rte = (gpx.rte ?? []) as Array<{ time?: unknown; rtept?: XmlPoint[] }>
  const trk = (gpx.trk ?? []) as Array<{ trkseg?: Array<{ trkpt?: XmlPoint[] }> }>
  const routes: Raw[] = rte.map((r) => ({ time: r.time, coordinates: (r.rtept ?? []).map(xmlPoint) }))
  return {
    creator: text(gpx['@_creator']),
    routes: routes.length ? routes : trk.map((t) => ({ coordinates: (t.trkseg ?? []).flatMap((s) => (s.trkpt ?? []).map(xmlPoint)) })),
  }
}

const list = (v: unknown): unknown[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v])

/** Every LineString and gx:Track. */
function readKml(source: string): Raw[] {
  const kml = xmlParser().parse(source).kml
  if (!kml) throw unprocessable('not a KML file')
  const routes: Raw[] = []
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    const o = node as Record<string, unknown>
    for (const line of list(o['LineString'])) {
      const coords = String((line as { coordinates?: unknown }).coordinates ?? '').trim().split(/\s+/)
      routes.push({ coordinates: coords.map((c) => c.split(',').slice(0, 2) as [string, string]) })
    }
    for (const track of list(o['Track'])) {
      const coords = list((track as { coord?: unknown }).coord)
      routes.push({ coordinates: coords.map((c) => String(c).trim().split(/\s+/).slice(0, 2) as [string, string]) })
    }
    for (const key of ['Placemark', 'Document', 'Folder', 'MultiGeometry', 'MultiTrack']) for (const child of list(o[key])) visit(child)
  }
  visit(kml)
  return routes
}

/** LineStrings of GeoJSON; each line of a MultiLineString is a route of its own. */
function readGeoJson(source: string): Raw[] {
  let doc: unknown
  try {
    doc = JSON.parse(source)
  } catch {
    throw unprocessable('invalid JSON')
  }
  const routes: Raw[] = []
  const line = (coords: unknown) =>
    routes.push({ coordinates: list(coords).map((c) => (Array.isArray(c) ? [c[0], c[1]] : [undefined, undefined])) })
  const visit = (v: unknown): void => {
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (o['type'] === 'FeatureCollection') for (const f of list(o['features'])) visit(f)
    else if (o['type'] === 'Feature') visit(o['geometry'])
    else if (o['type'] === 'LineString') line(o['coordinates'])
    else if (o['type'] === 'MultiLineString') for (const l of list(o['coordinates'])) line(l)
  }
  visit(doc)
  return routes
}

/** One route: the rows in order. */
function readCsv(source: string): Raw[] {
  const [header, ...rows] = csvRows(source)
  const names = (header ?? []).map((h) => h.trim().toLowerCase())
  const col = (keys: string[]) => keys.map((k) => names.indexOf(k)).find((i) => i >= 0) ?? -1
  const lat = col(LAT_KEYS)
  const lon = col(LON_KEYS)
  if (lat < 0 || lon < 0) throw unprocessable('This is not a route file Tellwind can read (GPX, KML, KMZ, GeoJSON, or CSV with latitude and longitude)')
  return [{ coordinates: rows.map((r) => [r[lon], r[lat]]) }]
}

/**
 * Largest .kml unpacked from a route KMZ: route files are at most ROUTE_MAX_BYTES (10 MiB) as they come,
 * and anyone with a routes key may send one (security review X4), so far less than an import's cap.
 */
export const ROUTE_KMZ_MAX_KML_BYTES = 40 * 1024 * 1024

/**
 * Reads the routes of a file made for planning (Navionics and other apps): unlike an import of GPS data
 * (import/parse.ts) the points need no times. The format is told by the content, never by a file name.
 * Throws 422 for files without a usable route.
 */
export function parseRoutes(data: Buffer): ParsedRoute[] {
  const format = detectFormat(data)
  const source = format === 'kmz' ? unzipKml(data, ROUTE_KMZ_MAX_KML_BYTES) : data.toString('utf8').replace(/^﻿/, '')
  let creator: string | null = null
  let raw: Raw[]
  try {
    if (format === 'gpx') ({ creator, routes: raw } = readGpx(source))
    else if (format === 'kml' || format === 'kmz') raw = readKml(source)
    else if (format === 'csv') raw = readCsv(source)
    else if (format === 'geojson') raw = readGeoJson(source)
    else throw unprocessable('This is a Tellwind export of tracks: open a track and save it as a route instead')
  } catch (err) {
    if ((err as { status?: number }).status === 422) throw err
    throw unprocessable('The file is damaged or not a route file') // the XML reader's own errors
  }

  const routes: ParsedRoute[] = []
  const lines = new Set<string>()
  for (const r of raw) {
    const coordinates = clean(r.coordinates)
    if (coordinates.length < 2) continue
    if (coordinates.length > MAX_POINTS_PER_ROUTE) throw unprocessable(`A route has more than ${MAX_POINTS_PER_ROUTE} points`)
    if (tooLong(coordinates)) throw unprocessable(`A route is longer than ${LONGEST_LINE_M / 1000} km`)
    const line = JSON.stringify(coordinates)
    if (lines.has(line)) continue // the same route twice in a file
    lines.add(line)
    const time = creator ? parseTime(r.time) : undefined
    routes.push({ creator, externalKey: time === undefined ? null : `${creator} ${new Date(time).toISOString()}`, coordinates })
  }
  if (!routes.length) throw unprocessable('No route found in the file')
  if (routes.length > MAX_ROUTES_PER_FILE) throw unprocessable(`The file has more than ${MAX_ROUTES_PER_FILE} routes`)
  // a tool that stamps every route with the time of the export: that time identifies none of them
  const count = new Map<string, number>()
  for (const r of routes) if (r.externalKey) count.set(r.externalKey, (count.get(r.externalKey) ?? 0) + 1)
  return routes.map((r) => (r.externalKey && count.get(r.externalKey)! > 1 ? { ...r, externalKey: null } : r))
}
