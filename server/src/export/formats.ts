import { avgOf, isCircular, isLinear, maxOf, meanOf, positionOf, SCHEMA_VERSION } from '../records.ts'
import type { Place } from '../tracks/geocode.ts'
import type { ExportData, ExportTrack } from './data.ts'

export const FORMATS = {
  gpx: { contentType: 'application/gpx+xml; charset=utf-8', extension: 'gpx' },
  csv: { contentType: 'text/csv; charset=utf-8', extension: 'csv' },
  txt: { contentType: 'text/plain; charset=utf-8', extension: 'txt' },
  json: { contentType: 'application/json; charset=utf-8', extension: 'json' },
} as const
export type Format = keyof typeof FORMATS

const KNOT = 1852 / 3600
const DEG = 180 / Math.PI

const orUndefined = (v: number | null) => (v === null ? undefined : v)
/** Linear average / circular mean / linear max of a recorded value (schemaVersion 2). */
const avg = (v: unknown) => orUndefined(avgOf(v))
const mean = (v: unknown) => orUndefined(meanOf(v))
const peak = (v: unknown) => orUndefined(maxOf(v))
const position = (values: Record<string, unknown>) => {
  const p = positionOf(values['navigation.position'])
  return p ? { lat: p.latitude, lon: p.longitude } : undefined
}
/** "Kiel (DE)", or the position when no place name is known (no geocoding key, open sea). */
function placeName(end: ExportTrack['start']): string {
  return end.place ? `${end.place.name} (${end.place.country})` : formatPosition(end.position.latitude, end.position.longitude)
}

function trackTitle(t: ExportTrack): string {
  return `${placeName(t.start)} → ${placeName(t.end)}, ${t.start.ts.slice(0, 10)}`
}

// ---- GPX 1.1 -------------------------------------------------------------------------------------

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

/**
 * GPX 1.1: one <trk> per track, one point per record (the fix at the end of its interval); the
 * interval's average speed (m/s) and mean course (degrees true) in Garmin's TrackPointExtension v2,
 * which most apps read.
 */
export function toGpx(d: ExportData): string {
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Tellwind" xmlns="http://www.topografix.com/GPX/1/1"' +
      ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"' +
      ' xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v2"' +
      ' xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd' +
      ' http://www.garmin.com/xmlschemas/TrackPointExtension/v2 http://www.garmin.com/xmlschemas/TrackPointExtensionv2.xsd">',
    '  <metadata>',
    `    <name>${xml(d.trip?.title ?? d.boat.name ?? 'Tellwind export')}</name>`,
    ...(d.trip?.description ? [`    <desc>${xml(d.trip.description)}</desc>`] : []),
    `    <time>${d.exportedAt.toISOString()}</time>`,
    '  </metadata>',
  ]
  for (const t of d.tracks) {
    out.push('  <trk>', `    <name>${xml(trackTitle(t))}</name>`)
    const summary = `${(t.distance / 1852).toFixed(1)} nm in ${duration(t.durationSeconds)}`
    out.push(`    <desc>${xml(t.description ? `${summary}\n\n${t.description}` : summary)}</desc>`, '    <trkseg>')
    for (const r of t.records) {
      const p = r.positionOutlier ? undefined : position(r.values) // GPS glitches stay out
      if (!p) continue
      const sog = avg(r.values['navigation.speedOverGround'])
      const cog = mean(r.values['navigation.courseOverGroundTrue'])
      out.push(`      <trkpt lat="${p.lat}" lon="${p.lon}">`, `        <time>${r.ts.toISOString()}</time>`)
      if (sog !== undefined || cog !== undefined) {
        out.push('        <extensions><gpxtpx:TrackPointExtension>')
        if (sog !== undefined) out.push(`          <gpxtpx:speed>${sog}</gpxtpx:speed>`)
        if (cog !== undefined) out.push(`          <gpxtpx:course>${round(cog * DEG, 1)}</gpxtpx:course>`)
        out.push('        </gpxtpx:TrackPointExtension></extensions>')
      }
      out.push('      </trkpt>')
    }
    out.push('    </trkseg>', '  </trk>')
  }
  out.push('</gpx>', '')
  return out.join('\n')
}

// ---- CSV (RFC 4180) --------------------------------------------------------------------------------

const csvField = (v: unknown): string => {
  if (v === null || v === undefined) return ''
  const s = String(v)
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const LINEAR_PARTS = ['avg', 'min', 'max', 'n'] as const
const CIRCULAR_PARTS = ['mean', 'spread', 'n'] as const

/**
 * One row per record (interval): track id, ISO time of the interval's end (UTC), interval_seconds,
 * samples, latitude, longitude (the fix at the end), position_outlier (a GPS glitch; kept so it can
 * be inspected), then per recorded Signal K path (sorted) its parts: `<path>.avg/.min/.max/.n` for
 * linear values, `<path>.mean/.spread/.n` for angles. Raw SI units as recorded; empty = no value.
 */
export function toCsv(d: ExportData): string {
  const shapes = new Map<string, readonly string[]>()
  for (const t of d.tracks) {
    for (const r of t.records) {
      for (const [k, v] of Object.entries(r.values)) {
        if (k === 'navigation.position' || shapes.has(k)) continue
        if (isLinear(v)) shapes.set(k, LINEAR_PARTS)
        else if (isCircular(v)) shapes.set(k, CIRCULAR_PARTS)
      }
    }
  }
  const columns = [...shapes.keys()].sort().flatMap((path) => shapes.get(path)!.map((part) => ({ path, part })))
  const header = ['track_id', 'timestamp', 'interval_seconds', 'samples', 'latitude', 'longitude', 'position_outlier']
  const lines = [[...header, ...columns.map((c) => `${c.path}.${c.part}`)].map(csvField).join(',')]
  for (const t of d.tracks) {
    for (const r of t.records) {
      const p = position(r.values)
      const values = columns.map(({ path, part }) => {
        const v = r.values[path] as Record<string, unknown> | null | undefined
        const x = v && typeof v === 'object' ? v[part] : undefined
        return typeof x === 'number' ? x : undefined
      })
      lines.push([t.id, r.ts.toISOString(), r.intervalSeconds, r.samples, p?.lat, p?.lon, r.positionOutlier, ...values].map(csvField).join(','))
    }
  }
  return lines.join('\r\n') + '\r\n'
}

// ---- TXT logbook -------------------------------------------------------------------------------------

function round(v: number, digits: number): number {
  return Number(v.toFixed(digits))
}

function duration(seconds: number): string {
  const m = Math.round(seconds / 60)
  return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`
}

/** 54°19.398'N 010°08.364'E */
export function formatPosition(lat: number, lon: number): string {
  const part = (v: number, width: number, pos: string, neg: string) => {
    const a = Math.abs(v)
    let d = Math.floor(a)
    let m = round((a - d) * 60, 3)
    if (m >= 60) {
      d += 1
      m = 0
    }
    return `${String(d).padStart(width, '0')}°${m.toFixed(3).padStart(6, '0')}'${v < 0 ? neg : pos}`
  }
  return `${part(lat, 2, 'N', 'S')} ${part(lon, 3, 'E', 'W')}`
}

const LOG_EVERY_MS = 30 * 60_000

/**
 * A readable logbook in nautical units: per track the summary, then a log line every 30 minutes
 * (and at departure and arrival) with the interval's averages, the true wind's gusts (max) and
 * mean direction. Times in the given IANA time zone.
 */
export function toTxt(d: ExportData, timeZone = 'UTC'): string {
  const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
  const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const when = (iso: string | Date) => {
    const t = typeof iso === 'string' ? new Date(iso) : iso
    return `${dateFmt.format(t)} ${timeFmt.format(t)}`
  }
  const kn = (v: number | undefined) => (v === undefined ? '' : `${(v / KNOT).toFixed(1)} kn`)
  const deg = (v: number | undefined) => (v === undefined ? '' : `${String(Math.round((((v * DEG) % 360) + 360) % 360)).padStart(3, '0')}°`)

  const out = [
    `Tellwind logbook – ${d.boat.name ?? d.boat.signalkId ?? `boat ${d.boat.id}`}`,
    ...(d.trip ? [`Trip: ${d.trip.title}`, ...(d.trip.description ? [d.trip.description] : [])] : []),
    `Exported ${when(d.exportedAt)} (${timeZone})`,
    '',
  ]
  const total = d.tracks.reduce((s, t) => s + t.distance, 0)
  out.push(`${d.tracks.length} track(s), ${(total / 1852).toFixed(1)} nm in total`, '')

  d.tracks.forEach((t, i) => {
    out.push(
      `Track ${i + 1} · ${when(t.start.ts).slice(0, 10)}`,
      `  From      ${placeName(t.start)}, ${when(t.start.ts)}`,
      `  To        ${placeName(t.end)}, ${when(t.end.ts)}`,
      `  Distance  ${(t.distance / 1852).toFixed(1)} nm · ${duration(t.durationSeconds)} · avg ${kn(t.avgSpeed)}` +
        (t.maxSpeed !== null ? ` · max ${kn(t.maxSpeed)}` : ''),
      ...(t.description ? ['', ...t.description.split('\n').map((line) => `  ${line}`.trimEnd())] : []),
      '',
      `  ${'Time'.padEnd(16)} ${'Position'.padEnd(26)} ${'SOG'.padStart(8)} ${'COG'.padStart(5)}  ${'Wind (true)'.padEnd(22)} Depth`,
    )
    let lastLogged = -Infinity
    t.records.forEach((r, j) => {
      const last = j === t.records.length - 1
      if (r.ts.getTime() - lastLogged < LOG_EVERY_MS && !last) return
      const p = r.positionOutlier ? undefined : position(r.values)
      if (!p) return
      lastLogged = r.ts.getTime()
      const v = r.values
      const tws = avg(v['environment.wind.speedTrue'])
      const gust = peak(v['environment.wind.speedTrue'])
      const twd = mean(v['environment.wind.directionTrue'])
      const gusts = gust !== undefined && tws !== undefined && gust / KNOT - tws / KNOT >= 1 ? ` G${(gust / KNOT).toFixed(0)}` : ''
      const wind = tws !== undefined ? `${(tws / KNOT).toFixed(0)} kn${gusts} ${deg(twd)}`.trim() : ''
      // like the web app: below surface, else below transducer, else below keel
      const depth =
        avg(v['environment.depth.belowSurface']) ?? avg(v['environment.depth.belowTransducer']) ?? avg(v['environment.depth.belowKeel'])
      const sog = avg(v['navigation.speedOverGround'])
      // course over ground is noise while (nearly) stopped
      const cog = sog !== undefined && sog < 0.2 * KNOT ? undefined : mean(v['navigation.courseOverGroundTrue'])
      out.push(
        `  ${when(r.ts).padEnd(16)} ${formatPosition(p.lat, p.lon).padEnd(26)} ${kn(sog).padStart(8)} ` +
          `${deg(cog).padStart(5)}  ${wind.padEnd(22)} ${depth !== undefined ? `${depth.toFixed(1)} m` : ''}`.trimEnd(),
      )
    })
    out.push('')
  })
  return out.join('\n')
}

// ---- Tellwind JSON -----------------------------------------------------------------------------------

/**
 * Tellwind's own format, version 2: tracks with every record as uploaded (schemaVersion 2 interval
 * summaries, raw SI units). Importable again (round trip / moving servers).
 */
export function toJson(d: ExportData): string {
  return JSON.stringify(
    {
      format: 'tellwind-export',
      version: 2,
      exportedAt: d.exportedAt.toISOString(),
      boat: { name: d.boat.name, signalkId: d.boat.signalkId },
      trip: d.trip
        ? { title: d.trip.title, description: d.trip.description, start: d.trip.start_ts.toISOString(), end: d.trip.end_ts.toISOString() }
        : null,
      tracks: d.tracks.map(({ records, geometry: _geometry, ...t }) => ({
        ...t,
        schemaVersion: SCHEMA_VERSION,
        records: records.map((r) => ({
          ts: r.ts.toISOString(),
          intervalSeconds: r.intervalSeconds,
          samples: r.samples,
          values: r.values,
          ...(r.positionOutlier ? { positionOutlier: true } : {}),
        })),
      })),
    },
    null,
    2,
  )
}

/** ASCII file name, e.g. tellwind-blue-haven-2026-06-01.gpx or tellwind-kieler-woche.gpx */
export function exportFileName(d: ExportData, format: Format): string {
  const slug = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
  const first = d.tracks[0]?.start.ts.slice(0, 10)
  const last = d.tracks.at(-1)?.start.ts.slice(0, 10)
  const what = d.trip ? slug(d.trip.title) || 'trip' : first === last ? first : `${first}_${last}`
  return ['tellwind', slug(d.boat.name ?? '') || 'boat', what].filter(Boolean).join('-') + `.${FORMATS[format].extension}`
}
