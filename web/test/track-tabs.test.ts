import { describe, expect, it } from 'vitest'
import type { TrackWeatherSample } from '../src/api/schema.gen.ts'
import { applyUnits } from '../src/format/units.ts'
import { nearestAlong } from '../src/map/geometry.ts'
import { alongSamples, boatSummary } from '../src/tracks/TrackBoat.tsx'
import { courseOf, windSourceOf } from '../src/tracks/TrackWeather.tsx'
import { boatBadge } from '../src/weather/badges.ts'
import { passageChartData } from '../src/weather/PassageCharts.tsx'

const KN = 1852 / 3600

describe('a track that passes a place twice (0.20)', () => {
  // out east along 54.30 N and back along the same line: the way out is 0 … ~6.5 km, back ~6.5 … ~13 km
  const line = [
    [10.0, 54.3],
    [10.1, 54.3],
    [10.0, 54.3],
  ]
  const length = 13_000

  it('the nearest point where only one pass is within reach', () => {
    expect(nearestAlong(line, length, 10.05, 54.3, 50, null)).toBeCloseTo(3250, -2)
  })

  it('of two passes within reach, the one nearer the moment shown', () => {
    expect(nearestAlong(line, length, 10.05, 54.3, 50, 9000)).toBeCloseTo(9750, -2)
    expect(nearestAlong(line, length, 10.05, 54.3, 50, 1000)).toBeCloseTo(3250, -2)
  })

  it('a single pass over several segments counts once, at its nearest point', () => {
    const wiggly = [
      [10.0, 54.3],
      [10.03, 54.3],
      [10.06, 54.3],
      [10.09, 54.3],
    ]
    expect(nearestAlong(wiggly, 6000, 10.045, 54.3001, 5000, 0)).toBeCloseTo(3000, -2)
  })
})

describe('the Boat tab (0.20)', () => {
  it('distances from the samples\' fixes, scaled to the track', () => {
    const along = alongSamples([[54.3, 10.0], null, [54.3, 10.01], [54.3, 10.02]], 2000)
    expect(along[0]).toBe(0)
    expect(along[1]).toBeNull()
    expect(along[2]).toBeCloseTo(1000, 0)
    expect(along[3]).toBeCloseTo(2000, 0)
  })

  it('tiles: the track\'s average and top speed, the average STW; heel under way only, the most either side', () => {
    const s = boatSummary(
      {
        values: { 'navigation.speedOverGround': [0, 5 * KN, 6 * KN], 'navigation.speedThroughWater': [null, 4 * KN, 6 * KN], 'navigation.attitude.roll': [0.5, 0.1, -0.2] },
        max: { 'navigation.attitude.roll': [0.5, 0.2, -0.1] },
        min: { 'navigation.attitude.roll': [0.4, 0, -0.35] },
      },
      { avgSpeed: 4.9 * KN, maxSpeed: 7 * KN },
    )
    expect(s.speed).toEqual({ avg: 4.9 * KN, top: 7 * KN, stw: 5 * KN })
    expect(s.heel!.avg).toBeCloseTo(0.15) // in harbour (SOG 0) left out
    expect(s.heel!.max).toBeCloseTo(0.5)
    expect(boatSummary({ values: {} }, { avgSpeed: 0, maxSpeed: null })).toEqual({ speed: null, heel: null })
  })

  it('badges: the speed in the user\'s unit, the heel in whole degrees either side', () => {
    applyUnits(undefined)
    expect(boatBadge('speed', 5 * KN)).toMatchObject({ from: null, text: '5.0 kn', angle: null })
    expect(boatBadge('heel', -0.21)?.text).toBe('12°')
    expect(boatBadge('heel', null)).toBeNull()
  })
})

describe('a track\'s weather on the web (0.20)', () => {
  const sample = (v: Partial<TrackWeatherSample>): TrackWeatherSample => ({
    ts: '2026-06-01T08:00:00Z', phase: 'passage', along: 0, position: { latitude: 54, longitude: 10 }, direction: 1,
    weather: null, level: null, windSource: null, model: null, twa: null, ...v,
  })

  it('angles against the heading the boat measured its wind angle from, else the course', () => {
    const weather = { windDirection: 2 } as TrackWeatherSample['weather']
    expect(courseOf(sample({ windSource: 'boat', twa: 0.5, weather }))).toBeCloseTo(1.5)
    expect(courseOf(sample({ windSource: 'boat', twa: 2.5, weather }))).toBeCloseTo(2 * Math.PI - 0.5)
    expect(courseOf(sample({ windSource: 'model', twa: null, weather }))).toBe(1)
  })

  it('where the wind tile\'s values come from', () => {
    expect(windSourceOf([sample({ windSource: 'boat' }), sample({ windSource: 'boat' })])).toBe('boat')
    expect(windSourceOf([sample({ windSource: 'boat' }), sample({ windSource: 'model' })])).toBe('both')
    expect(windSourceOf([sample({ windSource: 'model' }), sample({})])).toBe('model')
    expect(windSourceOf([sample({})])).toBeNull()
  })

  it('chart data: the model\'s wind as its own column, the measured angle signed (port negative)', () => {
    applyUnits(undefined)
    const d = passageChartData([
      sample({ model: { windSpeed: 5 * KN, windGust: null, windDirection: null }, twa: -Math.PI / 2 }),
      sample({ ts: '2026-06-01T08:05:00Z', twa: Math.PI / 4 }),
    ])
    expect(d.y.modelWind).toEqual([expect.closeTo(5, 6), null])
    expect(d.y.angle).toEqual([expect.closeTo(-90, 6), expect.closeTo(45, 6)])
    // a route has neither
    expect(passageChartData([sample({}), sample({ ts: '2026-06-01T09:00:00Z' })]).y.modelWind).toBeUndefined()
  })
})
