import { XMLParser } from 'fast-xml-parser'
import { unzipSync, strFromU8 } from 'fflate'
import { HttpError } from '../errors.ts'

/** A timed position read from a file; `record` only for Tellwind exports (the record as recorded). */
export interface ImportPoint {
  ts: number // ms since epoch
  lat: number
  lon: number
  /** Tellwind exports: the record as recorded (schemaVersion 2), imported as it is. */
  record?: { intervalSeconds: number; samples: number; values: Record<string, unknown> }
}

export const IMPORT_FORMATS = ['gpx', 'geojson', 'kml', 'kmz', 'csv', 'tellwind'] as const
export type ImportFormat = (typeof IMPORT_FORMATS)[number]

export interface Parsed {
  format: ImportFormat
  points: ImportPoint[]
  /** Points that had no usable time or position. */
  skipped: number
  /** The source had speed values (they are not used: speed and course are derived). */
  hadSpeed: boolean
}

export const unprocessable = (message: string) => new HttpError(422, 'unprocessable', message)

/** By file name, else by content. */
export function detectFormat(data: Buffer, fileName = ''): ImportFormat {
  const ext = fileName.toLowerCase().split('.').pop() ?? ''
  if (ext === 'gpx' || ext === 'kml' || ext === 'kmz' || ext === 'csv') return ext
  if (data[0] === 0x50 && data[1] === 0x4b) return 'kmz' // "PK": zip
  const head = data.subarray(0, 2000).toString('utf8').replace(/^﻿/, '').trimStart()
  if (head.startsWith('<')) {
    if (/<gpx[\s>]/i.test(head)) return 'gpx'
    if (/<kml[\s>]/i.test(head)) return 'kml'
    throw unprocessable('XML file that is neither GPX nor KML')
  }
  if (head.startsWith('{') || head.startsWith('[')) return /"format"\s*:\s*"tellwind-export"/.test(head) ? 'tellwind' : 'geojson'
  return 'csv'
}

// ---- time and coordinate helpers ------------------------------------------------------------------

/** ISO string, or a number/numeric string of epoch seconds or milliseconds. */
export function parseTime(v: unknown): number | undefined {
  if (typeof v === 'number' || (typeof v === 'string' && /^\d{9,13}(\.\d+)?$/.test(v.trim()))) {
    const n = Number(v)
    if (!Number.isFinite(n)) return undefined
    return n < 1e11 ? Math.round(n * 1000) : Math.round(n) // seconds vs ms
  }
  if (typeof v === 'string' && v.trim()) {
    const s = v.trim()
    // "2026-11-06 10:32:19" without a zone is read as UTC
    const iso = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s) ? `${s.replace(' ', 'T')}Z` : s
    const t = Date.parse(iso)
    return Number.isNaN(t) ? undefined : t
  }
  return undefined
}

export const toNum = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : undefined
}

export const LAT_KEYS = ['lat', 'latitude']
export const LON_KEYS = ['lon', 'lng', 'long', 'longitude']
const TIME_KEYS = ['fixtime', 'devicetime', 'tst', 'timestamp', 'time', 'recorded_at', 'recordedat', 'datetime', 'date', 'servertime']
const SPEED_KEYS = ['speed', 'velocity', 'vel']

/** First matching key (case-insensitive) of a plain object. */
export function pick(o: Record<string, unknown>, keys: string[]): unknown {
  const lower = new Map(Object.entries(o).map(([k, v]) => [k.toLowerCase(), v]))
  for (const k of keys) if (lower.has(k)) return lower.get(k)
  return undefined
}

function pointFromObject(o: Record<string, unknown>, coords?: [number, number]): ImportPoint | undefined {
  const lat = coords ? coords[1] : toNum(pick(o, LAT_KEYS))
  const lon = coords ? coords[0] : toNum(pick(o, LON_KEYS))
  const ts = parseTime(pick(o, TIME_KEYS))
  if (lat === undefined || lon === undefined || ts === undefined) return undefined
  return { ts, lat, lon }
}

// ---- GPX ------------------------------------------------------------------------------------------

export const xmlParser = () =>
  new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    isArray: (name) => ['trk', 'trkseg', 'trkpt', 'rte', 'rtept', 'Placemark', 'Folder', 'Document', 'Track', 'when', 'coord'].includes(name),
  })

function parseGpx(text: string): Parsed {
  const gpx = xmlParser().parse(text).gpx
  if (!gpx) throw unprocessable('not a GPX file')
  const raw: Array<Record<string, unknown>> = [
    ...((gpx.trk ?? []) as Array<{ trkseg?: Array<{ trkpt?: Array<Record<string, unknown>> }> }>).flatMap((t) =>
      (t.trkseg ?? []).flatMap((s) => s.trkpt ?? []),
    ),
    ...((gpx.rte ?? []) as Array<{ rtept?: Array<Record<string, unknown>> }>).flatMap((r) => r.rtept ?? []),
  ]
  const points: ImportPoint[] = []
  let skipped = 0
  let hadSpeed = false
  for (const p of raw) {
    const lat = toNum(p['@_lat'])
    const lon = toNum(p['@_lon'])
    const ts = parseTime(p['time'])
    if (p['speed'] !== undefined || JSON.stringify(p['extensions'] ?? '').includes('speed')) hadSpeed = true
    if (lat === undefined || lon === undefined || ts === undefined) skipped++
    else points.push({ ts, lat, lon })
  }
  return { format: 'gpx', points, skipped, hadSpeed }
}

// ---- KML / KMZ ------------------------------------------------------------------------------------

function parseKml(text: string, format: 'kml' | 'kmz'): Parsed {
  const kml = xmlParser().parse(text).kml
  if (!kml) throw unprocessable('not a KML file')
  const points: ImportPoint[] = []
  let skipped = 0
  let untimedLines = 0

  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach(visit)
    const o = node as Record<string, unknown>
    // gx:Track: parallel <when> and <gx:coord> lists
    for (const track of (o['Track'] as Array<Record<string, unknown>> | undefined) ?? []) {
      const whens = (track['when'] as unknown[] | undefined) ?? []
      const coords = (track['coord'] as unknown[] | undefined) ?? []
      whens.forEach((w, i) => {
        const [lon, lat] = String(coords[i] ?? '').trim().split(/\s+/).map(Number)
        const ts = parseTime(w)
        if (ts === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) skipped++
        else points.push({ ts, lat: lat!, lon: lon! })
      })
    }
    // Placemark with a Point and a TimeStamp
    for (const pm of (o['Placemark'] as Array<Record<string, unknown>> | undefined) ?? []) {
      const when = (pm['TimeStamp'] as { when?: unknown[] } | undefined)?.when?.[0]
      const point = pm['Point'] as { coordinates?: unknown } | undefined
      if (point && when !== undefined) {
        const [lon, lat] = String(point.coordinates ?? '').trim().split(',').map(Number)
        const ts = parseTime(when)
        if (ts === undefined || !Number.isFinite(lat) || !Number.isFinite(lon)) skipped++
        else points.push({ ts, lat: lat!, lon: lon! })
      }
      if (pm['LineString'] && !pm['Track']) untimedLines++
      visit(pm)
    }
    for (const key of ['Document', 'Folder', 'MultiGeometry']) if (o[key]) visit(o[key])
  }
  visit(kml)

  if (points.length === 0 && untimedLines > 0) {
    throw unprocessable(
      'This KML only has a line without times (e.g. Traccar\'s KML export), so no snapshots can be made from it. Export GPX instead.',
    )
  }
  return { format, points, skipped, hadSpeed: false }
}

/**
 * Largest .kml unpacked from an imported KMZ (a zip bomb must not fill the memory): no more than a plain
 * KML import may be (IMPORT_MAX_BYTES, 64 MiB), since the whole text goes through the XML parser (security
 * review X4: 256 MiB before could exhaust the heap).
 */
export const KMZ_MAX_KML_BYTES = 64 * 1024 * 1024

/** The text of the first .kml in a KMZ, at most `maxBytes` unpacked. */
export function unzipKml(data: Buffer, maxBytes = KMZ_MAX_KML_BYTES): string {
  let files: Record<string, Uint8Array>
  let tooLarge = false
  try {
    // only the first .kml is unpacked, and only up to the cap; fflate unpacks into a buffer of the
    // size the zip declares, so a file that lies about its size is cut off, not grown
    let picked = false
    files = unzipSync(new Uint8Array(data), {
      filter: (f) => {
        if (picked || !f.name.toLowerCase().endsWith('.kml')) return false
        picked = true
        if (f.originalSize > maxBytes) tooLarge = true
        return !tooLarge
      },
    })
  } catch {
    throw unprocessable('not a valid KMZ (zip) file')
  }
  if (tooLarge) throw unprocessable('the KML inside the KMZ is too large')
  const name = Object.keys(files)[0]
  if (!name) throw unprocessable('KMZ without a .kml file inside')
  return strFromU8(files[name]!)
}

// ---- GeoJSON and other JSON -----------------------------------------------------------------------

function parseJson(text: string): Parsed {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch {
    throw unprocessable('invalid JSON')
  }
  const points: ImportPoint[] = []
  let skipped = 0
  let hadSpeed = false
  const add = (p: ImportPoint | undefined) => (p ? points.push(p) : skipped++)

  const feature = (f: Record<string, unknown>) => {
    const props = (f['properties'] ?? {}) as Record<string, unknown>
    if (pick(props, SPEED_KEYS) !== undefined) hadSpeed = true
    const g = f['geometry'] as { type?: string; coordinates?: unknown } | null
    if (g?.type === 'Point') return add(pointFromObject(props, g.coordinates as [number, number]))
    if (g?.type === 'LineString' || g?.type === 'MultiLineString') {
      // times per coordinate, as written by togeojson & co.
      const lines = (g.type === 'LineString' ? [g.coordinates] : g.coordinates) as number[][][]
      const timesRaw =
        (props['coordTimes'] as unknown) ?? ((props['coordinateProperties'] as Record<string, unknown> | undefined)?.['times'] as unknown)
      const times = (g.type === 'LineString' ? [timesRaw] : timesRaw) as unknown[][] | undefined
      lines.forEach((line, i) =>
        line.forEach((c, j) => {
          const ts = parseTime(times?.[i]?.[j])
          if (ts === undefined) skipped++
          else points.push({ ts, lat: c[1]!, lon: c[0]! })
        }),
      )
      return
    }
    skipped++
  }

  const visit = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(visit)
    if (!v || typeof v !== 'object') return
    const o = v as Record<string, unknown>
    if (o['type'] === 'FeatureCollection') return visit(o['features'])
    if (o['type'] === 'Feature') return feature(o)
    // plain objects (OwnTracks-like: lat, lon, tst; older Dawarich exports; other loggers)
    if (pick(o, SPEED_KEYS) !== undefined) hadSpeed = true
    const p = pointFromObject(o)
    if (p) return points.push(p)
    for (const key of ['locations', 'points', 'data', 'positions']) if (Array.isArray(o[key])) return visit(o[key])
    skipped++
  }
  visit(doc)
  return { format: 'geojson', points, skipped, hadSpeed }
}

/** Tellwind's own export (versions 2 and 3): records with every recorded value, imported as they are. */
function parseTellwind(text: string): Parsed {
  const doc = JSON.parse(text) as {
    format?: string
    version?: number
    tracks?: Array<{ records?: Array<{ ts?: unknown; intervalSeconds?: unknown; samples?: unknown; values?: unknown }> }>
  }
  if (doc.format !== 'tellwind-export' || (doc.version !== 2 && doc.version !== 3)) {
    throw unprocessable(`unsupported Tellwind export version ${JSON.stringify(doc.version)} (versions 2 and 3 are supported)`)
  }
  const points: ImportPoint[] = []
  let skipped = 0
  const int = (v: unknown, min: number) => (typeof v === 'number' && Number.isInteger(v) && v >= min ? v : undefined)
  for (const t of doc.tracks ?? []) {
    for (const r of t.records ?? []) {
      const values = (r.values ?? {}) as Record<string, unknown>
      const pos = values['navigation.position'] as { latitude?: unknown; longitude?: unknown } | undefined
      const ts = typeof r.ts === 'string' ? parseTime(r.ts) : undefined
      const lat = toNum(pos?.latitude)
      const lon = toNum(pos?.longitude)
      const intervalSeconds = int(r.intervalSeconds, 1)
      const samples = int(r.samples, 0)
      if (ts === undefined || lat === undefined || lon === undefined || intervalSeconds === undefined || samples === undefined) skipped++
      else points.push({ ts, lat, lon, record: { intervalSeconds, samples, values } })
    }
  }
  return { format: 'tellwind', points, skipped, hadSpeed: false }
}

// ---- CSV ------------------------------------------------------------------------------------------

/** RFC 4180-ish: quoted fields, delimiter , ; or tab (taken from the header line). */
export function csvRows(text: string): string[][] {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? ''
  const delimiter = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0]!
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === delimiter) {
      row.push(field)
      field = ''
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += c
  }
  if (field !== '' || row.length) rows.push([...row, field])
  return rows.filter((r) => r.some((f) => f.trim() !== ''))
}

function parseCsv(text: string): Parsed {
  const [header, ...rows] = csvRows(text.replace(/^﻿/, ''))
  if (!header) throw unprocessable('empty CSV')
  const names = header.map((h) => h.trim().toLowerCase())
  const col = (keys: string[]) => keys.map((k) => names.indexOf(k)).find((i) => i >= 0) ?? -1
  const lat = col(LAT_KEYS)
  const lon = col(LON_KEYS)
  const time = col(TIME_KEYS)
  if (lat < 0 || lon < 0 || time < 0) {
    throw unprocessable('CSV needs columns for latitude, longitude and time (e.g. latitude, longitude, fixTime)')
  }
  const points: ImportPoint[] = []
  let skipped = 0
  for (const r of rows) {
    const p = pointFromObject({ lat: r[lat], lon: r[lon], time: r[time] })
    if (p) points.push(p)
    else skipped++
  }
  return { format: 'csv', points, skipped, hadSpeed: col(SPEED_KEYS) >= 0 }
}

/** Reads a GPS file. Throws 422 for files it cannot use. */
export function parseImport(data: Buffer, opts: { fileName?: string; format?: ImportFormat } = {}): Parsed {
  const format = opts.format ?? detectFormat(data, opts.fileName)
  if (format === 'kmz') return parseKml(unzipKml(data), 'kmz')
  const text = data.toString('utf8').replace(/^﻿/, '')
  switch (format) {
    case 'gpx':
      return parseGpx(text)
    case 'kml':
      return parseKml(text, 'kml')
    case 'csv':
      return parseCsv(text)
    case 'tellwind':
      return parseTellwind(text)
    case 'geojson': {
      const head = text.slice(0, 2000)
      return /"format"\s*:\s*"tellwind-export"/.test(head) ? parseTellwind(text) : parseJson(text)
    }
  }
}
