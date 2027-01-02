import { distances } from '../geo/line.ts'
import { mercatorLat, mercatorLon, type Tile } from '../geo/tiles.ts'
import type { Listing } from '../registers/register.ts'
import { cardinalsIn, safeWaterIn, wideFairwaysIn } from '../seamap/channels.ts'
import { fairwayCells } from '../seamap/fairway-areas.ts'
import { schemesIn } from '../seamap/schemes.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import type { GetSeamap } from '../seascape/along.ts'
import type { SeascapeTiles } from '../seascape/tiles.ts'
import { Canals } from './canals.ts'
import { areaAround, depthGrid, type Area, type Grid } from './grid.ts'
import { atHighWater } from './highwater.ts'
import { closedOn, type Blocker, type Detour, type SuggestedRoute } from './route.ts'
import { Router } from './router.ts'
import { KEPT_IN_M, LASTS, MOST_BLOCKERS, RECOMMENDED, savesEnough, SHORTEST, THROUGH_RED, UNSURE_WAY } from './rules.ts'
import { UNKNOWN } from '../seascape/tiles.ts'
import { Schemes } from './schemes.ts'
import { Search } from './search.ts'
import { Steps } from './steps.ts'

/**
 * Suggested routes on open water (release 0.33, owner's decisions 2026-12-24): one line, or two when a much shorter one
 * exists. Where nothing is deep enough a way is shown nevertheless, as briefly through too shallow water as possible, also to a harbour
 * only reached at high water, rather than to deep water elsewhere (`MOVED_FOR_DEPTH_M`). Each line
 * is then compared with the Seamap tiles along it, and searched again until it keeps away from mapped rocks and stays off
 * the map's land and breakwaters, the wrong side of cardinal marks and areas with entry prohibited; round those with entry restricted where that is not far (a firing range, open at times, is crossed). Where the depths show no way, it follows channels marked in red and
 * green (seamap/channels.ts, owner's decision 2026-12-24). What is tight or too shallow is not said here: "On the way" does, for the line as it is.
 * Through locks, canals and under bridges it goes on over the network of canals.ts (release 0.34).
 * What is out of service now by an official register closes its way for the first route; the way through is offered beside it where it is
 * much shorter (owner's decision 2026-12-27). A long way round because of a bridge too low or a closed lock is explained (`Detour`).
 * What is put right on the first route afterwards: steps.ts. The search itself: search.ts.
 * A suggestion to check on a chart, never for navigation.
 */
export type Suggestion =
  /** shallow: no way without too shallow water. `moved`: how far each end lies from where it was asked for (m). */
  | { status: 'ok' | 'shallow'; routes: SuggestedRoute[]; moved: [number, number]; detour?: Detour }
  /** no_way: separate waters (a dam, a bridge too low, a lock not worked: `blockers`); no_water: none near an end; too_far: beyond the largest area. */
  | { status: 'no_way' | 'no_water' | 'too_far'; blockers?: Blocker[] }

export interface SuggestOptions {
  tiles: SeascapeTiles
  /** The Seamap tiles by id; none: rocks and the map's land are not checked. */
  seamap?: GetSeamap | undefined
  /** Those of a whole area at zoom 11, for the canals; none: open water only. */
  waterways?: GetSeamap | undefined
  /** The bridges and locks of official registers in a box (west, south, east, north), with the canals. */
  register?: ((box: [number, number, number, number]) => Promise<Listing[]>) | undefined
  /** The boat's draft (m). */
  draft: number
  /** m; null or left out: not known. */
  airHeight?: number | null
  beam?: number | null
  signal?: AbortSignal | undefined
  /** The way so far, from `from` to `to`, to look at meanwhile: each line of the first search, then those a later step has taken. Nothing depends on it. */
  sofar?: ((line: [number, number][]) => void) | undefined
}

export async function suggestRoutes(from: number[], to: number[], opts: SuggestOptions): Promise<Suggestion> {
  const area = areaAround(from, to)
  if (!area) return { status: 'too_far' }
  const n = 2 ** WATERWAYS_ZOOM
  const box: [number, number, number, number] = [mercatorLon(area.x, n), mercatorLat(area.y + area.rows, n), mercatorLon(area.x + area.columns, n), mercatorLat(area.y, n)]
  const [grid, canals, register] = await Promise.all([depthGrid(opts.tiles, area, opts.signal), canalTiles(area, opts), opts.register?.(box)])
  return suggestOn(grid, from, to, opts, canals, register)
}

async function canalTiles(area: Area, { waterways, signal }: SuggestOptions): Promise<Tile[] | null> {
  if (!waterways) return null
  const wanted = Array.from({ length: area.columns * area.rows }, (_, i) => ({ x: area.x + (i % area.columns), y: area.y + Math.floor(i / area.columns) }))
  try {
    return await waterways(wanted, signal)
  } catch (err) {
    if (signal?.aborted) throw err
    // out of reach: open water only, as for the rocks
    return null
  }
}

type OnGrid = Omit<SuggestOptions, 'tiles' | 'waterways' | 'register'>
/** `back`: the boat goes from `to` to `from`. */
type OneWay = OnGrid & { back: boolean }

/**
 * The same on a grid that is there (tests). `canals`: the Seamap tiles of its area at zoom 11. A route is saved once and sailed both ways (owner, 2026-12-28), so there and back it is the same line:
 * always worked out from its western end. Only the traffic in a separation scheme tells the two apart.
 */
export async function suggestOn(grid: Grid, from: number[], to: number[], opts: OnGrid, canals: Tile[] | null = null, register?: Listing[]): Promise<Suggestion> {
  const back = from[0]! > to[0]! || (from[0] === to[0] && from[1]! > to[1]!)
  if (!back) return fromWest(grid, from, to, { ...opts, back }, canals, register)
  const found = await fromWest(grid, to, from, { ...opts, back, sofar: opts.sofar && ((line) => opts.sofar!(line.toReversed())) }, canals, register)
  if (!('routes' in found)) return found.blockers ? { ...found, blockers: found.blockers.toReversed() } : found
  const { detour, moved } = found
  return { ...found, routes: found.routes.map(turned), moved: [moved[1], moved[0]], ...(detour ? { detour: { ...detour, blockers: detour.blockers.toReversed() } } : {}) }
}

/** The same route the other way. */
function turned(route: SuggestedRoute): SuggestedRoute {
  const { passed: p, line } = route
  return { ...route, line: line.toReversed(), passed: p && { ...p, locks: p.locks.toReversed(), bridges: p.bridges.toReversed(), closedLocks: p.closedLocks.toReversed() } }
}

async function fromWest(grid: Grid, from: number[], to: number[], opts: OneWay, canals: Tile[] | null, register: Listing[] | undefined): Promise<Suggestion> {
  const through = await searchOn(grid, from, to, opts, canals, register, false)
  const short = 'routes' in through.found ? through.found.routes[0]! : null
  const blockers = short ? closedOn(short) : []
  // nothing out of service on it: the usual case, without a second search
  if (!short || !blockers.length) return explained(through)
  const round = await searchOn(grid, from, to, opts, canals, register, true)
  /** From somewhere else, as on the far side of the closed bridge, it is no way round. */
  const elsewhere = ({ line }: SuggestedRoute) => [0, -1].some((end) => distances([line.at(end)!, short.line.at(end)!])[1]! > grid.cellM)
  // no way round, or only through too shallow water
  if (!('routes' in round.found) || (round.found.status === 'shallow' && through.found.status === 'ok') || elsewhere(round.found.routes[0]!)) return { ...through.found, routes: [{ ...short, kind: 'short' }] } as Suggestion
  const best = round.found.routes[0]!
  const longer = best.length - short.length
  if (longer < savesEnough(best.length) || blockers.length > MOST_BLOCKERS) return explained(round)
  return { ...round.found, routes: [{ ...best, kind: 'round' }, { ...short, kind: 'short' }], detour: { longer, blockers } }
}

interface Searched {
  found: Suggestion
  /** What a single route goes round for good; looked for only when it is the answer. */
  detour?: () => Promise<Detour | null>
}

async function explained({ found, detour }: Searched): Promise<Suggestion> {
  const why = 'routes' in found && found.routes.length === 1 ? await detour?.() : null
  return why ? ({ ...found, detour: why } as Suggestion) : found
}

/** `closing`: nothing out of service is passed. */
async function searchOn(grid: Grid, from: number[], to: number[], opts: OneWay, canals: Tile[] | null, register: Listing[] | undefined, closing: boolean, raised = false): Promise<Searched> {
  const router = new Router(grid, opts.draft)
  router.schemes = canals && Schemes.on(grid, schemesIn(canals, WATERWAYS_ZOOM), opts.back)
  const asked: [number, number] = [grid.cellAt(from[0]!, from[1]!), grid.cellAt(to[0]!, to[1]!)]
  if (asked[0] < 0 || asked[1] < 0) return { found: { status: 'too_far' } }
  let nothing: 'no_way' | 'no_water' = 'no_way'
  /** A line from cell to cell, its ends exactly where they were asked for unless they had to be moved. */
  const places = (cells: number[]): [number, number][] =>
    cells.map((cell, i) => {
      const end = i === 0 ? 0 : i === cells.length - 1 ? 1 : null
      return end !== null && cell === asked[end] ? ([from, to][end]!.slice(0, 2) as [number, number]) : grid.placeOf(cell)
    })
  const network = canals ? new Canals(router, canals, { airHeight: opts.airHeight ?? null, beam: opts.beam ?? null }, register, closing) : null
  const search = new Search(router, opts, places, asked, network, cardinalsIn(canals ?? [], WATERWAYS_ZOOM), canals && wideFairwaysIn(canals, WATERWAYS_ZOOM), canals ? fairwayCells(canals, WATERWAYS_ZOOM, grid) : new Set(), safeWaterIn(canals ?? [], WATERWAYS_ZOOM))
  await search.findChannels(from, to)
  // rather through shallow water than right past rocks or through an area with entry prohibited (sailor review, 2026-12-24: Stralsund to Vitte)
  for (const last of LASTS) {
    const tidal = search.movedForDepth(last)
    for (const costs of tidal.length ? [THROUGH_RED, RECOMMENDED] : [RECOMMENDED, THROUGH_RED]) {
      const ends = search.ends(costs, last)
      nothing = ends === 'none' ? 'no_water' : 'no_way'
      if (typeof ends === 'string') continue
      const crossing = await search.route('recommended', ends, costs, last)
      if (!crossing) continue
      if (costs === RECOMMENDED) {
        // water of unknown depth is no better than water known to be shallow, away from marks (Amrum, La Rochelle)
        const unsure = (line: [number, number][], which: (d: number) => boolean) => line.slice(1).reduce((sum, b, k) => {
          const a = line[k]!, m = distances([a, b])[1]!, n = Math.max(1, Math.round(m / 30))
          let c = 0
          for (let i = 0; i < n; i++) { const cell = grid.cellAt(a[0] + ((b[0] - a[0]) * (i + 0.5)) / n, a[1] + ((b[1] - a[1]) * (i + 0.5)) / n); if (cell >= 0 && which(grid.depth[cell]!) && !router.channel[cell] && !router.marked[cell]) c++ }
          return sum + (c / n) * m
        }, 0)
        const unknown = unsure(crossing.line, (d) => d === UNKNOWN) - (crossing.passed?.canals ?? 0)
        if (unknown > UNSURE_WAY.most) {
          const e = search.ends(THROUGH_RED, last)
          const other = typeof e === 'string' ? null : await search.route('recommended', e, THROUGH_RED, last)
          const all = other && unsure(other.line, (d) => d === UNKNOWN || d < opts.draft * 100)
          if (other && (other.length < crossing.length * UNSURE_WAY.shorter || (all! < unknown / 2 && other.length < crossing.length * UNSURE_WAY.longer))) continue
        }
      }
      const steps = new Steps(search, ends, costs, last)
      const found = await steps.roundSchemes(crossing)
      if (found !== crossing) opts.sofar?.(found.line)
      if (tidal.length && costs === THROUGH_RED && !raised) {
        const high = atHighWater(grid, found.line, tidal.map((end) => found.line.at(-end)!), opts.draft)
        const there = high && (await searchOn(high, from, to, opts, canals, register, closing, true))
        // a harbour too shallow at the lowest tide (highwater.ts): so it stays then
        if (there && 'routes' in there.found) return { ...there, found: { ...there.found, status: 'shallow' } }
      }
      const best = await steps.run(found, opts.sofar)
      const routes = [best]
      const enough = savesEnough(best.length)
      // straight across land it would not save enough: not looked for
      const least = distances([best.line[0]!, best.line.at(-1)!])[1]! * 0.99
      const shortest = best.length - least < enough ? null : await search.route('shortest', ends, SHORTEST, last)
      // a skipper may cut across a bar, but it is not suggested, not as the shortest way either (owner, 2026-12-31)
      const short = shortest && !steps.overBarAgain(shortest, best) ? shortest : null
      if (short && best.length - short.length >= enough) {
        const slope = costs === RECOMMENDED ? await search.overSlope(short, best, last) : null
        // nor does a shorter way over the edge of a bank leave a fairway (Conwy)
        const over = slope && search.obstacles.inFairwaysM(slope.line) < search.obstacles.inFairwaysM(best.line) - KEPT_IN_M ? null : slope
        if (over) routes.splice(0, 1, { ...over, kind: 'short' }, { ...best, kind: 'round' })
        else routes.push(short)
      }
      const moved = (end: 0 | 1, place: number[]) => (ends[end] === asked[end] ? 0 : distances([place, router.placeOf(ends[end])])[1]!)
      return {
        found: { status: costs === RECOMMENDED ? 'ok' : 'shallow', routes, moved: [moved(0, from), moved(1, to)] },
        detour: () => search.detour(best, ends, costs, last),
      }
    }
  }
  const blockers = nothing === 'no_way' && !closing ? await search.blockers() : []
  return { found: { status: nothing, ...(blockers.length ? { blockers } : {}) } }
}
