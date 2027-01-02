import { VectorTile } from '@mapbox/vector-tile'
import { PbfReader } from 'pbf'
import { distances, nearestOn, perDegree } from '../geo/line.ts'
import type { Tile } from '../geo/tiles.ts'
import { landIn } from './land.ts'
import { SEAMAP_ZOOM } from './tiles.ts'

/**
 * Marked channels (release 0.33, owner's decision 2026-12-24): where red and green lateral marks lead through water that a
 * coarse depth survey shows as too shallow, because the channel is narrower than its cells (off Marstal: 45 m between
 * the buoys, cells of 115 m). From the marks in the Seamap tiles (OpenStreetMap); port and starboard are those of the direction
 * of buoyage, so it holds in both IALA regions.
 * Both rows of marks are followed step by step from pairs of a port and a starboard mark; the line runs midway and keeps
 * clear of each mark. Marks on one side only make no channel: a guessed one would be worse than none. Says nothing about depth.
 */
export interface Channel {
  /** Midway between the marks, in the direction of buoyage, [lon, lat]. */
  line: [number, number][]
  /** From the line to the marks (m), for each of its legs. */
  half: number[]
  /** Where it leads on to at either end, if not by its first and last leg. */
  ends?: { from: [number, number]; to: [number, number]; half: number }[]
  /** For each of its legs the two marks of a colour beside it. */
  sides?: [Lateral, Lateral][]
  /** Its marks, and how far a line has to keep from each (m). */
  marks: { place: [number, number]; clear: number }[]
}

/** The two marks of a pair are at most this far apart (m). */
const WIDEST_M = 300
/** From one mark of a row to the next (m). */
const NEXT_M = 700
/** A row bends less than this from mark to mark. */
const BEND_COS = Math.cos((75 * Math.PI) / 180)
/** The line keeps this far from every mark, or half the channel's width where that is less (m). */
const CLEAR_M = 25
/** Straight on past the first and last pair, unless there is land: to turn right between two marks passes one of them closely (m). */
const PAST_M = 60
const LAND_STEP_M = 10

interface P {
  x: number
  y: number
}
interface Pair {
  port: number
  starboard: number
}

const sub = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y })
const dot = (a: P, b: P) => a.x * b.x + a.y * b.y
const cross = (a: P, b: P) => a.x * b.y - a.y * b.x
const size = (a: P) => Math.hypot(a.x, a.y)
const cosBetween = (a: P, b: P) => dot(a, b) / (size(a) * size(b) || 1)
const middle = (a: P, b: P): P => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** The categories of a lateral mark: at sea by the direction of buoyage, on rivers (CEVNI) by the bank, right is red. */
const SIDES: Record<string, 'port' | 'starboard'> = {
  port: 'port',
  preferred_channel_starboard: 'port',
  waterway_right: 'port',
  channel_right: 'port',
  harbour_right: 'port',
  starboard: 'starboard',
  preferred_channel_port: 'starboard',
  waterway_left: 'starboard',
  channel_left: 'starboard',
  harbour_left: 'starboard',
}
const RIVER = /^(waterway|channel|harbour)_/

/** The side a lateral mark is on in the direction of buoyage; a preferred channel's mark counts for that channel. A river's mark painted for the other side says nothing; one without a category goes by its colour. */
function sideOf(p: Record<string, unknown>): 'port' | 'starboard' | null {
  const type = p['seamark:type'] ?? p.type
  if (type !== 'buoy_lateral' && type !== 'beacon_lateral') return null
  const category = p[`seamark:${type}:category`] ?? p[`${type}:category`] ?? p.category
  const colours = String(p[`seamark:${type}:colour`] ?? p.color ?? '').split(/[;_]/)
  const [red, green] = [colours.includes('red'), colours.includes('green')]
  const painted = red === green ? null : red ? 'port' : 'starboard'
  if (!category) return painted
  const side = SIDES[String(category)] ?? null
  // a category against both paint and shape is a slip of the map's: a cone is to starboard and a can to port all over the world, whatever the colours
  const shape = String(p[`seamark:${type}:shape`] ?? p.shape ?? '')
  const formed = shape === 'conical' ? 'starboard' : shape === 'can' ? 'port' : null
  if ((category === 'port' || category === 'starboard') && painted && formed === painted && painted !== side) return painted
  // where two channels part a mark has both colours: one of a single colour is a plain one
  if (String(category).startsWith('preferred_') && painted && (formed ?? painted) === painted) return painted
  return RIVER.test(String(category)) && painted && painted !== side ? null : side
}

type Side = 'port' | 'starboard' | 'north' | 'east' | 'south' | 'west'

/** The side of a cardinal mark that is safe. */
function cardinalOf(p: Record<string, unknown>): 'north' | 'east' | 'south' | 'west' | null {
  const type = p['seamark:type'] ?? p.type
  if (type !== 'buoy_cardinal' && type !== 'beacon_cardinal') return null
  const category = p[`seamark:${type}:category`] ?? p[`${type}:category`] ?? p.category
  return category === 'north' || category === 'east' || category === 'south' || category === 'west' ? category : null
}

export interface Cardinal {
  /** Where the safe water is from the mark; the danger lies on the other side. */
  safe: 'north' | 'east' | 'south' | 'west'
  place: [number, number]
}

/** The cardinal marks in these tiles; those at zoom 11 (seamap/waterways.ts) show them too. */
export function cardinalsIn(tiles: Tile[], zoom = SEAMAP_ZOOM): Cardinal[] {
  const marks = marksIn(tiles, zoom)
  return (['north', 'east', 'south', 'west'] as const).flatMap((safe) => marks[safe].map((place) => ({ safe, place })))
}

/** The red and green marks in these tiles. */
export function lateralsIn(tiles: Tile[], zoom = SEAMAP_ZOOM): Lateral[] {
  const found = { port: new Map<string, Lateral>(), starboard: new Map<string, Lateral>() }
  for (const { type, p, place } of seamarks(tiles, zoom)) {
    const side = sideOf(p)
    if (!side) continue
    const category = String(p[`seamark:${type}:category`] ?? p[`${type}:category`] ?? p.category)
    const at = category.startsWith('harbour_') ? 'harbour' : category.startsWith('preferred_') && /red.*green|green.*red/.test(String(p[`seamark:${type}:colour`] ?? p.color ?? 'red green')) ? 'junction' : null
    const name = p.name ?? p['seamark:name'], series = seriesOf(name), names = namesOf(name)
    found[side].set(keyOf(place), { side, place, ...(at && { at }), ...(series && { series }), ...(names.length && { names }), ...(/\d[a-z]?\s*\D+\s*\d/i.test(String(p.name ?? p['seamark:name'] ?? '')) && { joint: true }) })
  }
  return [...found.port.values(), ...found.starboard.values()]
}

export interface Lateral {
  side: 'port' | 'starboard'
  place: [number, number]
  /** At a harbour's entrance; where two channels part, for the other one a mark of the other side. */
  at?: 'harbour' | 'junction'
  /** Of two fairways, by its name. */
  joint?: true
  /** Which fairway it belongs to and where it stands there, by its name (owner, 2027-01-02). */
  series?: Series
  /** All the fairways it names: "LD 8/G 2" stands where G leaves LD. */
  names?: Series[]
}

export interface Series {
  /** The letters all of a fairway's marks share, none where they have numbers only. */
  of: string
  /** Counts up along the fairway. */
  number: number
}

/** "BO 12" is number 12 of the Boontjes, "D1" number 1 of the Dovetief, "13a" follows 13. Nothing of a name without a number, or with two ("VM 92-AQ 1": where two fairways meet). */
export function seriesOf(name: unknown): Series | null {
  const found = /^(\D*?)(\d{1,3})\s*([a-z]?)$/i.exec(String(name ?? '').trim())
  if (!found) return null
  const letters = found[1]!.toUpperCase().replace(/[^\p{L}]/gu, '')
  return { of: /^(NO|NR)$/.test(letters) ? '' : letters, number: Number(found[2]) + (found[3] ? (found[3].toLowerCase().charCodeAt(0) - 96) / 100 : 0) }
}

/** Every fairway in a mark's name, with its number there; only those with letters. */
export function namesOf(name: unknown): Series[] {
  return String(name ?? '').split(/[/,;]|\s-\s|(?<=\d[a-z]?)\s*[-–]\s*(?=\p{L})/iu).flatMap((part) => {
    const s = seriesOf(part)
    return s?.of ? [s] : []
  })
}

/** The mark of the other colour across the channel; null: none near enough. */
export function oppositeOf(mark: Lateral, among: Lateral[], most = WIDEST_M): Lateral | null {
  const metres = (m: Lateral) => distances([mark.place, m.place])[1]!
  const others = among.filter((m) => m.side !== mark.side && metres(m) <= most)
  return others.length ? others.reduce((a, b) => (metres(b) < metres(a) ? b : a)) : null
}

/** The safe water marks in these tiles (red and white): the entrance or the middle of a channel. */
export const safeWaterIn = (tiles: Tile[], zoom = SEAMAP_ZOOM): [number, number][] => pointsIn(tiles, (type) => /^(buoy|beacon)_safe_water$/.test(type), zoom)

/** The isolated danger marks in these tiles (black and red): each stands on or right beside what it marks, with deep water all round. */
export const isolatedIn = (tiles: Tile[]): [number, number][] => pointsIn(tiles, (type) => /^(buoy|beacon)_isolated_danger$/.test(type))

/** The places of such marks. */
function pointsIn(tiles: Tile[], is: (type: string, p: Record<string, unknown>) => boolean, zoom = SEAMAP_ZOOM): [number, number][] {
  return [...new Map(seamarks(tiles, zoom).filter(({ type, p }) => is(type, p)).map(({ place }) => [keyOf(place), place])).values()]
}

const keyOf = ([lon, lat]: [number, number]) => `${lon.toFixed(5)},${lat.toFixed(5)}`

/** The seamarks that are points; one near a tile's edge is in both. */
function seamarks(tiles: Tile[], zoom: number): { type: string; p: Record<string, unknown>; place: [number, number] }[] {
  const found: { type: string; p: Record<string, unknown>; place: [number, number] }[] = []
  for (const t of tiles) {
    if (!t.data) continue
    try {
      const layer = new VectorTile(new PbfReader(t.data)).layers.seamark
      for (let i = 0; layer && i < layer.length; i++) {
        const f = layer.feature(i)
        const type = String(f.properties['seamark:type'] ?? f.properties.type)
        if (f.type !== 1 || !/^(buoy|beacon)_/.test(type)) continue
        const { geometry } = f.toGeoJSON(t.x, t.y, zoom)
        if (geometry.type === 'Point') found.push({ type, p: f.properties, place: geometry.coordinates as [number, number] })
      }
    } catch {
      // a tile that cannot be read says nothing
    }
  }
  return found
}

function marksIn(tiles: Tile[], zoom = SEAMAP_ZOOM): Record<Side, [number, number][]> {
  const found: Record<Side, Map<string, [number, number]>> = { port: new Map(), starboard: new Map(), north: new Map(), east: new Map(), south: new Map(), west: new Map() }
  for (const { p, place } of seamarks(tiles, zoom)) {
    const side = sideOf(p) ?? cardinalOf(p)
    if (side) found[side].set(keyOf(place), place)
  }
  return Object.fromEntries(Object.entries(found).map(([side, marks]) => [side, [...marks.values()]])) as Record<Side, [number, number][]>
}

/** Between the rows of a fairway for ships (m): the Elbe off Cuxhaven 800, further out 1500 (sailor review, 2026-12-24). */
const FAIRWAY_M = [WIDEST_M, 2000] as const
/** From one gate to the next (m), and how far the way may turn off from it. */
const GATES = { next: 2500, cos: Math.cos((40 * Math.PI) / 180) }

/**
 * The ways from gate to gate: a red and a green mark across from each other, however far it is to the next pair (off Gedser half
 * a mile and more; owner, 2026-12-24). Too far apart to say that shallow water between them is a channel: only that it is
 * rather sailed there than alongside. `wide`: a fairway for ships instead, `FAIRWAY_M` wide, which a route rather goes inside of (routing/fairways.ts).
 */
export function gatesIn(tiles: Tile[], wide = false, zoom = SEAMAP_ZOOM): { a: [number, number]; b: [number, number]; half: number }[] {
  const { port, starboard } = marksIn(tiles, zoom)
  const first = port[0]
  if (!first || !starboard.length) return []
  // only known at the finest zoom
  const onLand = landIn(zoom === SEAMAP_ZOOM ? tiles : [])
  const [latM, lonM] = perDegree(first[1])
  const flat = (p: [number, number]): P => ({ x: (p[0] - first[0]) * lonM, y: (p[1] - first[1]) * latM })
  const place = (p: P): [number, number] => [first[0] + p.x / lonM, first[1] + p.y / latM]
  const [reds, greens] = [port.map(flat), starboard.map(flat)]
  const nearest = (to: P, among: P[]) => among.reduce((best, p) => (size(sub(p, to)) < size(sub(best, to)) ? p : best))
  const gates = reds.flatMap((red) => {
    const green = nearest(red, greens)
    const right = sub(green, red)
    const [least, most] = wide ? FAIRWAY_M : [0, WIDEST_M]
    if (nearest(green, reds) !== red || size(right) > most || size(right) <= least) return []
    return [{ at: middle(red, green), heading: { x: -right.y, y: right.x }, width: size(right) }]
  })
  return gates.flatMap((gate) => {
    const next = gates
      .map((to) => ({ to, way: sub(to.at, gate.at) }))
      .filter(({ to, way }) => to !== gate && size(way) <= GATES.next && cosBetween(way, gate.heading) >= GATES.cos && cosBetween(way, to.heading) >= GATES.cos)
      .sort((a, b) => size(a.way) - size(b.way))[0]
    if (!next) return []
    const parts = Math.ceil(size(next.way) / LAND_STEP_M)
    for (let k = 1; k < parts; k++) if (onLand(...place({ x: gate.at.x + (next.way.x * k) / parts, y: gate.at.y + (next.way.y * k) / parts }))) return []
    return [{ a: place(gate.at), b: place(next.to.at), half: Math.min(gate.width, next.to.width) / 2 }]
  })
}

/** Marks beside a mapped fairway count for a part of it this long at most, and up to this far before and after its middle (m); not those nearer to one that turns off by more than `cos` (Stavoren). */
const MAPPED = { part: 1000, along: 1500, cos: Math.cos((25 * Math.PI) / 180) }

/**
 * Fairways too wide for a channel: from gate to gate, and where the marks don't stand in pairs (the Texelstroom, 2026-12-27) along a
 * fairway on the map with red marks on its one side and green ones on the other. `half` is the way to the nearer row.
 */
export function wideFairwaysIn(tiles: Tile[], zoom = SEAMAP_ZOOM): { a: [number, number]; b: [number, number]; half: number }[] {
  const { port, starboard } = marksIn(tiles, zoom)
  const legs = gatesIn(tiles, true, zoom)
  if (!port.length || !starboard.length) return legs
  const [least, most] = [FAIRWAY_M[0] / 2, FAIRWAY_M[1] / 2]
  const mapped = fairwaysIn(tiles, zoom)
  /** The fairways' legs nearest to each mark, each with how far off. */
  const near = new Map<[number, number], { x: number; y: number; off: number }[]>()
  for (const mark of [...port, ...starboard]) {
    const [latM, lonM] = perDegree(mark[1])
    const [dx, dy] = [most / lonM, most / latM]
    near.set(
      mark,
      mapped.flatMap(([a, b]) => {
        if (Math.min(a[0], b[0]) > mark[0] + dx || Math.max(a[0], b[0]) < mark[0] - dx || Math.min(a[1], b[1]) > mark[1] + dy || Math.max(a[1], b[1]) < mark[1] - dy) return []
        return [{ x: (b[0] - a[0]) * lonM, y: (b[1] - a[1]) * latM, off: nearestOn(a, b, mark).off }]
      }),
    )
  }
  for (const [from, to] of mapped) {
    const [latM, lonM] = perDegree(from[1])
    const way = { x: (to[0] - from[0]) * lonM, y: (to[1] - from[1]) * latM }
    const length = size(way)
    const parts = Math.ceil(length / MAPPED.part)
    for (let k = 0; k < parts; k++) {
      const at = (t: number): [number, number] => [from[0] + ((to[0] - from[0]) * t) / parts, from[1] + ((to[1] - from[1]) * t) / parts]
      const middle = at(k + 0.5)
      /** The nearest mark of a row: how far off the line, more than 0 to the left. */
      const beside = (row: [number, number][]) => {
        let best: { off: number; far: number } | null = null
        for (const mark of row) {
          const [lon, lat] = mark
          const p = { x: (lon - middle[0]) * lonM, y: (lat - middle[1]) * latM }
          const [off, along] = [cross(way, p) / length, dot(way, p) / length]
          if (Math.abs(off) <= most && Math.abs(along) <= MAPPED.along && size(p) < (best?.far ?? Infinity) && !near.get(mark)!.some((l) => l.off < Math.abs(off) && Math.abs(cosBetween(l, way)) < MAPPED.cos)) best = { off, far: size(p) }
        }
        return best?.off ?? 0
      }
      const [red, green] = [beside(port), beside(starboard)]
      const half = Math.min(Math.abs(red), Math.abs(green))
      if (red * green < 0 && half > least) legs.push({ a: at(k), b: at(k + 1), half })
    }
  }
  return legs
}

/** From a mark to the next one of the other colour along a mapped line (m), how far they stand from it, and how near to it the way between them stays. */
const ALTERNATE = { next: 1000, least: 5, most: WIDEST_M / 2, off: 25, step: 50 }

/**
 * Ways between red and green marks that stand by turns, not in pairs (Højestene Løb, 2026-12-25: 400 m and more from a red
 * one to the next green): where a fairway, recommended track or leading line on the map has the red ones on its one side and the green ones on
 * the other. Neither alone would do; like `gatesIn` it says nothing about depth, only that it is rather sailed there than alongside.
 */
export function alternatesIn(tiles: Tile[]): { a: [number, number]; b: [number, number]; half: number }[] {
  const marks = lateralsIn(tiles)
  if (!marks.some((m) => m.side === 'port') || !marks.some((m) => m.side === 'starboard')) return []
  const lines = [...fairwaysIn(tiles, SEAMAP_ZOOM), ...['recommended_track', 'navigation_line'].flatMap((kind) => fairwaysIn(tiles, SEAMAP_ZOOM, 'seamark', kind))]
  const [latM, lonM] = perDegree(marks[0]!.place[1])
  /** The nearest leg within `reach` of a place. */
  const nearestLine = (p: [number, number], reach: number) => {
    const [dx, dy] = [reach / lonM, reach / latM]
    let best: { a: [number, number]; b: [number, number]; t: number; off: number } | null = null
    for (const [a, b] of lines) {
      if (Math.min(a[0], b[0]) > p[0] + dx || Math.max(a[0], b[0]) < p[0] - dx || Math.min(a[1], b[1]) > p[1] + dy || Math.max(a[1], b[1]) < p[1] - dy) continue
      const { t, off } = nearestOn(a, b, p)
      if (off <= (best?.off ?? reach)) best = { a, b, t, off }
    }
    return best
  }
  /** Beside each mark: the place on the line, and the direction of buoyage there, which has red to port. */
  const beside = marks.flatMap(({ side, place }) => {
    const line = nearestLine(place, ALTERNATE.most)
    if (!line || line.off < ALTERNATE.least) return []
    const { a, b, t, off } = line
    const at: [number, number] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    const way = { x: (b[0] - a[0]) * lonM, y: (b[1] - a[1]) * latM }
    const left = cross(way, { x: (place[0] - at[0]) * lonM, y: (place[1] - at[1]) * latM }) > 0
    return [{ side, at, off, heading: left === (side === 'port') ? way : { x: -way.x, y: -way.y } }]
  })
  return beside.flatMap((from) => {
    const next = beside
      .map((to) => ({ to, way: { x: (to.at[0] - from.at[0]) * lonM, y: (to.at[1] - from.at[1]) * latM } }))
      .filter(({ to, way }) => to.side !== from.side && size(way) > 0 && size(way) <= ALTERNATE.next && cosBetween(way, from.heading) >= GATES.cos && cosBetween(way, to.heading) >= GATES.cos)
      .sort((a, b) => size(a.way) - size(b.way))[0]
    if (!next) return []
    const { to, way } = next
    const parts = Math.ceil(size(way) / ALTERNATE.step)
    for (let k = 1; k < parts; k++) {
      if (!nearestLine([from.at[0] + ((to.at[0] - from.at[0]) * k) / parts, from.at[1] + ((to.at[1] - from.at[1]) * k) / parts], ALTERNATE.off)) return []
    }
    return [{ a: from.at, b: to.at, half: Math.min(from.off, to.off) }]
  })
}

/** The marked channels in these tiles; land on the map cuts them. */
export function channelsIn(tiles: Tile[]): Channel[] {
  const { port, starboard } = marksIn(tiles)
  return channelsBetween(port, starboard, landIn(tiles))
}

/** The same from the marks themselves ([lon, lat]). */
export function channelsBetween(port: [number, number][], starboard: [number, number][], onLand: (lon: number, lat: number) => boolean | null = () => null): Channel[] {
  const first = port[0]
  if (!first || !starboard.length) return []
  const [latM, lonM] = perDegree(first[1])
  const flat = (p: [number, number]): P => ({ x: (p[0] - first[0]) * lonM, y: (p[1] - first[1]) * latM })
  const place = (p: P): [number, number] => [first[0] + p.x / lonM, first[1] + p.y / latM]
  const reds = port.map(flat)
  const greens = starboard.map(flat)
  const nearest = (to: P, among: P[]) => among.reduce((best, p, i) => (size(sub(p, to)) < size(sub(among[best]!, to)) ? i : best), 0)

  const keyOf = (s: Pair) => `${s.port}/${s.starboard}`
  const width = (s: Pair) => size(sub(reds[s.port]!, greens[s.starboard]!))
  const next = new Map<string, Pair | null>()
  const seeds: Pair[] = []
  const follow = (start: Pair) => {
    const right = sub(greens[start.starboard]!, reds[start.port]!)
    let heading: P = { x: -right.y, y: right.x }
    let at = start
    while (!next.has(keyOf(at))) {
      const to = ahead(at, heading)
      next.set(keyOf(at), to && { port: to.port, starboard: to.starboard })
      if (!to) break
      heading = to.heading
      at = to
    }
  }
  /** The next pair: one row's mark moves on, or both, whichever leaves the marks closest together. */
  const ahead = (s: Pair, heading: P): (Pair & { heading: P }) | null => {
    const on = (row: P[], from: number): number | null => {
      let best: number | null = null
      row.forEach((p, i) => {
        const way = sub(p, row[from]!)
        const far = size(way)
        if (i === from || far > NEXT_M || cosBetween(way, heading) < BEND_COS) return
        if (best === null || far < size(sub(row[best]!, row[from]!))) best = i
      })
      return best
    }
    const r = on(reds, s.port)
    const g = on(greens, s.starboard)
    const options: Pair[] = []
    if (r !== null) options.push({ port: r, starboard: s.starboard })
    if (g !== null) options.push({ port: s.port, starboard: g })
    if (r !== null && g !== null) options.push({ port: r, starboard: g })
    let best: (Pair & { heading: P }) | null = null
    for (const o of options) {
      if (width(o) > WIDEST_M || (best && width(o) >= width(best))) continue
      const way = { x: 0, y: 0 }
      for (const step of [sub(reds[o.port]!, reds[s.port]!), sub(greens[o.starboard]!, greens[s.starboard]!)]) {
        way.x += step.x
        way.y += step.y
      }
      best = { ...o, heading: way }
    }
    return best
  }

  reds.forEach((red, i) => {
    const g = nearest(red, greens)
    if (nearest(greens[g]!, reds) === i && size(sub(red, greens[g]!)) <= WIDEST_M) seeds.push({ port: i, starboard: g })
  })
  seeds.forEach(follow)

  // from each pair nothing leads to, up to its end or where another channel has it already
  const led = new Set([...next.values()].flatMap((s) => (s ? [keyOf(s)] : [])))
  const taken = new Set<string>()
  const channels: Channel[] = []
  for (const seed of [...seeds.filter((s) => !led.has(keyOf(s))), ...seeds]) {
    let points: P[] = []
    let half: number[] = []
    let marks = new Map<P, number>()
    const end = () => {
      if (points.length > 1) {
        const before = past(points[1]!, points[0]!)
        const after = past(points.at(-2)!, points.at(-1)!)
        channels.push({
          line: [...before, ...points, ...after].map(place),
          marks: [...marks].map(([p, clear]) => ({ place: place(p), clear })),
          half: [...before.map(() => half[0]!), ...half, ...after.map(() => half.at(-1)!)],
        })
      }
      points = []
      half = []
      marks = new Map()
    }
    let at: Pair | null = seed
    while (at && !taken.has(keyOf(at))) {
      taken.add(keyOf(at))
      const to: Pair | null = next.get(keyOf(at)) ?? null
      if (!to) break
      const leg = legBetween(at, to)
      if (!leg) end()
      else {
        const wide = Math.min(width(at), width(to)) / 2
        points.push(...(points.length ? leg.slice(1) : leg))
        for (const s of [at, to]) for (const p of [reds[s.port]!, greens[s.starboard]!]) marks.set(p, Math.min(marks.get(p) ?? CLEAR_M, width(s) / 2.2))
        half.push(...Array.from({ length: leg.length - 1 }, () => wide))
      }
      at = to
    }
    end()
  }
  return channels

  function past(from: P, to: P): P[] {
    const way = sub(to, from)
    const f = PAST_M / (size(way) || 1)
    const end = { x: to.x + way.x * f, y: to.y + way.y * f }
    return overLand([to, end]) ? [] : [end]
  }

  /** Midway from pair to pair, bent round marks that would be on the wrong side or too near; null: that does not work, or it crosses land. */
  function legBetween(a: Pair, b: Pair): P[] | null {
    const clear = Math.min(CLEAR_M, width(a) / 2.2, width(b) / 2.2)
    let points = [middle(reds[a.port]!, greens[a.starboard]!), middle(reds[b.port]!, greens[b.starboard]!)]
    for (let turn = 0; turn < 8; turn++) {
      const bent = bend(points, clear)
      if (bent === points) return overLand(points) ? null : points
      points = bent
    }
    return null
  }

  /** One more point beside the mark that is most in the way; the same points when none is. */
  function bend(points: P[], clear: number): P[] {
    let worst: { leg: number; short: number; at: P } | null = null
    for (let k = 1; k < points.length; k++) {
      const from = points[k - 1]!
      const way = sub(points[k]!, from)
      const length = size(way)
      if (length < 1) continue
      // to the right, a unit long
      const right = { x: way.y / length, y: -way.x / length }
      for (const [row, side] of [[reds, 1], [greens, -1]] as const) {
        for (const mark of row) {
          const along = dot(sub(mark, from), way) / length
          if (along <= 0 || along >= length) continue
          // a port mark belongs to the left: how far it is short of that; one far on the wrong side belongs to another channel
          const off = -dot(sub(mark, from), right) * side
          const short = clear - off
          if (short <= clear / 4 || off < -2 * CLEAR_M || (worst && short <= worst.short)) continue
          worst = { leg: k, short, at: { x: mark.x + right.x * clear * side, y: mark.y + right.y * clear * side } }
        }
      }
    }
    return worst ? [...points.slice(0, worst.leg), worst.at, ...points.slice(worst.leg)] : points
  }

  function overLand(points: P[]): boolean {
    for (let k = 1; k < points.length; k++) {
      const [a, b] = [points[k - 1]!, points[k]!]
      const parts = Math.max(1, Math.ceil(size(sub(b, a)) / LAND_STEP_M))
      for (let i = 0; i <= parts; i++) if (onLand(...place({ x: a.x + ((b.x - a.x) * i) / parts, y: a.y + ((b.y - a.y) * i) / parts }))) return true
    }
    return false
  }
}

export interface MarkedLeg {
  a: [number, number]
  b: [number, number]
  /** From the line between to the marks (m). */
  half: number
}

/**
 * Where a fairway on the map runs between red and green marks (0.36.0): two that agree on where the channel is, though a
 * survey may show it elsewhere, as channels move (the Slenk off Terschelling, 2026-12-25). Says nothing about its depth: marked
 * ways over tidal flats fall dry as well.
 */
export function markedFairways(tiles: Tile[], zoom = SEAMAP_ZOOM): MarkedLeg[] {
  const { port, starboard } = marksIn(tiles, zoom)
  const channels = channelsBetween(port, starboard, landIn(zoom === SEAMAP_ZOOM ? tiles : []))
  const legs: MarkedLeg[] = [...channels.flatMap((c) => c.half.map((half, k) => ({ a: c.line[k]!, b: c.line[k + 1]!, half }))), ...gatesIn(tiles, false, zoom)]
  if (!legs.length) return []
  return legs.filter(holding(fairwaysIn(tiles, zoom)))
}

/** Whether one of these lines on the map runs through the middle of a leg between marks. */
function holding(lines: [[number, number], [number, number]][]): (leg: MarkedLeg) => boolean {
  return ({ a, b, half }) => {
    const at = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    const [latM, lonM] = perDegree(at[1]!)
    const [dx, dy] = [half / lonM, half / latM]
    return lines.some(([p, q]) => Math.min(p[0], q[0]) <= at[0]! + dx && Math.max(p[0], q[0]) >= at[0]! - dx && Math.min(p[1], q[1]) <= at[1]! + dy && Math.max(p[1], q[1]) >= at[1]! - dy && nearestOn(p, q, at).off <= half)
  }
}

/** Wider than a channel, but no wider than this (m), between pairs of marks. */
const SHIPS_M = 500

/**
 * Channels kept for ships, wider than `WIDEST_M`: pairs of marks with a fairway and a recommended track on the map through them (Grådyb to Esbjerg, 2027-01-01: dredged to 12.8 m, a bar with 1.8 m
 * right across it in a coarse survey). Marks and fairway alone would not do: they lead over real bars as well.
 */
export function shipsChannels(tiles: Tile[]): MarkedLeg[] {
  const gates = gatesIn(tiles, true).filter(({ half }) => half <= SHIPS_M / 2)
  return gates.length ? gates.filter(holding(fairwaysIn(tiles, SEAMAP_ZOOM))).filter(holding(tracksIn(tiles))) : []
}

/** The legs of the recommended tracks on the map. */
export const tracksIn = (tiles: Tile[]): [[number, number], [number, number]][] => fairwaysIn(tiles, SEAMAP_ZOOM, 'seamark', 'recommended_track')

/** The legs of the fairways' lines on the map, or of other lines there. */
function fairwaysIn(tiles: Tile[], zoom: number, from: 'waterway' | 'seamark' = 'waterway', kind = 'fairway'): [[number, number], [number, number]][] {
  const out: [[number, number], [number, number]][] = []
  for (const t of tiles) {
    if (!t.data) continue
    try {
      const layer = new VectorTile(new PbfReader(t.data)).layers[from]
      for (let i = 0; layer && i < layer.length; i++) {
        const f = layer.feature(i)
        const { category, type } = f.properties
        if (f.type !== 2 || (from === 'seamark' ? (f.properties['seamark:type'] ?? type) : category) !== kind) continue
        const { geometry } = f.toGeoJSON(t.x, t.y, zoom)
        const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : []
        for (const line of lines) for (let k = 1; k < line.length; k++) out.push([line[k - 1] as [number, number], line[k] as [number, number]])
      }
    } catch {
      // a tile that cannot be read says nothing
    }
  }
  return out
}

/** Whether places lie between the marks of a channel; `spare` (m) for a line drawn by hand. */
export function inChannels(channels: Channel[], spare = 10): (lon: number, lat: number) => boolean {
  return inLegs(channels.flatMap((c) => c.half.map((half, k) => ({ a: c.line[k]!, b: c.line[k + 1]!, half }))), spare)
}

export function inLegs(legs: MarkedLeg[], spare = 10): (lon: number, lat: number) => boolean {
  return (lon, lat) => legs.some(({ a, b, half }) => nearestOn(a, b, [lon, lat]).off <= half + spare)
}
