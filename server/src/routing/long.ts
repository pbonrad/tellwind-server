import { distances, nearestOn, part } from '../geo/line.ts'
import { seaAt, seaNear } from '../geo/seas.ts'
import { ROUGH } from './rules.ts'
import { together, type SuggestedRoute, type Suggestion } from './suggest.ts'

type Place = [number, number]

/** What a long passage is being worked out with now: `done` of `of` parts, or stretches across a split. */
export interface Progress {
  step: 'plan' | 'parts' | 'smoothing' | 'depths'
  done: number
  of: number
  /** The sea the first part still under way crosses, to read (owner, 2026-12-31: need not be exact); null: not known. */
  place: string | null
}

export interface LongSteps {
  /** The places to split at (rough.ts); null: none. */
  plan(): Promise<{ spots: Place[] } | null>
  /** The exact search; all parts are asked for at once, how many run at a time is not decided here. */
  search(from: Place, to: Place): Promise<Suggestion>
  progress(now: Progress): void
}

/** Of the middle of a part, else of an end, else the nearest. */
const seaOf = (a: Place, b: Place) => seaAt([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]) ?? seaAt(b) ?? seaAt(a) ?? seaNear(b)

const same = (a: Place, b: Place) => distances([a, b])[1]! < 1

/**
 * A passage too long for one search, as one route (31 December 2026): split at spots in open water, its parts worked out by themselves, joined,
 * and the way across each split worked out once more, so that no bend stays there. One route only: a second one beside it would have to be the same all along.
 */
export async function longRoute(from: Place, to: Place, steps: LongSteps): Promise<Suggestion> {
  steps.progress({ step: 'plan', done: 0, of: 1, place: null })
  const plan = await steps.plan()
  if (!plan) return { status: 'too_far' }
  const counted = async (step: Progress['step'], pairs: [Place, Place][]) => {
    const left = new Set(pairs.keys())
    const tell = () => {
      const [first] = left
      steps.progress({ step, done: pairs.length - left.size, of: pairs.length, place: step === 'parts' && first !== undefined ? seaOf(...pairs[first]!) : null })
    }
    tell()
    return Promise.all(
      pairs.map(async ([a, b], k) => {
        const found = await steps.search(a, b)
        left.delete(k)
        tell()
        return found
      }),
    )
  }
  const places = [from, ...plan.spots, to]
  const parts = await counted('parts', places.slice(1).map((p, k) => [places[k]!, p]))
  // an end moved to better water at a spot: the next part goes on from there
  for (let k = 1; k < parts.length; k++) {
    const [before, after] = [parts[k - 1]!, parts[k]!]
    if (!('routes' in before) || !('routes' in after)) continue
    const end = before.routes[0]!.line.at(-1)!
    if (!same(end, after.routes[0]!.line[0]!)) parts[k] = await steps.search(end, places[k + 1]!)
  }
  const routes: SuggestedRoute[] = []
  for (const [k, p] of parts.entries()) {
    if (!('routes' in p)) {
      // the harbour's own reason says more than that it is far
      if (p.blockers?.length || (p.status === 'no_water' && (k === 0 || k === parts.length - 1))) return p
      return { status: 'too_far' }
    }
    const route = p.routes[0]!
    if (k && !same(routes.at(-1)!.line.at(-1)!, route.line[0]!)) return { status: 'too_far' }
    routes.push(route)
  }
  const joined = together(routes)
  const pairs = stretchesOf(routes, joined.line)
  const smoothed = pairs.length ? await counted('smoothing', pairs.map(({ a, b }) => [a.place, b.place])) : []
  const line = smooth(joined.line, pairs, smoothed.map((s) => better(s, joined)))
  const known = parts as Extract<Suggestion, { routes: unknown }>[]
  return {
    status: known.some((p) => p.status === 'shallow') ? 'shallow' : 'ok',
    routes: [{ ...joined, line, length: distances(line).at(-1)!, passed: joined.passed && onLine(joined.passed, line) }],
    moved: [known[0]!.moved[0], known.at(-1)!.moved[1]],
  }
}

interface Stretch {
  a: { d: number; place: Place }
  b: { d: number; place: Place }
}

/** The way around each split, from the line's start (m); they never overlap, so that all can be worked out at once. */
function stretchesOf(routes: SuggestedRoute[], line: Place[]): Stretch[] {
  const along = distances(line)
  const splits: number[] = []
  let sum = 0
  for (const r of routes.slice(0, -1)) splits.push((sum += distances(r.line).at(-1)!))
  const place = (d: number) => ({ d, place: part(line, along, d, d)[0]! })
  return splits.map((d, k) => {
    const before = k ? (d - splits[k - 1]!) * ROUGH.half : d
    const after = k < splits.length - 1 ? (splits[k + 1]! - d) * ROUGH.half : along.at(-1)! - d
    return { a: place(d - Math.min(ROUGH.seam, before)), b: place(d + Math.min(ROUGH.seam, after)) }
  })
}

/** The way found across a split where it gives nothing up; null: the old one stays. Its length is compared in `smooth`. */
function better(found: Suggestion, joined: SuggestedRoute): SuggestedRoute | null {
  if (found.status !== 'ok') return null
  const route = found.routes[0]!
  // through a lock or under a bridge: the parts have counted theirs
  if (route.kind !== 'recommended' || route.passed?.locks.length || route.passed?.bridges.length || route.passed?.closedLocks.length) return null
  if (route.prohibited && !joined.prohibited) return null
  if (route.clearOfRocks === null ? joined.clearOfRocks !== null : route.clearOfRocks < (joined.clearOfRocks ?? 0)) return null
  return route
}

function smooth(line: Place[], stretches: Stretch[], found: (SuggestedRoute | null)[]): Place[] {
  const along = distances(line)
  const out: Place[] = []
  let done = -1
  stretches.forEach(({ a, b }, k) => {
    const route = found[k]
    // the turn at the split hides a little length
    if (!route || route.length > b.d - a.d + ROUGH.spared || !same(route.line[0]!, a.place) || !same(route.line.at(-1)!, b.place)) return
    out.push(...line.filter((_, i) => along[i]! > done && along[i]! < a.d), ...route.line)
    done = b.d
  })
  out.push(...line.filter((_, i) => along[i]! > done))
  return out
}

/** Only the bridges and closed locks the line still passes. */
function onLine(passed: NonNullable<SuggestedRoute['passed']>, line: Place[]): NonNullable<SuggestedRoute['passed']> {
  const near = ({ at }: { at: Place }) => line.some((b, k) => k > 0 && nearestOn(line[k - 1]!, b, at).off < ROUGH.passes)
  return { ...passed, bridges: passed.bridges.filter(near), closedLocks: passed.closedLocks.filter(near) }
}
