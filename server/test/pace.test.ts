import { describe, expect, it } from 'vitest'
import { LEAST_SPEED, plainClock, routeClock, type ClockOptions, type Stop } from '../src/planned/pace.ts'
import { BRIDGE_S, LOCK_S, stopsOf } from '../src/planned/stops.ts'
import { departures } from '../src/planned/departures.ts'
import { waterAlong } from '../src/planned/water.ts'
import { passage, routePoints, type RoutePoint } from '../src/planned/weather.ts'
import { KNOT } from '../src/tracks/params.ts'
import type { ForecastSeries } from '../src/weather/provider.ts'
import { weatherValues } from './helpers/weather.ts'

const HOUR = 3_600_000
const NOW = Date.UTC(2026, 5, 21, 10)
const NM = 1852
const [NORTH, EAST] = [0, Math.PI / 2]
const speed = 5 * KNOT

/** Points a mile apart, each with the course sailed from it. */
const way = (courses: number[]): RoutePoint[] => courses.map((bearing, i) => ({ lat: 54 + i / 60, lon: 10, along: i * NM, bearing }))
const straight = (nm: number) => way(Array.from({ length: nm + 1 }, () => NORTH))
/** A current in knots and where it flows to, by point and hour; null: unknown. */
const series = (points: RoutePoint[], at: (point: number, hour: number) => [number, number] | null, hours = 48): ForecastSeries => {
  const times = Array.from({ length: hours }, (_, h) => new Date(NOW + h * HOUR))
  return {
    times,
    points: points.map((_, p) => times.map((t, h) => {
      const c = at(p, h)
      return { ...weatherValues(t, { waterCurrent: c && { drift: c[0] * KNOT, set: c[1] } }), precipitation: null }
    })),
  }
}
const leave = (points: RoutePoint[], s: ForecastSeries | null, opts: Partial<ClockOptions> = {}, depart = NOW) => routeClock(points, s, { speed, reverse: false, ...opts }).leave(depart)
const hours = (p: { seconds: number }) => p.seconds / 3600
const lock = (along: number, seconds = LOCK_S): Stop => ({ along, kind: 'lock', seconds, ids: ['l'] })

describe('the passage\'s clock (owner 2026-12-27)', () => {
  it('with the current, against it, and the other way round', () => {
    const points = straight(20)
    const s = series(points, () => [1.5, NORTH])
    expect(hours(leave(points, s))).toBeCloseTo(20 / 6.5, 3)
    expect(hours(leave(points, s, { reverse: true }))).toBeCloseTo(20 / 3.5, 3)
    const p = leave(points, s)
    expect(p.current / 3600).toBeCloseTo(20 / 6.5 - 4, 3)
    expect(p.known).toBeCloseTo(1, 6)
    expect(p.against).toBeNull()
    expect(p.at(6.5 * NM) / 3600).toBeCloseTo(1, 3)
    expect(p.alongAt(3600)).toBeCloseTo(6.5 * NM, 0)
  })

  it('no current known, none at all, or no forecast: the plain speed', () => {
    const points = straight(20)
    for (const s of [null, series(points, () => null), series(points, () => [0, NORTH])]) {
      expect(hours(leave(points, s))).toBeCloseTo(4, 6)
      expect(leave(points, s).current).toBeCloseTo(0, 6)
    }
    expect(leave(points, null).known).toBe(0)
    expect(routeClock(points, null, { speed, reverse: false }).current).toBe(false)
    expect(routeClock(points, series(points, () => null), { speed, reverse: false }).current).toBe(true)
  })

  it('a steady current across costs what it takes to hold the course', () => {
    const points = straight(20)
    expect(hours(leave(points, series(points, () => [3, EAST])))).toBeCloseTo(20 / 4, 3)
  })

  it('a tide that sets the boat one way and back costs next to nothing on a crossing; in a winding channel it does', () => {
    const across = (p: number, h: number): [number, number] => [3, h < 2 ? EAST : EAST + Math.PI] // turns half way
    const open = straight(20)
    expect(hours(leave(open, series(open, (p, h) => across(p, h))))).toBeLessThan(4.1)
    // the same water, but every mile another course: the boat stays in the channel
    const channel = way(Array.from({ length: 21 }, (_, i) => (i % 2 ? NORTH : NORTH + Math.PI / 6)))
    expect(hours(leave(channel, series(channel, (p, h) => across(p, h))))).toBeGreaterThan(4.3)
  })

  it('the tide turns on the way', () => {
    const points = straight(20)
    // 2 kn with the boat to 12:00 sharp (between two hours evenly), then 2 kn against it
    const s = series(points, (_, h) => [2, h <= 2 ? NORTH : NORTH + Math.PI])
    const early = hours(leave(points, s))
    const late = hours(leave(points, s, {}, NOW + 3 * HOUR))
    expect(late).toBeCloseTo(20 / 3, 3)
    // 14 nm in two hours, about 5 nm in the hour it turns, the rest at 3 kn
    expect(early).toBeCloseTo(3 + 1 / 3, 1)
  })

  it('a current as strong as the boat: on at half a knot, and where', () => {
    const points = straight(6)
    const s = series(points, (p) => [p === 3 ? 6 : 0, NORTH + Math.PI], 200)
    const p = leave(points, s)
    expect(p.against).not.toBeNull()
    expect(p.against!.from).toBeGreaterThan(2 * NM)
    expect(p.against!.to).toBeLessThanOrEqual(4 * NM)
    expect(p.at(3.1 * NM) - p.at(3 * NM)).toBeCloseTo((0.1 * NM) / LEAST_SPEED, 0)
    // the passage's alert: from when to when, and it does not make the passage harder
    const { rating } = passage(points, s, { reverse: false, speed, depart: new Date(NOW), clock: routeClock(points, s, { speed, reverse: false }) })
    const alert = rating.warnings.find((w) => w.kind === 'strongCurrent')
    expect(alert).toMatchObject({ fromAlong: p.against!.from, toAlong: p.against!.to, from: new Date(NOW + p.at(p.against!.from) * 1000).toISOString(), counts: false, peak: null })
    expect(passage(points, s, { reverse: false, speed, depart: new Date(NOW) }).rating.level).toBe(rating.level)
  })

  it('closed on the way (0.37): it does not arrive, so nothing about the light there', () => {
    const points = straight(10)
    const s = series(points, () => null)
    const dark = (stops: Stop[]) =>
      Array.from({ length: 24 }, (_, h) => passage(points, s, { reverse: false, speed, depart: new Date(NOW + h * HOUR), clock: routeClock(points, s, { speed, reverse: false, stops }) }))
        .filter((p) => p.rating.warnings.some((w) => w.kind === 'darkArrival')).length
    expect(dark([lock(5 * NM)])).toBeGreaterThan(0)
    expect(dark([{ ...lock(5 * NM), hours: [{ id: 'l', windows: [] }] }])).toBe(0)
  })

  it('past the end of the forecast the plain speed', () => {
    const points = straight(20)
    const s = series(points, () => [1.5, NORTH], 2) // one hour of it
    const p = leave(points, s)
    expect(hours(p)).toBeGreaterThan(1 + 13.4 / 5)
    expect(hours(p)).toBeLessThan(1 + 13.6 / 5 + 0.05)
    expect(p.known).toBeCloseTo(6.5 / 20, 1)
  })

  it('locks and bridges: there at the time it arrives, waiting, then on; those behind do not count', () => {
    const points = straight(20)
    const stops = [lock(10 * NM)]
    const p = leave(points, null, { stops })
    expect(p.seconds).toBeCloseTo(4 * 3600 + LOCK_S, 6)
    expect(p.at(10 * NM)).toBeCloseTo(2 * 3600, 6)
    expect(p.at(15 * NM)).toBeCloseTo(3 * 3600 + LOCK_S, 6)
    expect(p.alongAt(2 * 3600 + 600)).toBeCloseTo(10 * NM, 6)
    expect(p.current).toBeCloseTo(0, 6)
    // past the end, or where the boat sets out: none
    expect(leave(points, null, { stops, from: 12 * NM }).seconds).toBeCloseTo((8 / 5) * 3600, 6)
    expect(leave(points, null, { stops: [lock(0), lock(-5)] }).seconds).toBeCloseTo(4 * 3600, 6)
  })

  it('the time in a lock counts for the tide after it', () => {
    const points = straight(10)
    const s = series(points, (_, h) => [2, h <= 1 ? NORTH : NORTH + Math.PI])
    const [without, waited] = [leave(points, s), leave(points, s, { stops: [lock(NM, 2 * 3600)] })]
    expect(waited.seconds - without.seconds).toBeGreaterThan(2.5 * 3600)
    expect(waited.current).toBeGreaterThan(without.current)
  })

  it('from half way, either direction, as the rest of the whole', () => {
    const points = straight(20)
    const s = series(points, () => [1.5, NORTH])
    for (const reverse of [false, true]) {
      const half = leave(points, s, { reverse, from: 9.5 * NM })
      expect(half.seconds).toBeCloseTo(leave(points, s, { reverse }).seconds * (10.5 / 20), 0)
    }
    expect(leave(points, s, { from: 20 * NM }).seconds).toBe(0)
    expect(plainClock(0, speed).leave(NOW).seconds).toBe(0)
  })
})

describe('what stops the boat on the way (owner 2026-12-27)', () => {
  const l = (id: string, distance: number, more = {}) => ({ id, distance, open: false, unused: false, ...more })
  const b = (id: string, distance: number, verdict = 'mustOpen') => ({ id, distance, verdict })
  const of = (locks: unknown[], bridges: unknown[], opts = { reverse: false, from: 0 }) =>
    stopsOf({ locks, bridges } as Parameters<typeof stopsOf>[0], 10_000, opts).map((s) => [s.kind, s.along, s.seconds, s.ids.join('+')])

  it('a lock with its bridges once, bridges close together once; low boats and open locks lose nothing', () => {
    expect(of([l('L', 3000)], [b('at', 3100), b('one', 5000), b('two', 5400), b('three', 5600), b('fits', 8000, 'fits'), b('low', 8100, 'tooLow'), b('?', 8200, 'unknown')])).toEqual([
      ['lock', 3000, LOCK_S, 'L+at'],
      ['bridge', 5000, BRIDGE_S, 'one+two'],
      ['bridge', 5600, BRIDGE_S, 'three'],
    ])
    expect(of([l('O', 3000, { open: true }), l('U', 4000, { unused: true })], [])).toEqual([])
  })

  it('the other way round, and from half way: a bridge at the lock just left is not one by itself', () => {
    expect(of([l('L', 3000)], [b('B', 7000)], { reverse: true, from: 0 })).toEqual([['bridge', 3000, BRIDGE_S, 'B'], ['lock', 7000, LOCK_S, 'L']])
    expect(of([l('L', 3000)], [b('at', 3300), b('B', 7000)], { reverse: false, from: 3100 })).toEqual([['bridge', 3900, BRIDGE_S, 'B']])
  })
})

describe('one clock for all', () => {
  it('the weather, the departures and the water tell the same times', async () => {
    const line = [[5.2, 53.25], [5.35, 53.25]]
    const points = routePoints(line)
    const s = series(points, (_, h) => [1.5, h % 12 < 6 ? EAST : EAST + Math.PI], 200)
    const from = 0
    const clock = routeClock(points, s, { speed, reverse: false, stops: [lock(4000)] })
    const depart = NOW + 3 * HOUR
    const p = passage(points, s, { depart: new Date(depart), speed, reverse: false, clock })
    expect(p.arrive.getTime() - depart).toBeCloseTo(clock.leave(depart).seconds * 1000, -1)
    expect(p.arrive.getTime() - depart).toBeGreaterThan((p.distance / speed) * 1000)
    const list = departures(points, s, { speed, reverse: false, now: NOW, clock })
    expect(list.find((d) => Date.parse(d.depart) === depart)!.arrive).toBe(p.arrive.toISOString())
    // it waits at the lock on the charts, too
    const there = depart + p.pace.at(4000) * 1000
    const waiting = p.timeline.filter((x) => Math.abs(x.along - 4000) < 1).map((x) => Date.parse(x.ts))
    expect(Math.min(...waiting)).toBeCloseTo(there, -1)
    expect(Math.max(...waiting)).toBeCloseTo(there + LOCK_S * 1000, -1)

    // water that rises 1 cm a minute from the departure on: how deep it is at the bar says when the boat was there
    const depths = Array.from({ length: 401 }, (_, i) => (i >= 240 && i <= 252 ? 100 : 500))
    const w = await waterAlong({ length: 10_000, depths, uncertainty: depths.map(() => 20) }, line, [], 1.8, async (_lat, _lon, times) => ({ levels: times.map((t) => (t - depart) / 60_000 / 100 - 1), windUntil: null }), { speed, reverse: false, from, depart: new Date(depart), now: NOW, clock })
    const still = await waterAlong({ length: 10_000, depths, uncertainty: depths.map(() => 20) }, line, [], 1.8, async (_lat, _lon, times) => ({ levels: times.map(() => -1), windUntil: null }), { speed, reverse: false, from, depart: new Date(depart), now: NOW, clock })
    const least = (x: typeof w) => Math.min(...x.passing!.stretches.map((d) => d.depth))
    expect(w.current).toBe(true)
    expect((least(w) - least(still)) * 100).toBeCloseTo(p.pace.at(6000) / 60, -1)
  })
})
