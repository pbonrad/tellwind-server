import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { perDegree } from '../geo/line.ts'
import type { Tile } from '../geo/tiles.ts'
import { lateralsIn } from './channels.ts'

type Place = [number, number]

/**
 * The rows of buoys for pleasure craft beside a fairway (0.38, owner, 2026-12-28), as on the Buiten-IJ, the Randmeren and in the Delta: red-white ones outside the fairway's red buoys,
 * green-white ones outside its green ones. OpenStreetMap has them as CEVNI's `danger_right` and `danger_left`: whatever they stand for, one passes them on the fairway's side.
 * Three of four are only out from April to September; that counts all year here (a route is planned in winter for the summer).
 */
export interface SportRows {
  /** Red, then green. */
  sides: {
    /** From each buoy for pleasure craft to the next. */
    sport: [Place, Place][]
    /** From each of the fairway's own marks to the next. */
    main: [Place, Place][]
    /** All of this colour. */
    marks: Place[]
  }[]
}

/** From one to the next of a row at most (m). */
const NEXT_M = { sport: 1000, main: 1300 }

/** The buoys for pleasure craft in these tiles. */
export function sportBuoysIn(tiles: Tile[], zoom: number): { side: 'port' | 'starboard'; place: Place }[] {
  const found = new Map<string, { side: 'port' | 'starboard'; place: Place }>()
  for (const t of tiles) {
    if (!t.data) continue
    try {
      const layer = new VectorTile(new PbfReader(t.data)).layers.seamark
      for (let i = 0; layer && i < layer.length; i++) {
        const f = layer.feature(i)
        const p = f.properties
        if (f.type !== 1 || (p['seamark:type'] ?? p.type) !== 'buoy_lateral') continue
        const category = p['seamark:buoy_lateral:category'] ?? p.category
        const side = category === 'danger_right' ? 'port' : category === 'danger_left' ? 'starboard' : null
        if (!side) continue
        const { geometry } = f.toGeoJSON(t.x, t.y, zoom)
        if (geometry.type !== 'Point') continue
        const place = geometry.coordinates as Place
        found.set(place.map((v) => v.toFixed(5)).join(), { side, place })
      }
    } catch {
      // a tile that cannot be read says nothing
    }
  }
  return [...found.values()]
}

export function sportRowsIn(tiles: Tile[], zoom: number): SportRows {
  const sport = sportBuoysIn(tiles, zoom)
  if (!sport.length) return { sides: [] }
  const main = lateralsIn(tiles, zoom)
  return {
    sides: (['port', 'starboard'] as const).map((side) => {
      const [own, others] = [sport, main].map((all) => all.filter((m) => m.side === side).map((m) => m.place)) as [Place[], Place[]]
      return { sport: roundCorners(rowOf(own, NEXT_M.sport), NEXT_M.sport), main: rowOf(others, NEXT_M.main), marks: [...own, ...others] }
    }),
  }
}

/** Neighbours in a row: from each mark the nearest one, and the nearest one the other way; both have to agree. */
export function rowOf(marks: Place[], most: number): [Place, Place][] {
  const [latM, lonM] = perDegree(marks[0]?.[1] ?? 0)
  const next = marks.map((m) => {
    const near = marks
      .map((o, k) => ({ k, x: (o[0] - m[0]) * lonM, y: (o[1] - m[1]) * latM }))
      .filter((o) => (o.x || o.y) && Math.hypot(o.x, o.y) <= most)
      .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))
    const first = near[0]
    const back = first && near.find((o) => o.x * first.x + o.y * first.y < 0)
    return [first, back].flatMap((o) => (o ? [o.k] : []))
  })
  return marks.flatMap((m, i) => next[i]!.filter((k) => k > i && next[k]!.includes(i)).map((k): [Place, Place] => [m, marks[k]!]))
}

/** Rows whose ends stand near each other are one that turns a corner there, often at a cardinal mark: the one off Trintelhaven goes on to the dam (owner, 2026-12-28). */
export function roundCorners(pairs: [Place, Place][], most: number): [Place, Place][] {
  const beside = new Map<Place, Place[]>()
  for (const [a, b] of pairs) for (const [p, q] of [[a, b], [b, a]] as const) beside.set(p, [...(beside.get(p) ?? []), q])
  const rowWith = (from: Place) => {
    const row = new Set([from])
    for (const p of row) for (const q of beside.get(p)!) row.add(q)
    return row
  }
  const ends = [...beside].filter(([, next]) => next.length === 1).map(([p]) => ({ p, row: rowWith(p) }))
  const nearest = ends.map(({ p, row }) => {
    const [latM, lonM] = perDegree(p[1])
    const off = (q: Place) => Math.hypot((q[0] - p[0]) * lonM, (q[1] - p[1]) * latM)
    return ends.filter((o) => !row.has(o.p) && off(o.p) <= most).sort((x, y) => off(x.p) - off(y.p))[0]?.p
  })
  return [...pairs, ...ends.flatMap(({ p }, i): [Place, Place][] => {
    const k = ends.findIndex((o) => o.p === nearest[i])
    return k > i && nearest[k] === p ? [[p, ends[k]!.p]] : []
  })]
}
