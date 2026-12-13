import { describe, expect, it } from 'vitest'
import { pointOfSail } from '../src/weather/pointOfSail.ts'
import { weatherChartData } from '../src/weather/WeatherCharts.tsx'

const deg = (d: number) => (d * Math.PI) / 180

describe('wind angle to the course', () => {
  it('angle, side and band', () => {
    // sailing north, wind from 045°: 45° off the starboard bow, upwind
    expect(pointOfSail(deg(45), 0)).toEqual({ angle: expect.closeTo(45, 6), side: 'starboard', band: 'upwind' })
    // sailing 350°, wind from 260°: 90° on the port side, across the north
    expect(pointOfSail(deg(260), deg(350))).toEqual({ angle: expect.closeTo(90, 6), side: 'port', band: 'reaching' })
    // sailing 010°, wind from 180°: from astern, on the starboard quarter; from 200° just past astern to port
    expect(pointOfSail(deg(180), deg(10))).toMatchObject({ angle: expect.closeTo(170, 6), side: 'starboard', band: 'downwind' })
    expect(pointOfSail(deg(200), deg(10))).toMatchObject({ angle: expect.closeTo(170, 6), side: 'port' })
    // dead ahead and dead astern: no side
    expect(pointOfSail(deg(90), deg(90))?.side).toBeNull()
    expect(pointOfSail(deg(270), deg(90))).toMatchObject({ side: null, band: 'downwind' })
    // the band edges: 60° is reaching, 120° still reaching
    expect(pointOfSail(deg(60), 0)?.band).toBe('reaching')
    expect(pointOfSail(deg(120), 0)?.band).toBe('reaching')
  })

  it('nothing without a wind direction or a course', () => {
    expect(pointOfSail(null, 0)).toBeNull()
    expect(pointOfSail(0, null)).toBeNull()
  })

  it('chart columns: the angle in degrees and its side', () => {
    const data = weatherChartData([
      { ts: '2026-06-01T10:00:00Z', windSpeed: 5, windGust: 7, waveHeight: null, windDirection: deg(300), course: 0 },
      { ts: '2026-06-01T11:00:00Z', windSpeed: 5, windGust: 7, waveHeight: null, windDirection: deg(300), course: null },
    ])
    expect(data.y.angle![0]).toBeCloseTo(-60, 6) // signed: port negative (for the legend)
    expect(data.y.angle![1]).toBeNull() // none without a course
    // drawn as its size on the port line
    expect(data.y['angle:port']![0]).toBeCloseTo(60, 6)
    expect(data.y['angle:starboard']).toEqual([null, null])
  })
})

describe('the angle on two lines, one per side', () => {
  it('sizes split by side; a change of side joins at the point before', async () => {
    const { splitBySide } = await import('../src/weather/pointOfSail.ts')
    // starboard 40, 50, then port 60, 70 (a tack), then dead astern (both), then starboard
    const { port, starboard } = splitBySide([40, 50, -60, -70, 180, 150, null, -30])
    expect(starboard).toEqual([40, 50, null, null, 180, 150, null, null])
    expect(port).toEqual([null, 50, 60, 70, 180, null, null, 30]) // joins from 50; after a gap no join
  })
})
