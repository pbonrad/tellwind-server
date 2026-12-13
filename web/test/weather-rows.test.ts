import { describe, expect, it } from 'vitest'
import type { WeatherObservation } from '../src/api/schema.gen.ts'
import { extremesOf, observationRows } from '../src/weather/rows.ts'

const obs = (ts: string, over: Partial<WeatherObservation> = {}): WeatherObservation => ({
  recordTs: ts,
  observedAt: ts,
  position: { latitude: 54.4, longitude: 10.2 },
  temperature: 285,
  feelsLike: 284,
  pressure: 101_300,
  humidity: 0.8,
  windSpeed: 5,
  windDirection: 4.7,
  windGust: 7,
  clouds: 0.4,
  visibility: 10_000,
  rain1h: null,
  snow1h: null,
  conditionId: 802,
  condition: 'Clouds',
  description: null,
  icon: '03d',
  waves: null,
  seaTemperature: null,
  waterCurrent: null,
  seaLevel: null,
  source: 'open-meteo',
  kind: 'live',
  simulated: false,
  ...over,
})

describe('weather rows (0.17)', () => {
  it('a track\'s observations: flat values, rain and snow summed, the condition when there is no description', () => {
    const [a, b] = observationRows([
      obs('2026-06-01T08:00:00Z', { along: 0, rain1h: 0.4, snow1h: 0.2, waves: { height: 0.8, direction: 1, period: 4, swellHeight: null, swellDirection: null, swellPeriod: null } }),
      obs('2026-06-01T09:00:00Z', { waterCurrent: { drift: 0.5, set: 1.5 } }),
    ])
    expect(a).toMatchObject({ key: '2026-06-01T08:00:00Z', along: 0, weather: { rain: 0.6000000000000001, waveHeight: 0.8, waveDirection: 1, description: 'Clouds' } })
    expect(b).toMatchObject({ along: null, weather: { rain: null, currentDrift: 0.5, currentSet: 1.5 } })
  })

  it('extremes: lowest and highest wind, the strongest gust and the highest waves', () => {
    const rows = observationRows([obs('2026-06-01T08:00:00Z', { windSpeed: 3, windGust: 9 }), obs('2026-06-01T09:00:00Z', { windSpeed: 8, windGust: null })])
    expect(extremesOf(rows)).toEqual({ windMin: 3, windMax: 8, gustMax: 9, waveMax: null })
    expect(extremesOf([])).toBeNull()
  })
})
