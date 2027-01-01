import { describe, expect, it } from 'vitest'
import { distances } from '../src/geo/line.ts'
import { longRoute, type Progress } from '../src/routing/long.ts'
import type { SuggestedRoute } from '../src/routing/route.ts'
import type { Suggestion } from '../src/routing/suggest.ts'

/** A long passage put together from its parts, with searches made up: each a straight line. */
type Place = [number, number]
const FROM: Place = [3, 54]
const TO: Place = [6, 54]
const SPOTS: Place[] = [[4, 54.05], [5, 54]]
const ROUGH: Place[] = [[3.02, 54.01], [3.5, 54.1], SPOTS[0]!, [4.5, 53.9], SPOTS[1]!, [5.98, 54.01]]
const none = { canals: 0, narrow: 0, locks: [], bridges: [], closedLocks: [] }

const found = (line: Place[], more: Partial<SuggestedRoute> = {}, status: 'ok' | 'shallow' = 'ok', moved: [number, number] = [0, 0]): Suggestion => ({
  status,
  routes: [{ kind: 'recommended', line, length: distances(line).at(-1)!, clearOfRocks: 100, prohibited: false, passed: none, ...more }],
  moved,
})
const key = (p: Place) => p.map((v) => v.toFixed(3)).join()

/** `answers`: by where the search starts; the others straight. */
async function run(answers: Record<string, (a: Place, b: Place) => Suggestion> = {}, spots: Place[] | null = SPOTS) {
  const asked: [Place, Place][] = []
  const told: Progress[] = []
  const result = await longRoute(FROM, TO, {
    plan: async () => spots && { spots, line: ROUGH },
    search: async (a, b) => {
      asked.push([a, b])
      return (answers[key(a)] ?? ((p, q) => found([p, q])))(a, b)
    },
    progress: (p) => told.push(p),
  })
  return { result, asked, told, route: 'routes' in result ? result.routes[0]! : null }
}

describe('a long passage from its parts', () => {
  it('one line without a gap; the bend at a split is smoothed away', async () => {
    const { result, route, asked, told } = await run()
    expect(result).toMatchObject({ status: 'ok', moved: [0, 0] })
    expect(asked).toHaveLength(5)
    expect(route!.line[0]).toEqual(FROM)
    expect(route!.line.at(-1)).toEqual(TO)
    // no corner at the split any more, but where the way across it begins and ends
    expect(route!.line.map(key)).not.toContain(key(SPOTS[0]!))
    expect(route!.length).toBeLessThan(distances([FROM, ...SPOTS, TO]).at(-1)!)
    expect(route!.length).toBeCloseTo(distances(route!.line).at(-1)!, 3)
    expect(told[0]).toEqual({ step: 'plan', done: 0, of: 1, place: null, line: null })
    expect(told.filter((p) => p.step === 'parts').map((p) => p.done)).toEqual([0, 1, 2, 3])
    expect(told.filter((p) => p.step === 'parts').map((p) => p.place)).toEqual(['North Sea', 'North Sea', 'North Sea', null])
    expect(told.at(-1)).toMatchObject({ step: 'smoothing', done: 2, of: 2, place: null })
  })

  it('the way as far as it is known: rough at first, exact where a part is done, without a gap', async () => {
    const { told } = await run()
    const lines = told.filter((p) => p.step === 'parts').map((p) => p.line!.map(key))
    expect(lines[0]).toEqual(ROUGH.map(key))
    expect(lines[1]).toEqual([FROM, ...ROUGH.slice(2)].map(key))
    expect(lines[2]).toEqual([FROM, SPOTS[0]!, ...ROUGH.slice(4)].map(key))
    expect(lines[3]).toEqual([FROM, ...SPOTS, TO].map(key))
    expect(told.at(-1)!.line!.map(key)).toEqual(lines[3])
    // a part without a way leaves its rough piece
    const failed = (await run({ [key(FROM)]: () => ({ status: 'no_way' }) })).told.filter((p) => p.step === 'parts')
    expect(failed.at(-1)!.line!.map(key)).toEqual([...ROUGH.slice(0, 3), SPOTS[1]!, TO].map(key))
  })

  it('a way across a split that is longer, closer to rocks, too shallow or prohibited is not taken', async () => {
    const parts = new Set([FROM, ...SPOTS].map(key))
    const across = async (more: Partial<SuggestedRoute>, status: 'ok' | 'shallow' = 'ok', detour = false) => {
      const answers = new Proxy({}, { get: (_, k: string) => (parts.has(k) ? undefined : (a: Place, b: Place) => found(detour ? [a, [a[0], a[1] + 0.2], b] : [a, b], more, status)) })
      return (await run(answers)).route!.line.map(key)
    }
    expect(await across({})).not.toContain(key(SPOTS[0]!))
    for (const line of [await across({ clearOfRocks: 50 }), await across({ prohibited: true }), await across({}, 'shallow'), await across({}, 'ok', true)]) expect(line).toEqual([FROM, ...SPOTS, TO].map(key))
  })

  it('a part whose end had to be moved: the next goes on from there', async () => {
    const moved: Place = [4.02, 54.06]
    const { route, asked } = await run({ [key(FROM)]: (a) => found([a, moved], {}, 'ok', [0, 1700]) })
    expect(asked).toContainEqual([moved, SPOTS[1]])
    const steps = route!.line.slice(1).map((p, k) => distances([route!.line[k]!, p])[1]!)
    expect(Math.min(...steps)).toBeGreaterThan(1)
  })

  it('says what its parts say: shallow, prohibited, rocks, locks, where the ends lie', async () => {
    const lock = { name: 'Lock', closure: null, at: [3.05, 54.0025] as Place }
    const { result, route } = await run({ [key(FROM)]: (a, b) => found([a, b], { clearOfRocks: 50, passed: { ...none, locks: [{ name: 'Lock' }], closedLocks: [lock, { ...lock, at: [3.05, 54.3] }] } }, 'shallow', [120, 0]) })
    expect(result).toMatchObject({ status: 'shallow', moved: [120, 0] })
    expect(route).toMatchObject({ clearOfRocks: 50, passed: { locks: [{ name: 'Lock' }], closedLocks: [lock] } })
  })

  it('too far without spots or a way for a part; a bridge too low at the start is named', async () => {
    expect((await run({}, null)).result).toEqual({ status: 'too_far' })
    expect((await run({ [key(SPOTS[0]!)]: () => ({ status: 'no_way' }) })).result).toEqual({ status: 'too_far' })
    const blockers = [{ kind: 'bridge' as const, name: 'Low', clearance: 3, closure: null, at: FROM }]
    expect((await run({ [key(FROM)]: () => ({ status: 'no_way', blockers }) })).result).toEqual({ status: 'no_way', blockers })
    expect((await run({ [key(SPOTS[1]!)]: () => ({ status: 'no_water' }) })).result).toEqual({ status: 'no_water' })
  })

  it('one part only: nothing to smooth', async () => {
    const { route, asked } = await run({}, [])
    expect(asked).toHaveLength(1)
    expect(route!.line).toEqual([FROM, TO])
  })
})
