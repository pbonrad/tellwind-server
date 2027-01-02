import { setImmediate } from 'node:timers/promises'
import { mercatorLat, mercatorLon, mercatorX, mercatorY, tilesAlong, type Tile, type TileId } from '../geo/tiles.ts'
import { besideBreakwaters } from '../seamap/breakwaters.ts'
import { channelsIn, inChannels, inLegs, markedFairways, shipsChannels } from '../seamap/channels.ts'
import { SEAMAP_ZOOM } from '../seamap/tiles.ts'
import { correctionFor, lowWaterAt, NO_CORRECTION, SOUNDED, Surveys, TIDELESS_M, type LowWater, type Survey } from './datum.ts'
import { distances, LONGEST_LINE_M, part, perDegree } from '../geo/line.ts'
import { decodeDepths, DEPTH_ZOOM, DRYING, FINE_ZOOM, LAND, OVERVIEW_ZOOM, TILE_PIXELS as N, UNKNOWN, type SeascapeTiles } from './tiles.ts'
import { Lakes } from './waters.ts'
import { LOOKS, NONE } from '../soundings/soundings.ts'

/**
 * Depths along a planned route (release 0.33): every 25 m the shallowest depth within 25 m of the line, taken down to
 * the lowest tide (datum.ts). They only mark a route (owner's decision 2026-12-24):
 * - shallow: less than the draft at the lowest tide
 * - tight: less than half a metre more than the draft, plus how far the correction may be wrong
 * Not known, rather than too shallow (tried on 2026-12-24 on the simulator's routes: every one was marked, the Kiel Canal
 * too): ground said to fall dry where there is no tide, which is only the shore; and shallow water nearer to land than the
 * survey's cells are wide, with the last bit of its slope (dropFeet). In canals, harbours and along quays such a survey has a slope from land to deep water that
 * is not there.
 * Between the red and green marks of a channel a coarse survey is not believed either (0.33, owner's decision 2026-12-24): it
 * shows the banks beside a narrow channel, not the channel. Too shallow or tight there counts as no depth known. Nor in a wider one kept for ships (`shipsChannels`).
 * Nor a fine survey where a fairway on the map and its marks agree and the survey shows the deep water beside them (0.36.0): an old
 * one of a channel that has moved. A bar that is shallow all around stays one, also between marks: they lead over tidal flats too.
 * Nor beside a lock or a bridge, nor at an end that lies in a harbour (owner, 2026-12-25): walls and gates make nearly every one look
 * too shallow. An end anywhere else keeps its marks: there a shoal is worth knowing. Where they are is only
 * known on reading (`Beside`).
 * Too little water beside the line in a detailed survey gets a second look in finer tiles, within 10 m of the line (`#lookAgain`; owner,
 * 2026-12-28: a pier 30 m beside the line at Harwich made 5 m of water "falls dry").
 * unsure: a short shallow stretch a little further out, by a survey alone (`unsureAt`; owner, 2026-12-27: no red alarm for it).
 * Not for navigation: the surveys are coarse and some are old, and a rock may be missing.
 */
export const SAMPLE_M = 25
const NEAR_M = 25
/** The same of official soundings, which show a channel's banks where they are: 25 m reach them everywhere in one 100 m wide (the Boontjes). */
const SOUNDED_NEAR_M = 10
/** The same of the second look in a detailed survey's finer tiles. */
const FINE_NEAR_M = 10
/** The second look is for slopes and walls: water this much deeper (cm) close by, or land. On a flat it would say the same. */
const SLOPE_CM = 100
/**
 * Beside the line a depth of a fine survey (0.36.3; before only a sounding) this near to a mapped breakwater does not count: its stones under water, not the
 * way past it (owner, 2026-12-25: the exit of Lelystad Haven, 3.5 m under the line and marked as 0.8). Under the line it counts as ever.
 * The middle of the pixel or look: at 25 m that exit stays marked, at 50 m real shallow water off Harlingen is lost.
 */
const STONES_M = 35
/** Tiles are fetched this far around the line: the widest cell of a survey (datum.ts). */
const OCEAN_CELL_M = 460
/** Deeper than this (cm) a coarse survey is believed beside land too: its slope makes the water shallower, not deeper. */
export const BELIEVED_CM = 500
/** The foot of such a slope is looked for at each of these depths (cm), as any of them may be a boat's draft. */
const FOOT_CM = [500, 450, 400, 350, 300, 250, 200]
/** Under the keel, below which it is tight (m). */
export const SPARE_M = 0.5
/** Stretches of one kind closer together than this are one. */
export const JOIN_M = 200
/** Tight for less than this is left out; too shallow never. */
export const SHORTEST_TIGHT_M = 100
/** The berth itself (m): on the depth tiles a route's ends often lie on the quay. */
export const BERTH_M = 100

export interface DepthSamples {
  /** The line's length (m); the samples lie evenly along it, the first at its start, the last at its end. */
  length: number
  /** Depth at the lowest tide (cm; 0 or less: falls dry), null: not known. */
  depths: (number | null)[]
  /** How far the correction may be wrong (cm). */
  uncertainty: number[]
  /** Between the marks of a channel, where the survey is too coarse to show one, or shows it elsewhere. */
  marked?: boolean[]
  /** From an official sounding; missing or empty: not known. */
  sounded?: boolean[]
  /** Official soundings could not be had: worth another look later. */
  incomplete?: boolean
}

/** A lock, a bridge or the harbour at an end of the line, by its distance from the start (m), and how far around it too little water is not believed (m). */
export interface Beside {
  at: number
  reach: number
  /** Too little water that goes on from there is not believed either where it ends within so much more: a coarse survey fades out towards a lock's outer harbour (owner, 2026-12-25: 1.1 km before the Stevinsluis). Longer it is a shoal. */
  outer?: number | null
  /** The harbour at an end: a short shallow stretch a little further out is unsure (`unsureAt`). */
  harbour?: true
}
export const BESIDE_M = { lock: 500, bridge: 300, harbour: 500 }
export const OUTER_M = 1000
/** Shallow for less than this within so much more of a harbour at an end (1 km from where the line leaves it) is unsure (m). */
const UNSURE = { shorter: 100, further: 500 }
/** The survey shows a channel elsewhere than its marks where the water within so far (m) of them is so much deeper (cm). */
const MOVED = { near: 200, deeper: 200 }

export interface Stretch {
  /** unsure: too shallow by a survey that is not believed at a harbour (`unsureAt`). */
  kind: 'tight' | 'shallow' | 'unsure'
  /** Metres from the line's start. */
  from: number
  to: number
  /** Least depth at the lowest tide (m; 0 or less: falls dry), and where along the line. */
  depth: number
  depthAt: number
  /** Half of it is deeper than this (m): one shallow spot does not speak for miles of a channel. */
  usual: number
}

/** Whether there is land within `r` pixels of a place. */
async function landWithin(pixel: (x: number, y: number) => Promise<number>, px: number, py: number, r: number): Promise<boolean> {
  for (let y = Math.floor(py - r); y <= Math.floor(py + r); y++) {
    for (let x = Math.floor(px - r); x <= Math.floor(px + r); x++) {
      if (Math.hypot(x + 0.5 - px, y + 0.5 - py) <= r && (await pixel(x, y)) === LAND) return true
    }
  }
  return false
}

/**
 * A few depths of a coarse survey between water without any, less than two of its cells long, say nothing: where a
 * canal is a little wider.
 */
function dropSpecks(samples: DepthSamples, cells: number[], step: number): void {
  const { depths, uncertainty } = samples
  for (let i = 0; i < depths.length; i++) {
    if (depths[i] === null) continue
    let end = i
    let cell = cells[i]!
    while (end + 1 < depths.length && depths[end + 1] !== null) cell = Math.min(cell, cells[++end]!)
    if (cell && i > 0 && end < depths.length - 1 && (end - i + 1) * step < 2 * cell) {
      depths.fill(null, i, end + 1)
      uncertainty.fill(0, i, end + 1)
    }
    i = end
  }
}

/**
 * Shallow water for less than one cell of a coarse survey, with water of unknown depth within a cell of it: the foot of
 * the slope to land, no depth known either. Not in open water, where so small a shoal may be real.
 */
export function dropFeet(samples: DepthSamples, cells: number[], step: number): void {
  const { depths, uncertainty } = samples
  const unknown = depths.map((d) => d === null)
  for (const level of FOOT_CM) {
    const low = (i: number) => depths[i] != null && depths[i]! < level
    for (let i = 0; i < depths.length; i++) {
      if (!low(i)) continue
      let end = i
      let cell = cells[i]!
      while (end + 1 < depths.length && low(end + 1)) cell = Math.min(cell, cells[++end]!)
      const reach = Math.floor(cell / step)
      if ((end - i + 1) * step < cell && unknown.slice(Math.max(0, i - reach), end + 1 + reach).includes(true)) {
        depths.fill(null, i, end + 1)
        uncertainty.fill(0, i, end + 1)
      }
      i = end
    }
  }
}

const DECODED = 6
/** Tiles of looks kept unpacked, 5 MB each. */
const UNPACKED = 4
/** How far a place is from a leg, on any flat map. */
function offLeg([ax, ay]: number[], [bx, by]: number[], x: number, y: number): number {
  const [dx, dy] = [bx! - ax!, by! - ay!]
  const size = dx * dx + dy * dy
  const t = size ? Math.max(0, Math.min(1, ((x - ax!) * dx + (y - ay!) * dy) / size)) : 0
  return Math.hypot(x - ax! - t * dx, y - ay! - t * dy)
}
/** The cells within `r` of a piece of the line (all in cells), and whether the line runs over each. */
function* cellsNear(points: number[][], r: number): Generator<{ x: number; y: number; isUnder: boolean }> {
  const [xs, ys] = [points.map((p) => p[0]!), points.map((p) => p[1]!)]
  const under = new Set<string>()
  points.forEach((q, i) => {
    const p = points[Math.max(0, i - 1)]!
    for (let n = 0; n <= SAMPLE_M; n++) under.add(`${Math.floor(p[0]! + ((q[0]! - p[0]!) * n) / SAMPLE_M)}/${Math.floor(p[1]! + ((q[1]! - p[1]!) * n) / SAMPLE_M)}`)
  })
  for (let y = Math.floor(Math.min(...ys) - r); y <= Math.floor(Math.max(...ys) + r); y++) {
    for (let x = Math.floor(Math.min(...xs) - r); x <= Math.floor(Math.max(...xs) + r); x++) {
      const isUnder = under.has(`${x}/${y}`)
      if (isUnder || points.some((q, i) => offLeg(points[Math.max(0, i - 1)]!, q, x + 0.5, y + 0.5) <= r)) yield { x, y, isUnder }
    }
  }
}

/** A sample that gets a second look: the line around it, what was taken off its depth (cm), whether there is a tide. */
interface Suspect {
  k: number
  piece: [number, number][]
  correction: number
  tide: boolean
}
/** The server answers others at least this often while a line is looked at. */
const PAUSE_MS = 25

export type GetSeamap = (tiles: TileId[], signal?: AbortSignal) => Promise<Tile[]>
/** Marks this far from the line are looked at (m). */
const MARKS_M = 700

/** Reads depths off tiles; keeps what was worked out about the lakes. */
export class Depths {
  readonly #tiles: SeascapeTiles
  readonly #lakes: Lakes
  readonly #seamap: GetSeamap | undefined

  /** `seamap`: the Seamap tiles by id, for marked channels; none: SEAMAP_ENABLED=false. */
  constructor(tiles: SeascapeTiles, seamap?: GetSeamap) {
    this.#tiles = tiles
    this.#seamap = seamap
    this.#lakes = new Lakes(tiles)
  }

  /** The depths along a line ([lon, lat]). Throws when tiles could not be fetched, or once `signal` is aborted. */
  async along(line: number[][], signal?: AbortSignal): Promise<DepthSamples> {
    const along = distances(line)
    const length = along[along.length - 1]!
    // stored before routes had a longest length, or made from a track: no depth known anywhere
    if (length > LONGEST_LINE_M) return { length, depths: [null, null], uncertainty: [0, 0], marked: [false, false] }
    const wanted = tilesAlong(line, OCEAN_CELL_M, DEPTH_ZOOM)
    const [depthTiles, coverage, seamap, sounded] = await Promise.all([
      this.#tiles.depths(DEPTH_ZOOM, wanted, signal),
      this.#tiles.coverage(tilesAlong(line, 2 * NEAR_M, OVERVIEW_ZOOM), signal),
      this.#seamap?.(tilesAlong(line, MARKS_M, SEAMAP_ZOOM), signal) ?? [],
      this.#tiles.soundings(wanted, signal),
    ])
    const channels = channelsIn(seamap)
    const ships = shipsChannels(seamap)
    const [inMarks, inShips] = [inChannels(channels), inLegs(ships)]
    const between = channels.length || ships.length ? (lon: number, lat: number) => inMarks(lon, lat) || inShips(lon, lat) : null
    const fairways = markedFairways(seamap)
    const marks = fairways.length ? inLegs(fairways) : null
    const bytes = new Map(depthTiles.map((t) => [`${t.x}/${t.y}`, t.data]))
    const surveys = new Surveys(coverage)
    const stones = besideBreakwaters(seamap, STONES_M)

    interface Open {
      depths: Int16Array | null
      lake?: ((x: number, y: number) => boolean) | null
    }
    const open = new Map<string, Open>()
    const tileAt = async (t: TileId): Promise<Open> => {
      const key = `${t.x}/${t.y}`
      let it = open.get(key)
      if (it) return it
      signal?.throwIfAborted()
      const data = bytes.get(key)
      it = { depths: data ? await decodeDepths(data) : null }
      open.set(key, it)
      if (open.size > DECODED) open.delete(open.keys().next().value!)
      return it
    }

    const looks = new Map<string, Int16Array | null>()
    /** The least sounding within `SOUNDED_NEAR_M` of a piece of the line, look by look, or `NONE`. */
    const soundingAt = async (piece: [number, number][], metres: number): Promise<number> => {
      const across = N * LOOKS
      const points = piece.map(([lon, lat]) => [mercatorX(lon, size) * LOOKS, mercatorY(lat, size) * LOOKS])
      const r = (SOUNDED_NEAR_M / metres) * LOOKS
      let least = NONE
      for (const { x, y, isUnder } of cellsNear(points, r)) {
        const [tx, ty] = [Math.floor(x / across), Math.floor(y / across)]
        const key = `${tx}/${ty}`
        let tile = looks.get(key)
        if (tile === undefined) {
          looks.set(key, (tile = sounded.tiles.has(key) ? await sounded.looks(key) : null))
          if (looks.size > UNPACKED) looks.delete(looks.keys().next().value!)
        }
        const v = tile?.[(y - ty * across) * across + x - tx * across] ?? NONE
        if (v < least && (isUnder || !stones(mercatorLon((x + 0.5) / LOOKS, size), mercatorLat((y + 0.5) / LOOKS, size)))) least = v
      }
      return least
    }

    // survey and tide hardly change within 16 pixels (about 400 m)
    const places = new Map<string, { survey: Survey; low: LowWater | null }>()

    const parts = Math.max(1, Math.ceil(length / SAMPLE_M))
    const size = 2 ** DEPTH_ZOOM * N
    const marked: boolean[] = []
    const official: boolean[] = []
    const out: DepthSamples = { length, depths: [], uncertainty: [], marked, sounded: official, ...(sounded.complete ? {} : { incomplete: true }) }
    const cells: number[] = []
    const suspects: Suspect[] = []
    let leg = 1
    let paused = performance.now()
    for (let k = 0; k <= parts; k++) {
      const d = (length * k) / parts
      // a long passage has tens of thousands of samples: other requests come in between
      if (k % 100 === 99 && performance.now() - paused > PAUSE_MS) {
        await setImmediate()
        signal?.throwIfAborted()
        paused = performance.now()
      }
      while (leg < line.length - 1 && along[leg]! < d) leg++
      const [a, b] = [line[leg - 1]!, line[leg]!]
      const legM = along[leg]! - along[leg - 1]!
      const t = legM > 0 ? (d - along[leg - 1]!) / legM : 0
      const lon = a[0]! + (b[0]! - a[0]!) * t
      const lat = a[1]! + (b[1]! - a[1]!) * t
      const px = mercatorX(lon, size)
      const py = mercatorY(lat, size)
      const own = { x: Math.floor(px / N), y: Math.floor(py / N) }
      const [ox, oy] = [Math.floor(px) - own.x * N, Math.floor(py) - own.y * N]
      const tile = await tileAt(own)
      const metres = perDegree(lat)[1] * (360 / size)
      /** The line around the sample, up to halfway to those before and after: what lies between two of them counts too. */
      const around = () => part(line, along, Math.max(0, d - length / parts / 2), Math.min(length, d + length / parts / 2))
      const surveyed = tile.depths?.[oy * N + ox] ?? UNKNOWN
      /**
       * Soundings count alone where there is one: what an old survey says beside it does not. Not where the tile knows no
       * depth: on canals the soundings' level is not the water's.
       */
      const sounding = surveyed !== LAND && surveyed !== UNKNOWN && sounded.tiles.has(`${own.x}/${own.y}`) ? await soundingAt(around(), metres) : NONE
      const isSounded = sounding !== NONE
      const pixel = async (x: number, y: number): Promise<number> => {
        const [tx, ty] = [Math.floor(x / N), Math.floor(y / N)]
        const t = tx === own.x && ty === own.y ? tile : await tileAt({ x: tx, y: ty })
        return t.depths?.[(y - ty * N) * N + x - tx * N] ?? UNKNOWN
      }
      cells.push(0)
      marked.push(false)
      official.push(isSounded)
      const none = () => {
        out.depths.push(null)
        out.uncertainty.push(0)
      }
      const here = isSounded ? sounding : surveyed
      if (here === LAND || here === UNKNOWN) {
        none()
        continue
      }
      const block = `${Math.floor(px / 16)}/${Math.floor(py / 16)}`
      let place = places.get(block)
      if (!place) places.set(block, (place = { survey: surveys.at(lat, lon), low: lowWaterAt(lat, lon) }))
      const { low } = place
      const survey = isSounded ? SOUNDED : place.survey
      cells[k] = survey.cell
      marked[k] = survey.cell > 0 && !!between?.(lon, lat)
      if (tile.lake === undefined) tile.lake = await this.#lakes.inTile(own, tile.depths!)
      const inLake = tile.lake?.(ox, oy) ?? false
      const correction = survey.lowWater ? NO_CORRECTION : correctionFor(low, inLake)
      const tide = !inLake && low !== null && low.value >= TIDELESS_M
      if (!correction || (here === DRYING && !tide)) {
        none()
        continue
      }
      let least = here === DRYING ? 0 : here
      /** Whether the line runs over a pixel. */
      const under = (x: number, y: number) => {
        const piece = around()
        return piece.some((q, i) => {
          const p = piece[Math.max(0, i - 1)]!
          return Array.from({ length: SAMPLE_M + 1 }, (_, n) => n / SAMPLE_M).some((f) => Math.floor(mercatorX(p[0]! + (q[0]! - p[0]!) * f, size)) === x && Math.floor(mercatorY(p[1]! + (q[1]! - p[1]!) * f, size)) === y)
        })
      }
      /** The foot of a breakwater beside the line. A coarse survey does not show one. */
      const isStones = (x: number, y: number) => !survey.cell && stones(mercatorLon(x + 0.5, size), mercatorLat(y + 0.5, size)) && !under(x, y)
      const r = NEAR_M / metres
      let most = here === DRYING ? 0 : here
      let isWall = here === DRYING
      for (let y = Math.floor(py - r); !isSounded && y <= Math.floor(py + r); y++) {
        for (let x = Math.floor(px - r); x <= Math.floor(px + r); x++) {
          const v = await pixel(x, y)
          isWall ||= v === LAND || v === DRYING
          if (v === LAND || v === UNKNOWN || (v === DRYING && !tide)) continue
          const cm = v === DRYING ? 0 : v
          most = Math.max(most, cm)
          if (cm < least && !isStones(x, y)) least = cm
        }
      }
      const depth = least - correction.cm
      if (survey.fine && !isSounded && depth < BELIEVED_CM && (isWall || most - least >= SLOPE_CM)) suspects.push({ k, piece: around(), correction: correction.cm, tide })
      // a fine survey may be older than the marks: the channel it shows close beside them has moved (0.36.0, the Slenk)
      if (!survey.cell && !isSounded && depth < BELIEVED_CM && marks?.(lon, lat)) {
        const reach = MOVED.near / metres
        for (let y = Math.floor(py - reach); y <= py + reach && !marked[k]; y += 2) {
          for (let x = Math.floor(px - reach); x <= px + reach; x += 2) {
            const v = await pixel(x, y)
            if (v >= DRYING || v === UNKNOWN || v < least + MOVED.deeper) continue
            marked[k] = true
            break
          }
        }
      }
      if (survey.cell && depth < BELIEVED_CM && (await landWithin(pixel, px, py, survey.cell / metres))) {
        none()
        continue
      }
      out.depths.push(depth)
      out.uncertainty.push(correction.uncertainty)
    }
    if (suspects.length) await this.#lookAgain(out, suspects, stones, signal)
    dropSpecks(out, cells, length / parts)
    dropFeet(out, cells, length / parts)
    return out
  }

  /**
   * The depths of some samples from finer tiles, the least within `FINE_NEAR_M` of the line: only ever more than before. The coarser tiles keep the
   * shallowest value of each pixel, so a pier 30 m off is water that falls dry right beside the line. A sample stays as it is where the
   * line itself runs over anything but known water; out of reach all do, and the line is worth another look later.
   */
  async #lookAgain(out: DepthSamples, suspects: Suspect[], stones: (lon: number, lat: number) => boolean, signal?: AbortSignal): Promise<void> {
    const wanted = new Map<string, TileId>()
    for (const { piece } of suspects) for (const t of tilesAlong(piece, 2 * FINE_NEAR_M, FINE_ZOOM)) wanted.set(`${t.x}/${t.y}`, t)
    let found: Map<string, Uint8Array | null>
    try {
      found = new Map((await this.#tiles.depths(FINE_ZOOM, [...wanted.values()], signal)).map((t) => [`${t.x}/${t.y}`, t.data]))
    } catch {
      signal?.throwIfAborted()
      out.incomplete = true
      return
    }
    const size = 2 ** FINE_ZOOM * N
    const open = new Map<string, Int16Array | null>()
    for (const { k, piece, correction, tide } of suspects) {
      const points = piece.map(([lon, lat]) => [mercatorX(lon, size), mercatorY(lat, size)])
      const r = FINE_NEAR_M / (perDegree(piece[0]![1])[1] * (360 / size))
      let least = Infinity
      for (const { x, y, isUnder } of cellsNear(points, r)) {
        const [tx, ty] = [Math.floor(x / N), Math.floor(y / N)]
        const key = `${tx}/${ty}`
        let tile = open.get(key)
        if (tile === undefined) {
          signal?.throwIfAborted()
          const data = found.get(key)
          open.set(key, (tile = data ? await decodeDepths(data) : null))
          if (open.size > DECODED) open.delete(open.keys().next().value!)
        }
        const v = tile?.[(y - ty * N) * N + x - tx * N] ?? UNKNOWN
        const isWater = v < UNKNOWN || (v === DRYING && tide)
        if (isUnder && !isWater) {
          least = Infinity
          break
        }
        const cm = v === DRYING ? 0 : v
        if (isWater && cm < least && (isUnder || !stones(mercatorLon(x + 0.5, size), mercatorLat(y + 0.5, size)))) least = cm
      }
      if (least < Infinity) out.depths[k] = Math.max(out.depths[k]!, least - correction)
    }
  }
}

/** Whether the depth of a sample counts: not a coarse survey's banks between the marks of a channel, or the walls of a lock or bridge. */
export function believed(samples: DepthSamples, draft: number, beside: Beside[] = []): (i: number) => boolean {
  const { length, depths, uncertainty } = samples
  const n = depths.length
  const step = n > 1 ? length / (n - 1) : 0
  const need = Math.round(draft * 100)
  const near = new Uint8Array(n)
  for (const { at, reach } of beside) if (step) near.fill(1, Math.max(0, Math.ceil((at - reach) / step)), Math.max(0, Math.floor((at + reach) / step) + 1))
  const little = (i: number) => depths[i] != null && depths[i]! < need + SPARE_M * 100 + uncertainty[i]!
  for (const { at, reach, outer } of beside) {
    if (!step || !outer) continue
    for (const way of [-1, 1]) {
      const edge = way < 0 ? Math.max(0, Math.ceil((at - reach) / step)) : Math.min(n - 1, Math.floor((at + reach) / step))
      const less = (i: number) => i >= 0 && i < n && (depths[i] == null || little(i))
      // one stretch after the other, those less than JOIN_M apart (0.36.0: the lake side of Kornwerderzand)
      for (let end = edge; ; ) {
        let from = end
        while (from >= 0 && from < n && !less(from) && Math.abs(from - end) * step < JOIN_M) from += way
        if (!less(from)) break
        let to = from
        while (less(to + way)) to += way
        if (Math.abs(to + way - edge) * step > outer) break
        for (let k = edge; k !== to + way; k += way) near[k] = 1
        end = to + way
      }
    }
  }
  return (i) => depths[i] != null && !((!!samples.marked?.[i] || near[i] === 1) && little(i))
}

/** Runs of samples, those less than JOIN_M apart as one; never across a `blocked` one. */
function runsOf(n: number, step: number, is: (i: number) => boolean, blocked: (i: number) => boolean = () => false): [number, number][] {
  const out: [number, number][] = []
  let apart = true
  for (let i = 0; i < n; i++) {
    if (blocked(i)) apart = true
    else if (is(i)) {
      const last = out[out.length - 1]
      if (last && !apart && (i - last[1] - 1) * step < JOIN_M) last[1] = i
      else out.push([i, i])
      apart = false
    }
  }
  return out
}

/**
 * Samples that are too shallow for less than 100 m within 1 km of the harbour at an end, by a survey alone (owner, 2026-12-27: Harlingen, where the
 * official soundings end in the entrance at 6 m and an old survey goes on with 1.4): marked, but no alarm and no part of the
 * water by departure. An official sounding is believed there too, and a longer stretch: the bar before a harbour.
 */
export function unsureAt(samples: DepthSamples, draft: number, beside: Beside[] = []): Uint8Array {
  const { length, depths, sounded } = samples
  const n = depths.length
  const unsure = new Uint8Array(n)
  const harbours = beside.filter((b) => b.harbour)
  if (!harbours.length || n < 2 || !sounded?.length) return unsure
  const step = length / (n - 1)
  const need = Math.round(draft * 100)
  const counts = believed(samples, draft, beside)
  const shallow = (i: number) => depths[i] != null && depths[i]! < need && counts(i)
  for (const [a, b] of runsOf(n, step, shallow)) {
    if ((b - a + 1) * step >= UNSURE.shorter) continue
    if (!harbours.some(({ at, reach }) => Math.max(Math.abs(a * step - at), Math.abs(b * step - at)) <= reach + UNSURE.further)) continue
    let official = false
    for (let i = a; i <= b; i++) official ||= shallow(i) && sounded[i] !== false
    if (official) continue
    for (let i = a; i <= b; i++) if (shallow(i)) unsure[i] = 1
  }
  return unsure
}

/** Where the water is tight or too shallow for a draft (m), in route order, and how much of the line has no depth (m). */
export function stretches(samples: DepthSamples, draft: number, beside: Beside[] = []): { stretches: Stretch[]; noDepth: number } {
  const { length, depths, uncertainty } = samples
  const n = depths.length
  const step = n > 1 ? length / (n - 1) : 0
  const need = Math.round(draft * 100)
  const counts = believed(samples, draft, beside)
  const unsure = unsureAt(samples, draft, beside)
  const kindOf = (i: number): Stretch['kind'] | null => {
    const d = depths[i]
    if (d == null || !counts(i)) return null
    return d < need ? (unsure[i] ? 'unsure' : 'shallow') : d < need + SPARE_M * 100 + uncertainty[i]! ? 'tight' : null
  }
  const kinds = depths.map((_, i) => kindOf(i))
  // each sample stands for half a step to both sides
  const from = (i: number) => Math.max(0, (i - 0.5) * step)
  const to = (i: number) => Math.min(length, (i + 0.5) * step)
  const runs = (kind: Stretch['kind'], taken?: Uint8Array) => runsOf(n, step, (i) => kinds[i] === kind, (i) => !!taken?.[i])
  const shallow = runs('shallow')
  const doubtful = runs('unsure')
  // what a too shallow stretch covers is not tight as well
  const taken = new Uint8Array(n)
  for (const [a, b] of [...shallow, ...doubtful]) taken.fill(1, a, b + 1)
  const tight = runs('tight', taken).filter(([a, b]) => to(b) - from(a) >= SHORTEST_TIGHT_M)
  const stretch = (kind: Stretch['kind'], [a, b]: [number, number]): Stretch => {
    let at = a
    for (let i = a; i <= b; i++) if (depths[i] != null && (depths[at] == null || depths[i]! < depths[at]!)) at = i
    const known = depths.slice(a, b + 1).filter((d): d is number => d != null).sort((x, y) => x - y)
    return { kind, from: from(a), to: to(b), depth: depths[at]! / 100, depthAt: at * step, usual: known[Math.floor(known.length / 2)]! / 100 }
  }
  const missing = depths.reduce((sum: number, _, i) => (!counts(i) ? sum + to(i) - from(i) : sum), 0)
  return {
    stretches: [...shallow.map((r) => stretch('shallow', r)), ...doubtful.map((r) => stretch('unsure', r)), ...tight.map((r) => stretch('tight', r))].sort((a, b) => a.from - b.from),
    noDepth: missing,
  }
}
