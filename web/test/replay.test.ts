import { describe, expect, it } from 'vitest'
import type { WeatherObservation } from '../src/api/schema.gen.ts'
import { defaultSpeed, frameAt, prepareReplay, type Snapshot } from '../src/replay/replay.ts'

const T0 = Date.parse('2026-06-12T10:00:00Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

/** A snapshot every 5 minutes, sailing north 0.01° (≈ 1.1 km) each time, heading 0. */
function snap(min: number, lat: number | null, extra: Record<string, unknown> = {}): Snapshot {
  return {
    ts: at(min),
    intervalSeconds: 300,
    values: {
      'navigation.position': lat === null ? null : { latitude: lat, longitude: 10 },
      'navigation.speedOverGround': { avg: 3, min: 2.8, max: 3.2, n: 300 },
      ...extra,
    },
    position: lat === null ? null : { latitude: lat, longitude: 10, ts: at(min) },
  }
}

const track = { start: { ts: at(0) }, end: { ts: at(15) } } as Parameters<typeof prepareReplay>[0]
const snaps = [snap(0, 54), snap(5, 54.01), snap(10, 54.02), snap(15, 54.03)]
const KM = 1111.95 // metres per 0.01° of latitude

describe('replay frames', () => {
  it('moves the boat between fixes and draws the line up to it', () => {
    const r = prepareReplay(track, snaps)
    const f = frameAt(r, T0 + 7.5 * 60_000) // halfway between the 5 and 10 minute fixes
    expect(f.latest?.ts).toBe(at(5)) // what the dashboard showed then
    expect(f.position?.latitude).toBeCloseTo(54.015, 6)
    expect(f.sailed.coordinates).toEqual([[10, 54], [10, 54.01], [10, expect.closeTo(54.015, 6)]])
    expect(f.distance).toBeCloseTo(1.5 * KM, -1)
    expect(f.elapsed).toBe(450)
    expect(f.avgSpeed).toBeCloseTo((1.5 * KM) / 450, 2)
  })

  it('clamps to the track and ends at the last fix', () => {
    const r = prepareReplay(track, snaps)
    expect(frameAt(r, T0 - 60_000).ms).toBe(T0)
    const end = frameAt(r, T0 + 99 * 60_000)
    expect(end.latest?.ts).toBe(at(15))
    expect(end.position).toEqual({ latitude: 54.03, longitude: 10 })
    expect(end.distance).toBeCloseTo(3 * KM, -1)
  })

  it('a GPS glitch (no position) is skipped: the boat moves on to the next good fix', () => {
    const r = prepareReplay(track, [snap(0, 54), snap(5, null), snap(10, 54.02), snap(15, 54.03)])
    const f = frameAt(r, T0 + 5 * 60_000)
    expect(f.latest?.ts).toBe(at(5))
    expect(f.position?.latitude).toBeCloseTo(54.01, 6) // halfway from 54 to 54.02
  })

  it('points the boat by heading, else by the way it moves', () => {
    const withHeading = prepareReplay(track, snaps.map((s) => ({ ...s, values: { ...s.values, 'navigation.headingTrue': { mean: 1, spread: 0, n: 300 } } })))
    expect(frameAt(withHeading, T0 + 60_000).direction).toBe(1)
    expect(frameAt(prepareReplay(track, snaps), T0 + 60_000).direction).toBeCloseTo(0, 6) // north
  })

  it('shows the newest weather observed up to that moment', () => {
    const w = (min: number, temperature: number) => ({ recordTs: at(min), temperature }) as WeatherObservation
    const r = prepareReplay(track, snaps, [w(10, 290), w(0, 288)])
    expect(frameAt(r, T0 + 9 * 60_000).weather?.temperature).toBe(288)
    expect(frameAt(r, T0 + 12 * 60_000).weather?.temperature).toBe(290)
  })

  it('picks a speed that plays the track in about a minute', () => {
    expect(defaultSpeed(3600)).toBe(60) // 1 h
    expect(defaultSpeed(5 * 3600)).toBe(300) // 5 h
    expect(defaultSpeed(3 * 86400)).toBe(3000) // a three-day passage: the fastest
    expect(defaultSpeed(300)).toBe(10) // 5 min: the slowest
  })
})
