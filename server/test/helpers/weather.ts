import type { HistoryPoint, MarineValues, WeatherReading, WeatherService, WeatherValues } from '../../src/weather/provider.ts'

/** Weather values with everything empty but the time, plus `values`. */
export function weatherValues(at: Date, values: Partial<WeatherValues> = {}): WeatherValues {
  return {
    observedAt: at,
    temperature: null,
    feelsLike: null,
    pressure: null,
    humidity: null,
    windSpeed: null,
    windDirection: null,
    windGust: null,
    clouds: null,
    visibility: null,
    rain1h: null,
    snow1h: null,
    conditionId: null,
    condition: null,
    description: null,
    icon: null,
    waves: null,
    seaTemperature: null,
    waterCurrent: null,
    seaLevel: null,
    ...values,
  }
}

export function reading(at: Date, values: Partial<WeatherValues> = {}, raw: unknown = { test: true }): WeatherReading {
  return { values: weatherValues(at, values), source: 'open-meteo', raw }
}

/**
 * A weather service for the worker: `current` as given; `history` and `marine` none unless given, so tests
 * about live weather are not disturbed by the history steps.
 */
export function fakeWeather(
  current: (lat: number, lon: number) => WeatherValues | Partial<WeatherValues>,
  history?: (p: HistoryPoint) => Partial<WeatherValues> | null,
  marine?: (p: HistoryPoint) => MarineValues | null,
): Pick<WeatherService, 'current' | 'history' | 'marine'> & {
  calls: Array<{ lat: number; lon: number }>
  historyCalls: HistoryPoint[][]
  marineCalls: HistoryPoint[][]
} {
  const service = {
    calls: [] as Array<{ lat: number; lon: number }>,
    historyCalls: [] as HistoryPoint[][],
    marineCalls: [] as HistoryPoint[][],
    async marine(points: HistoryPoint[]) {
      service.marineCalls.push(points)
      return points.map((p) => marine?.(p) ?? null)
    },
    async current(lat: number, lon: number) {
      service.calls.push({ lat, lon })
      const v = current(lat, lon)
      return reading(v.observedAt ?? new Date(1780300000_000), v)
    },
    async history(points: HistoryPoint[]) {
      service.historyCalls.push(points)
      return points.map((p) => {
        const v = history?.(p)
        return v ? reading(p.at, v) : null
      })
    },
  }
  return service
}
