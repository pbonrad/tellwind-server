import { bridgeCandidates, Listed } from '../registers/merge.ts'
import { keyOf, type RegisterObject } from '../registers/register.ts'
import type { BridgeDetails, Candidate } from '../seamap/features.ts'
import { inside, type Area } from '../seamap/land.ts'
import { verdictOf, type Verdict } from '../seamap/on-the-way.ts'
import type { Plane, Waterways } from '../seamap/waterways.ts'

/**
 * The bridges and locks on the network of canals (release 0.34, for suggested routes): what each way costs on top of its length.
 * Judged as in "On the way" (`verdictOf`). Owner's decisions 2026-12-24: a fixed bridge too low for the boat closes its
 * way; one of unknown height is gone round where a reasonable way exists; open water rather than canals.
 * Where an official register lists bridges and locks (registers/, owner's decision 2026-12-25), its word counts: heights,
 * locks not worked for boats passing through or too narrow.
 */
/** As if it were so much further (m): a lock 2 nm, a bridge that has to open half a mile, one that may be too low 5 nm. */
export const TOLL = { lock: 3704, opens: 926, unknown: 9260 }
/** A bridge belongs to the lines this near (m). */
const ON_M = 30
/** One bridge: a span that opens this near to a fixed one, or of the same name within `SAME_NAMED_M`. */
const BESIDE_M = 60
const SAME_NAMED_M = 300
/** A lock that is closed closes the lines this near its chambers' middles (m). */
const CHAMBER_M = 20
/** The register's word goes before any zoom's. */
const REGISTER_ZOOM = 99

export interface Bridge {
  name: string | null
  verdict: Verdict
  details: BridgeDetails
  /** On the plane. */
  points: { x: number; y: number }[]
}

interface Known extends Bridge {
  zoom: number
}

interface Chamber {
  name: string | null
  area: Area
}

export interface Tolls {
  /** m on top for each way of the network; Infinity: closed. */
  extra: Float64Array
  /** The bridges to open, of unknown height or too low, by way. */
  bridges: Map<number, Bridge[]>
  /** The locks that close a way: not worked, or too narrow. */
  closedLocks: Map<number, { name: string | null }>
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

export class Passages {
  readonly #plane: Plane
  readonly #airHeight: number | null
  readonly #bridges = new Map<string, Known>()
  readonly #locks = new Map<string, Chamber>()
  /** Of the register: where the map has none. */
  readonly #listedLocks: Chamber[] = []
  readonly #closedLocks: { name: string | null; at: { x: number; y: number }[] }[] = []
  readonly #listed: Listed

  /** Without the boat's air height bridges say nothing. */
  constructor(plane: Plane, airHeight: number | null, { register, beam = null }: { register?: RegisterObject[] | undefined; beam?: number | null } = {}) {
    this.#plane = plane
    this.#airHeight = airHeight
    this.#listed = new Listed(register ?? [])
    for (const o of register ?? []) {
      if (o.kind === 'bridge') {
        if (airHeight === null) continue
        bridgeCandidates(o).forEach((c, k) => {
          const at = [plane.at(...((c.geometry as { coordinates: [number, number] }).coordinates))]
          this.#bridges.set(`${keyOf(o)}/${k}`, { name: c.name, details: c.details, verdict: verdictOf(c.details, airHeight), points: at, zoom: REGISTER_ZOOM })
        })
        continue
      }
      const chambers = o.details.chambers ?? []
      const narrow = beam !== null && chambers.length > 0 && chambers.every((c) => c.gateWidth !== null && c.gateWidth < beam)
      if (o.details.unused || narrow) this.#closedLocks.push({ name: o.name, at: (chambers.length ? chambers.map((c) => c.at) : [o.position]).map((p) => plane.at(...p)) })
      for (const { ring } of chambers) if (ring.length > 3) this.#listedLocks.push({ name: o.name, area: areaOf([ring.map((p) => plane.at(...p))]) })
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
        this.#bridges.set(key, { name: c.name, details, verdict: verdictOf(details, this.#airHeight), points: [...more, ...points.map(on)], zoom })
      }
      if (c.kind === 'lock') {
        const { type, coordinates } = c.geometry as { type: string; coordinates: [number, number][][] | [number, number][][][] }
        for (const polygon of (type === 'Polygon' ? [coordinates] : coordinates) as [number, number][][][]) {
          const rings = polygon.map((ring) => ring.map(on))
          const area = areaOf(rings)
          this.#locks.set(area.box.map((v) => v.toFixed(1)).join(), { name: c.name, area })
        }
      }
    }
  }

  /** Every bridge known. */
  get bridges(): Bridge[] {
    return [...this.#bridges.values()]
  }

  /** The lock a place on the plane lies in. */
  lockAt(x: number, y: number): { name: string | null } | null {
    for (const lock of this.#locks.values()) if (inside(lock.area, x, y)) return lock
    return this.#listedLocks.find((lock) => inside(lock.area, x, y)) ?? null
  }

  inLock = (lon: number, lat: number): boolean => {
    const { x, y } = this.#plane.at(lon, lat)
    return this.#inLock(x, y)
  }

  tolls(net: Waterways): Tolls {
    const extra = new Float64Array(net.ways.length)
    const bridges: Tolls['bridges'] = new Map()
    const list = [...this.#bridges.values()]
    /** Each bridge that opens once on a line, however many of its spans lie there. */
    const counted = new Set<string>()
    for (const span of list) {
      if (span.verdict === 'fits' || this.#fitsBeside(span)) continue
      // a low fixed span beside one that opens is that one, also where only the fixed one lies on the line (Alphen)
      const b = span.verdict === 'mustOpen' ? span : (this.#opensBeside(span, list) ?? span)
      /** The nearest way of each line; each join by itself, or it would lead round the bridge (Amsterdam, Leliesluis). */
      const nearest = new Map<number, { way: number; off: number }>()
      for (const p of span.points) {
        for (const found of net.near(p, ON_M)) {
          const { line: of } = net.ways[found.way]!
          const line = of < 0 ? -1 - found.way : of
          if (found.off < (nearest.get(line)?.off ?? Infinity)) nearest.set(line, found)
        }
      }
      for (const [line, { way }] of nearest) {
        const once = `${line}/${list.indexOf(b)}`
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
      const within = net.x.map((x, i) => this.#inLock(x, net.y[i]!))
      net.ways.forEach(({ a, b }, way) => {
        if (within[a] !== within[b]) extra[way]! += TOLL.lock / 2
      })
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
          extra[way] = Infinity
          closedLocks.set(way, lock)
        }
      }
    }
    net.ways.forEach((w, way) => {
      if (w.land) extra[way] = Infinity
    })
    return { extra, bridges, closedLocks }
  }

  #inLock(x: number, y: number): boolean {
    return this.lockAt(x, y) !== null
  }

  /** Another opening of the same bridge, of a register, that the boat fits under. */
  #fitsBeside(b: Known): boolean {
    const { register } = b.details
    if (!register) return false
    return [...this.#bridges.values()].some((o) => o.verdict === 'fits' && o.details.register?.ref === register.ref && o.details.register.source === register.source && this.#apart(o, b) <= BESIDE_M)
  }

  #apart(a: Bridge, b: Bridge): number {
    return Math.min(...a.points.map((p) => Math.min(...b.points.map((q) => Math.hypot(p.x - q.x, p.y - q.y))))) * this.#plane.unit
  }

  /** A low fixed span beside one that opens: they are one bridge. */
  opensBeside = (b: Bridge): boolean => this.#opensBeside(b, this.bridges) !== null

  #opensBeside<B extends Bridge>(b: Bridge, all: B[]): B | null {
    const near = (o: Bridge, metres: number) => b.points.some((p) => o.points.some((q) => Math.hypot(p.x - q.x, p.y - q.y) * this.#plane.unit <= metres))
    return all.find((o) => o !== b && o.verdict === 'mustOpen' && (near(o, BESIDE_M) || (o.name !== null && o.name === b.name && near(o, SAME_NAMED_M)))) ?? null
  }
}
