import { describe, expect, it } from 'vitest'
import { detectTracks } from '../src/tracks/detect.ts'
import { DEFAULT_TRACK_PARAMS as P } from '../src/tracks/params.ts'
import { toPoints, voyage } from './helpers/voyage.ts'

const T0 = '2026-06-01T08:00:00.000Z'
const NM = 1852

function detect(legs: Parameters<typeof voyage>[1], opts: Parameters<typeof detectTracks>[2] = {}) {
  const points = toPoints(voyage(T0, legs).records)
  return { points, tracks: detectTracks(points, P, opts) }
}

const iso = (ms: number) => new Date(ms).toISOString()

describe('detectTracks', () => {
  it('finds nothing while moored, even with GPS jitter', () => {
    expect(detect([{ stay: 600, jitter: 40 }]).tracks).toEqual([])
  })

  it('one trip: from the departure snapshot to the arrival snapshot', () => {
    const { points, tracks } = detect([{ stay: 60 }, { sail: 60, knots: 5, bearing: 90 }, { stay: 60 }])
    expect(tracks).toHaveLength(1)
    const t = tracks[0]!
    expect(iso(points[t.start]!.ts)).toBe('2026-06-01T09:00:00.000Z') // last stationary before leaving
    expect(iso(points[t.end]!.ts)).toBe('2026-06-01T10:05:00.000Z') // first stationary after arriving
    expect(t.distance).toBeCloseTo(5 * NM, -1)
    expect(t.ended).toBe(true)
  })

  it('a 20-minute stop (lock, bridge) stays inside the track', () => {
    const { tracks } = detect([
      { stay: 30 },
      { sail: 60, knots: 5, bearing: 0 },
      { stay: 20 },
      { sail: 60, knots: 5, bearing: 0 },
      { stay: 30 },
    ])
    expect(tracks).toHaveLength(1)
    expect(tracks[0]!.distance).toBeCloseTo(10 * NM, -1)
  })

  it('a 40-minute stop splits the track; the stop belongs to neither', () => {
    const { points, tracks } = detect([
      { stay: 30 },
      { sail: 60, knots: 5, bearing: 0 },
      { stay: 40 },
      { sail: 60, knots: 5, bearing: 0 },
      { stay: 30 },
    ])
    expect(tracks).toHaveLength(2)
    expect(tracks[1]!.start).toBeGreaterThan(tracks[0]!.end)
    expect(points[tracks[1]!.start]!.ts - points[tracks[0]!.end]!.ts).toBe(35 * 60_000) // arrival X+5 … departure X+40
  })

  it('a data gap of 2 hours while under way splits the track', () => {
    const { tracks } = detect([{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }, { gap: 120 }, { sail: 60, knots: 5, bearing: 0 }])
    expect(tracks).toHaveLength(2)
    expect(tracks[0]!.ended).toBe(true)
  })

  it('drops movements shorter than 0.25 nm (shifting berth)', () => {
    expect(detect([{ stay: 30 }, { sail: 5, knots: 2, bearing: 0 }, { stay: 30 }]).tracks).toEqual([])
  })

  it('a track still under way is not ended, unless the data is old', () => {
    const legs = [{ stay: 30 }, { sail: 60, knots: 5, bearing: 0 }]
    const { points } = detect(legs)
    const last = points[points.length - 1]!.ts
    expect(detect(legs, { isLatest: true, now: last + 5 * 60_000 }).tracks[0]!.ended).toBe(false)
    expect(detect(legs, { isLatest: true, now: last + 2 * 3600_000 }).tracks[0]!.ended).toBe(true)
  })

  it('protected points split tracks and are never included', () => {
    const points = toPoints(voyage(T0, [{ stay: 30 }, { sail: 120, knots: 5, bearing: 0 }, { stay: 30 }]).records)
    for (const p of points.slice(15, 18)) p.protected = true
    const tracks = detectTracks(points, P)
    expect(tracks).toHaveLength(2)
    expect(tracks[0]!.end).toBeLessThan(15)
    expect(tracks[1]!.start).toBeGreaterThan(17)
  })

  it('ignores points before firstIndex (context only)', () => {
    const points = toPoints(voyage(T0, [{ sail: 60, knots: 5, bearing: 0 }, { stay: 30 }]).records)
    const tracks = detectTracks(points, P, { firstIndex: 1 })
    expect(tracks[0]!.start).toBe(1)
  })
})
