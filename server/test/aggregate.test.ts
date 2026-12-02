import { describe, expect, it } from 'vitest'
import { summariseCircular, summariseLinear, summariseSamples } from '../src/aggregate.ts'
import { central, isCircular, isLinear, isPosition } from '../src/records.ts'

const DEG = Math.PI / 180

describe('summaries like the plugin (schemaVersion 2)', () => {
  it('linear: average weighted by seconds, min, max, n', () => {
    expect(summariseLinear([{ value: 2, seconds: 100 }, { value: 5, seconds: 200 }])).toEqual({ avg: 4, min: 2, max: 5, n: 300 })
    expect(summariseLinear([])).toBeNull()
  })

  it('angles: circular mean (350° and 10° → 0°), spread 0 steady … 1 no prevailing direction', () => {
    const steady = summariseCircular([{ value: 350 * DEG, seconds: 150 }, { value: 10 * DEG, seconds: 150 }], false)!
    expect(steady.mean).toBeCloseTo(0, 3) // not 180°
    expect(steady.spread).toBeCloseTo(1 - Math.cos(10 * DEG), 3)
    const opposite = summariseCircular([{ value: 0, seconds: 1 }, { value: Math.PI, seconds: 1 }], false)!
    expect(opposite.spread).toBeCloseTo(1, 3)
    // wind angles are signed (−π…π), headings 0…2π
    expect(summariseCircular([{ value: -30 * DEG, seconds: 1 }], true)!.mean).toBeCloseTo(-30 * DEG, 3)
    expect(summariseCircular([{ value: -30 * DEG, seconds: 1 }], false)!.mean).toBeCloseTo(330 * DEG, 3)
  })

  it('samples → record values: position = last fix, no COG below 0.15 m/s, null without values', () => {
    const v = summariseSamples([
      { seconds: 10, values: { 'navigation.position': { latitude: 54, longitude: 10 }, 'navigation.speedOverGround': 0.1, 'navigation.courseOverGroundTrue': 1, 'x.y': null } },
      { seconds: 10, values: { 'navigation.position': { latitude: 54.1, longitude: 10 }, 'navigation.speedOverGround': 3, 'navigation.courseOverGroundTrue': 2, 'x.y': null } },
    ])
    expect(v['navigation.position']).toEqual({ latitude: 54.1, longitude: 10 })
    expect(v['navigation.speedOverGround']).toEqual({ avg: 1.55, min: 0.1, max: 3, n: 20 })
    expect(v['navigation.courseOverGroundTrue']).toEqual({ mean: 2, spread: 0, n: 10 }) // the slow second skipped
    expect(v['x.y']).toBeNull()
  })

  it('readers: shapes and the central value', () => {
    expect(isLinear({ avg: 1, min: 0, max: 2, n: 3 })).toBe(true)
    expect(isCircular({ mean: 1, spread: 0, n: 3 })).toBe(true)
    expect(isPosition({ latitude: 1, longitude: 2 })).toBe(true)
    expect(central({ avg: 1, min: 0, max: 2, n: 3 })).toBe(1)
    expect(central({ mean: 2, spread: 0, n: 3 })).toBe(2)
    expect(central(3)).toBeNull() // v1 numbers are not records any more
    expect(central(null)).toBeNull()
  })
})
