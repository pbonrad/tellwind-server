import type { LineString } from '../api/schema.gen.ts'

const W = 120
const H = 80
const PAD = 8

/**
 * Scales a track's [lon, lat] points into a W × H box, keeping its shape: longitudes are
 * shrunk by cos(latitude) like on a map, and the track is centred.
 */
export function outlinePoints(coordinates: number[][]): Array<[number, number]> {
  const pts = coordinates.filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]))
  if (!pts.length) return []
  const midLat = pts.reduce((s, c) => s + c[1]!, 0) / pts.length
  const k = Math.cos((midLat * Math.PI) / 180)
  const xs = pts.map((c) => c[0]! * k)
  const ys = pts.map((c) => -c[1]!) // north up
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const w = maxX - minX
  const h = maxY - minY
  // a due north (or east) track has no width (height): scale by the other side only
  const sx = w > 0 ? (W - 2 * PAD) / w : Infinity
  const sy = h > 0 ? (H - 2 * PAD) / h : Infinity
  const scale = Number.isFinite(Math.min(sx, sy)) ? Math.min(sx, sy) : 0
  const ox = (W - w * scale) / 2
  const oy = (H - h * scale) / 2
  return xs.map((x, i) => [Number((ox + (x - minX) * scale).toFixed(1)), Number((oy + (ys[i]! - minY) * scale).toFixed(1))])
}

/** A track's shape on a plain tile, with start (and, once ended, end) dot. No map tiles. */
export function TrackOutline({ geometry, ended }: { geometry: LineString; ended: boolean }) {
  const pts = outlinePoints(geometry.coordinates)
  const first = pts[0]
  const last = pts[pts.length - 1]
  return (
    <svg className="track-outline" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      {pts.length > 1 ? <polyline points={pts.map((p) => p.join(',')).join(' ')} /> : null}
      {first ? <circle className="outline-start" cx={first[0]} cy={first[1]} r="3.5" /> : null}
      {last && ended && pts.length > 1 ? <circle className="outline-end" cx={last[0]} cy={last[1]} r="3.5" /> : null}
    </svg>
  )
}
