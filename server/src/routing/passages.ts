import { bridgeCandidates, Listed } from '../registers/merge.ts'
import { keyOf, type Closure, type Listing } from '../registers/register.ts'
import type { BridgeDetails, Candidate } from '../seamap/features.ts'
import { inside, type Area } from '../seamap/land.ts'
import { verdictOf, type Verdict } from '../seamap/on-the-way.ts'
import type { Plane, Waterways } from '../seamap/waterways.ts'
import { CHAMBER_M, CHAMBER_STEP_M, ON_M, SAME_BRIDGE_M, SAME_NAMED_M, SHIPS_M, SHIPS_TOLL, THROUGH_M, TOLL } from './rules.ts'

/**
 * The bridges and locks on the network of canals (release 0.34, for suggested routes): what each way costs on top of its length.
 * Judged as in "On the way" (`verdictOf`). Owner's decisions 2026-12-24: a fixed bridge too low for the boat closes its
 * way; one of unknown height is gone round where a reasonable way exists; open water rather than canals.
 * Where an official register lists bridges and locks (registers/, owner's decision 2026-12-25), its word counts: heights,
 * locks not worked for boats passing through or too narrow.
 */
/** Locks are filed under squares so wide (units of the plane). */
const FILED = 16
/** The register's word goes before any zoom's. */
const REGISTER_ZOOM = 99

export interface Bridge {
  name: string | null
  verdict: Verdict
  details: BridgeDetails
  /** On the plane. */
  points: { x: number; y: number }[]
  /** Out of service now, by the register. */
  closure?: Closure | null
}

/** A lock not worked for boats passing through or too narrow, or (`closure`) out of service now. */
export interface ClosedLock {
  name: string | null
  closure: Closure | null
  at: { x: number; y: number }[]
}

interface Known extends Bridge {
  zoom: number
}

interface Chamber {
  name: string | null
  /** Normally stands open, by the register: costs nothing and is not counted. */
  open: boolean
  area: Area
  /** Made for ships, by the register: another chamber of the lock is for small vessels, else by the width of its gates. */
  ships?: boolean
}

/** A chamber of a register on the plane: how far (in its units) a place is from it, and a leg, 0 in it. */
export interface Outline {
  middle: { x: number; y: number }
  reach: number
  from(p: { x: number; y: number }): number
  beside(a: { x: number; y: number }, b: { x: number; y: number }): number
  /** Whether a place lies beside it, not before or behind it; `more`: so much further along it. */
  abreast(p: { x: number; y: number }, more: number): boolean
}

export interface Tolls {
  /** m on top for each way of the network; Infinity: closed. */
  extra: Float64Array
  /** The bridges to open, of unknown height or too low, by way. */
  bridges: Map<number, Bridge[]>
  /** The locks that close a way, or would (`Passages` without `closing`). */
  closedLocks: Map<number, ClosedLock>
}

const pointsOf = (geometry: object): [number, number][] => {
  const flat = (c: unknown): [number, number][] => (Array.isArray(c) ? (typeof c[0] === 'number' ? [c as [number, number]] : c.flatMap(flat)) : [])
  return flat((geometry as { coordinates?: unknown }).coordinates)
}

const areaOf = (rings: { x: number; y: number }[][]): Area => {
  const all = rings.flat()
  const [xs, ys] = [all.map((p) => p.x), all.map((p) => p.y)]
  return { rings, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] }
}

type Spot = { x: number; y: number }
const toLeg = (p: Spot, a: Spot, b: Spot): number => {
  const [dx, dy] = [b.x - a.x, b.y - a.y]
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(a.x + t * dx - p.x, a.y + t * dy - p.y)
}
const crosses = (a: Spot, b: Spot, c: Spot, d: Spot): boolean => {
  const side = (p: Spot, q: Spot, r: Spot) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x)
  return side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0
}
function outlineOf(area: Area): Outline {
  const ring = area.rings[0]!
  const sides = ring.slice(1).map((p, i) => [ring[i]!, p] as const)
  const from = (p: Spot) => (inside(area, p.x, p.y) ? 0 : Math.min(...sides.map(([a, b]) => toLeg(p, a, b))))
  const [w, n, e, s] = area.box
  const middle = { x: (w + e) / 2, y: (n + s) / 2 }
  // the way it runs: between the two points of its outline furthest apart
  let [ux, uy, longest] = [1, 0, 0]
  for (const p of ring) {
    for (const q of ring) {
      const d = Math.hypot(q.x - p.x, q.y - p.y)
      if (d > longest) [ux, uy, longest] = [(q.x - p.x) / d, (q.y - p.y) / d, d]
    }
  }
  return {
    middle,
    abreast: (p, more) => Math.abs((p.x - middle.x) * ux + (p.y - middle.y) * uy) <= longest / 2 + more,
    reach: Math.hypot(e - w, s - n) / 2,
    from,
    beside: (a, b) => (sides.some(([c, d]) => crosses(a, b, c, d)) ? 0 : Math.min(from(a), from(b), ...ring.map((p) => toLeg(p, a, b)))),
  }
}

export class Passages {
  readonly #plane: Plane
  readonly #airHeight: number | null
  readonly #bridges = new Map<string, Known>()
  readonly #locks = new Map<string, Chamber>()
  /** Of the register: where the map has none. */
  readonly #listedLocks: Chamber[] = []
  #outlines: Outline[] | null = null
  /** All locks by square, in the order they count; null: to be made again. */
  #filed: Map<string, Chamber[]> | null = null
  /** Goes up with every bridge and lock added. */
  changes = 0
  readonly #closedLocks: ClosedLock[] = []
  readonly #closing: boolean
  /** The register's bridges closed for now (`keyOf`). */
  readonly #out = new Set<string>()
  readonly #listed: Listed

  /**
   * Without the boat's air height bridges say nothing. `closing`: what is out of service now closes its way; else it is passed as
   * if it were worked, and `closure` says so.
   */
  constructor(plane: Plane, airHeight: number | null, { register, beam = null, closing = false }: { register?: Listing[] | undefined; beam?: number | null; closing?: boolean } = {}) {
    this.#closing = closing
    this.#plane = plane
    this.#airHeight = airHeight
    this.#listed = new Listed(register ?? [])
    for (const o of register ?? []) {
      if (o.kind === 'bridge') {
        if (airHeight === null) continue
        bridgeCandidates(o).forEach((c, k) => {
          const at = [plane.at(...((c.geometry as { coordinates: [number, number] }).coordinates))]
          let verdict = verdictOf(c.details, airHeight)
          // no need for one that is not worked where the boat fits under; closed altogether, nobody gets past
          const closure = o.closure && verdict !== 'tooLow' && (o.closure.effect === 'closed' || verdict === 'mustOpen') ? o.closure : null
          if (closure && closing) {
            verdict = 'tooLow'
            this.#out.add(keyOf(o))
          } else if (closure && verdict === 'fits') verdict = 'mustOpen'
          this.#bridges.set(`${keyOf(o)}/${k}`, { name: c.name, details: c.details, verdict, points: at, zoom: REGISTER_ZOOM, closure })
        })
        continue
      }
      const chambers = o.details.chambers ?? []
      const narrow = beam !== null && chambers.length > 0 && chambers.every((c) => c.gateWidth !== null && c.gateWidth < beam)
      const never = o.details.unused || narrow
      // one that stands open needs nobody to work it
      const closure = !never && o.closure && (o.closure.effect === 'closed' || !o.details.open) ? o.closure : null
      if (never || closure) this.#closedLocks.push({ name: o.name, closure, at: (chambers.length ? chambers.map((c) => c.at) : [o.position]).map((p) => plane.at(...p)) })
      const some = chambers.some((c) => c.small)
      for (const { ring, gateWidth, small } of chambers) {
        if (ring.length > 3) this.#listedLocks.push({ name: o.name, open: !!o.details.open, ships: some ? !small : gateWidth !== null && gateWidth > SHIPS_M, area: areaOf([ring.map((p) => plane.at(...p))]) })
      }
    }
  }

  /** What tiles of one zoom hold (`decodeTile`); the finer zoom counts, it has more clearances. */
  add(found: Candidate[], zoom: number): void {
    const on = (p: [number, number]) => this.#plane.at(...p)
    for (const c of found) {
      if (c.kind === 'bridge' && this.#airHeight !== null) {
        const points = pointsOf(c.geometry)
        if (!points.length || this.#listed.bridge(c)) continue
        const key = c.osmId !== null ? `${c.osmId}` : points[0]!.map((v) => v.toFixed(4)).join()
        const known = this.#bridges.get(key)
        if (known && known.zoom > zoom) continue
        const details = c.details as BridgeDetails
        // cut by a tile's edge it is in two of them
        const more = known?.zoom === zoom ? known.points : []
        this.changes++
        this.#bridges.set(key, { name: c.name, details, verdict: verdictOf(details, this.#airHeight), points: [...more, ...points.map(on)], zoom })
      }
      if (c.kind === 'lock') {
        const { type, coordinates } = c.geometry as { type: string; coordinates: [number, number][][] | [number, number][][][] }
        for (const polygon of (type === 'Polygon' ? [coordinates] : coordinates) as [number, number][][][]) {
          const rings = polygon.map((ring) => ring.map(on))
          const area = areaOf(rings)
          this.changes++
          this.#filed = null
          this.#locks.set(area.box.map((v) => v.toFixed(1)).join(), { name: c.name, open: this.#standsOpen(area), area })
        }
      }
    }
  }

  /** Every bridge known. */
  get bridges(): Bridge[] {
    return [...this.#bridges.values()]
  }

  /** The chambers a register lists. */
  get chambers(): Outline[] {
    return (this.#outlines ??= this.#listedLocks.map(({ area }) => outlineOf(area)))
  }

  /** The lock a place on the plane lies in. */
  lockAt(x: number, y: number): { name: string | null; open: boolean } | null {
    if (!this.#filed) {
      this.#filed = new Map()
      for (const lock of [...this.#locks.values(), ...this.#listedLocks]) {
        const [w, n, e, s] = lock.area.box.map((v) => Math.floor(v / FILED)) as Area['box']
        for (let i = w; i <= e; i++) {
          for (let j = n; j <= s; j++) {
            const there = this.#filed.get(`${i}/${j}`)
            if (there) there.push(lock)
            else this.#filed.set(`${i}/${j}`, [lock])
          }
        }
      }
    }
    if (!this.#filed.size) return null
    return this.#filed.get(`${Math.floor(x / FILED)}/${Math.floor(y / FILED)}`)?.find((lock) => inside(lock.area, x, y)) ?? null
  }

  /** The middle of each lock that has to be worked and has a line, from gate to gate. */
  lockLines(net: Waterways): { from: Spot; to: Spot; ux: number; uy: number }[] {
    return [...this.#locks.values(), ...this.#listedLocks].flatMap(({ open, area }) => {
      if (open) return []
      const [w, n, e, s] = area.box
      const middle = { x: (w + e) / 2, y: (n + s) / 2 }
      const way = this.#through(net, area)
        .filter((t) => net.ways[t.way]!.line >= 0)
        .map((t) => net.ways[t.way]!)
        .sort((a, b) => this.#toWay(net, a, middle) - this.#toWay(net, b, middle))[0]
      if (!way) return []
      const [dx, dy] = [net.x[way.b]! - net.x[way.a]!, net.y[way.b]! - net.y[way.a]!]
      const length = Math.hypot(dx, dy)
      if (!length) return []
      const [ux, uy] = [dx / length, dy / length]
      const half = Math.max(...area.rings.flat().map((p) => Math.abs((p.x - middle.x) * ux + (p.y - middle.y) * uy)))
      return [{ from: { x: middle.x - ux * half, y: middle.y - uy * half }, to: { x: middle.x + ux * half, y: middle.y + uy * half }, ux, uy }]
    })
  }

  #toWay(net: Waterways, { a, b }: { a: number; b: number }, p: Spot): number {
    return toLeg(p, { x: net.x[a]!, y: net.y[a]! }, { x: net.x[b]!, y: net.y[b]! })
  }

  inLock = (lon: number, lat: number): boolean => {
    const { x, y } = this.#plane.at(lon, lat)
    return this.#inLock(x, y)
  }

  tolls(net: Waterways): Tolls {
    const extra = new Float64Array(net.ways.length)
    const bridges: Tolls['bridges'] = new Map()
    const list = [...this.#bridges.values()]
    const opening = list.filter((b) => b.verdict === 'mustOpen')
    /** Each bridge that opens once on a line, however many of its spans lie there. */
    const counted = new Set<string>()
    for (const span of list) {
      if (span.verdict === 'fits' || this.#fitsBeside(span)) continue
      // a low fixed span beside one that opens is that one, also where only the fixed one lies on the line (Alphen)
      const b = span.verdict === 'mustOpen' ? span : (this.#opensBeside(span, opening) ?? span)
      /** The nearest way of each line; each join by itself, or it would lead round the bridge (Amsterdam, Leliesluis). */
      const nearest = new Map<number, { way: number; off: number }>()
      for (const p of span.points) {
        for (const found of net.near(p, ON_M)) {
          const { line: of } = net.ways[found.way]!
          const line = of < 0 ? -1 - found.way : of
          if (found.off < (nearest.get(line)?.off ?? Infinity)) nearest.set(line, found)
        }
      }
      const { register } = b.details
      for (const [line, { way, off }] of nearest) {
        // one that opens lies on the nearest of the lines that meet there, else it counts for each of them (IJmuiden)
        const meets = ({ way: other, off: nearer }: { way: number; off: number }) => {
          const [p, q] = [net.ways[way]!, net.ways[other]!]
          return p.line >= 0 && q.line >= 0 && other !== way && (nearer < off || (nearer === off && other < way)) && (p.a === q.a || p.a === q.b || p.b === q.a || p.b === q.b)
        }
        if (b.verdict === 'mustOpen' && [...nearest.values()].some(meets)) continue
        // the spans of one bridge of a register open together
        const once = `${line}/${register && b.verdict === 'mustOpen' ? `${register.source}/${register.ref}` : list.indexOf(b)}`
        if (counted.has(once)) continue
        counted.add(once)
        extra[way]! += b.verdict === 'tooLow' ? Infinity : b.verdict === 'mustOpen' ? TOLL.opens : TOLL.unknown
        const there = bridges.get(way)
        if (there) there.push(b)
        else bridges.set(way, [b])
      }
    }
    // half on the way in, half on the way out
    if (this.#locks.size || this.#listedLocks.length) {
      const within = net.x.map((x, i) => this.lockAt(x, net.y[i]!)?.open === false)
      net.ways.forEach(({ a, b }, way) => {
        if (within[a] !== within[b]) extra[way]! += TOLL.lock / 2
      })
      // through a chamber without a point of the line in it (IJmuiden)
      const through = new Set<number>()
      for (const lock of [...this.#locks.values(), ...this.#listedLocks]) if (!lock.open) for (const { way, ends } of this.#through(net, lock.area)) if (!ends) through.add(way)
      for (const way of through) if (!within[net.ways[way]!.a] && !within[net.ways[way]!.b]) extra[way]! += TOLL.lock
      for (const lock of this.#listedLocks) if (lock.ships && !lock.open) for (const { way, ends } of this.#through(net, lock.area)) extra[way]! += ends === 2 ? 0 : ends ? SHIPS_TOLL / 2 : SHIPS_TOLL
    }
    const closedLocks: Tolls['closedLocks'] = new Map()
    for (const lock of this.#closedLocks) {
      for (const at of lock.at) {
        /** The nearest way of each line. */
        const nearest = new Map<number, { way: number; off: number }>()
        for (const found of net.near(at, CHAMBER_M)) {
          const { line: of } = net.ways[found.way]!
          const line = of < 0 ? -1 - found.way : of
          if (found.off < (nearest.get(line)?.off ?? Infinity)) nearest.set(line, found)
        }
        for (const { way } of nearest.values()) {
          if (!lock.closure || this.#closing) extra[way] = Infinity
          closedLocks.set(way, lock)
        }
      }
    }
    net.ways.forEach((w, way) => {
      if (w.land) extra[way] = Infinity
    })
    return { extra, bridges, closedLocks }
  }

  /** The ways through a chamber, and how many of their ends lie in it. */
  #through(net: Waterways, area: Area): { way: number; ends: number }[] {
    const [w, n, e, s] = area.box
    const metres = (Math.hypot(e - w, s - n) / 2) * this.#plane.unit
    return net.near({ x: (w + e) / 2, y: (n + s) / 2 }, metres).flatMap(({ way }) => {
      const { a, b, length } = net.ways[way]!
      const [p, q] = [{ x: net.x[a]!, y: net.y[a]! }, { x: net.x[b]!, y: net.y[b]! }]
      const ends = Number(inside(area, p.x, p.y)) + Number(inside(area, q.x, q.y))
      if (ends) return [{ way, ends }]
      const steps = Math.max(1, Math.ceil(length / CHAMBER_STEP_M))
      let within = 0
      for (let k = 1; k < steps; k++) if (inside(area, p.x + ((q.x - p.x) * k) / steps, p.y + ((q.y - p.y) * k) / steps)) within++
      return within * CHAMBER_STEP_M >= THROUGH_M ? [{ way, ends }] : []
    })
  }

  #inLock(x: number, y: number): boolean {
    return this.lockAt(x, y) !== null
  }

  #standsOpen({ box: [w, n, e, s] }: Area): boolean {
    return !!this.#listed.lock(this.#plane.place((w + e) / 2, (n + s) / 2))?.details.open
  }

  /** Another opening of the same bridge, of a register, that the boat fits under. */
  #fitsBeside(b: Known): boolean {
    const { register } = b.details
    if (!register) return false
    return [...this.#bridges.values()].some((o) => o.verdict === 'fits' && o.details.register?.ref === register.ref && o.details.register.source === register.source && this.#apart(o, b) <= SAME_BRIDGE_M)
  }

  #apart(a: Bridge, b: Bridge): number {
    return Math.min(...a.points.map((p) => Math.min(...b.points.map((q) => Math.hypot(p.x - q.x, p.y - q.y))))) * this.#plane.unit
  }

  /** A low fixed span beside one that opens: they are one bridge. */
  opensBeside = (b: Bridge): boolean => this.#opensBeside(b, this.bridges) !== null

  #opensBeside<B extends Bridge>(b: Bridge, all: B[]): B | null {
    // out of service, another one beside it does not help
    if (b.details.register && this.#out.has(keyOf(b.details.register))) return null
    const near = (o: Bridge, metres: number) => b.points.some((p) => o.points.some((q) => Math.hypot(p.x - q.x, p.y - q.y) * this.#plane.unit <= metres))
    return all.find((o) => o !== b && o.verdict === 'mustOpen' && (near(o, SAME_BRIDGE_M) || (o.name !== null && o.name === b.name && near(o, SAME_NAMED_M)))) ?? null
  }
}
