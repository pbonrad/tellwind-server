import type { Geocoder, Place } from '../tracks/geocode.ts'
import { haversine } from '../tracks/geo.ts'
import type {
  Forecast,
  ForecastHour,
  ForecastSeries,
  HistoryPoint,
  MarineValues,
  WeatherReading,
  WeatherService,
  WeatherValues,
  WindField,
} from '../weather/provider.ts'
import { windVector } from '../weather/provider.ts'
import { HARBOURS } from './scenarios.ts'

/**
 * Test data instead of Open-Meteo, for development and tests (`SIMULATED_WEATHER=true`, refused in
 * production). Both plug into the same interfaces as the real clients, so weather and place names take
 * the normal path: the worker's live and history steps, the database, live dashboards, the wind overlay.
 *
 * The weather is a smooth function of time and position: a daily temperature curve, wind that
 * veers and freshens over hours, drifting pressure, clouds and the occasional shower, waves that follow
 * the wind. Any time works (history too); descriptions say "(simulated)".
 */
export class SimulatedWeather implements WeatherService {
  readonly source = 'simulated' as const
  readonly #now: () => Date

  constructor(now: () => Date = () => new Date()) {
    this.#now = now
  }

  async current(lat: number, lon: number): Promise<WeatherReading> {
    return reading(lat, lon, this.#now())
  }

  /** Hourly for a week from the current hour, the same smooth weather, with a chance of rain. */
  async forecast(lat: number, lon: number): Promise<Forecast> {
    const now = this.#now().getTime()
    const first = Math.floor(now / HOUR) * HOUR
    const hours = Array.from({ length: 7 * 24 }, (_, i) => forecastHour(lat, lon, new Date(first + i * HOUR)))
    const sun = sunTimes(lat, lon, new Date(now))
    const date = (s: number | undefined) => (s === undefined ? null : new Date(s * 1000))
    return { hours, sun: { rise: date(sun.rise), set: date(sun.set) }, source: 'simulated' }
  }

  async history(points: HistoryPoint[]): Promise<Array<WeatherReading | null>> {
    // hourly like the real archives
    return points.map((p) => reading(p.lat, p.lon, new Date(Math.round(p.at.getTime() / HOUR) * HOUR)))
  }

  async marine(points: HistoryPoint[]): Promise<Array<MarineValues | null>> {
    return points.map((p) => {
      const w = simulatedWeather(p.lat, p.lon, new Date(Math.round(p.at.getTime() / HOUR) * HOUR))
      return { waves: w.waves, seaTemperature: w.seaTemperature, waterCurrent: w.waterCurrent, seaLevel: w.seaLevel }
    })
  }

  async series(points: Array<{ lat: number; lon: number }>, hours: number): Promise<ForecastSeries> {
    const first = Math.floor(this.#now().getTime() / HOUR) * HOUR
    const times = Array.from({ length: hours }, (_, i) => new Date(first + i * HOUR))
    // the peak period too, as Open-Meteo gives it along a route (0.18): a little longer than the mean
    const routeHour = (lat: number, lon: number, t: Date): ForecastHour => {
      const h = forecastHour(lat, lon, t)
      return h.waves ? { ...h, waves: { ...h.waves, peakPeriod: h.waves.period === null ? null : round(h.waves.period * 1.25, 1) } } : h
    }
    return { times, points: points.map((p) => times.map((t) => routeHour(p.lat, p.lon, t))) }
  }

  async wind(points: Array<{ lat: number; lon: number }>, hours: number): Promise<WindField> {
    const first = Math.floor(this.#now().getTime() / HOUR) * HOUR
    const times = Array.from({ length: hours }, (_, i) => new Date(first + i * HOUR))
    return {
      times,
      points: points.map((p) => {
        const vs = times.map((t) => {
          const w = simulatedWeather(p.lat, p.lon, t)
          return windVector(w.windSpeed, w.windDirection)
        })
        return { u: vs.map((v) => v.u), v: vs.map((v) => v.v) }
      }),
    }
  }
}

/** A forecast hour: the simulated weather with a chance of rain. */
function forecastHour(lat: number, lon: number, at: Date): ForecastHour {
  const w = simulatedWeather(lat, lon, at)
  const clouds = w.clouds ?? 0
  return { ...w, precipitation: w.rain1h ? 0.8 : round(Math.max(0, (clouds - 0.6) / 0.6), 2) }
}

function reading(lat: number, lon: number, at: Date): WeatherReading {
  return { values: simulatedWeather(lat, lon, at), source: 'simulated', raw: { simulated: true, lat, lon, at: at.toISOString() } }
}

const HOUR = 3_600_000
const round = (v: number, digits = 2) => Number(v.toFixed(digits))
const RAD = Math.PI / 180

/** Weather at a place and time, in Signal K units (K, Pa, ratio, m/s, rad, m, s, mm). */
export function simulatedWeather(lat: number, lon: number, at: Date): WeatherValues {
  const t = at.getTime() / HOUR // hours
  // local solar time: noon where the sun is highest
  const solarHour = (((at.getUTCHours() + at.getUTCMinutes() / 60 + lon / 15) % 24) + 24) % 24
  const day = solarHour >= 6 && solarHour < 20

  // temperature: colder towards the poles, warmest at 14:00, coldest at 02:00
  const base = 288.15 - Math.max(0, Math.abs(lat) - 40) * 0.45
  const temp = base + 4 * Math.cos(((solarHour - 14) / 24) * 2 * Math.PI) + 1.5 * Math.sin(t / 37 + lon)

  // wind: freshens and eases over hours, gusts a bit above it, veering through the west
  const speed = Math.max(0.5, 6 + 3 * Math.sin(t / 3.1 + lat) + 1.5 * Math.sin(t / 0.83 + lon))
  const deg = (((245 + 45 * Math.sin(t / 5.3) + 15 * Math.sin(t / 1.7 + lat)) % 360) + 360) % 360

  const pressure = 1013 + 9 * Math.sin(t / 41) + 2 * Math.sin(t / 7 + lon)
  const clouds = Math.round(50 + 50 * Math.sin(t / 4.7 + lat / 3))
  const rain = clouds > 88 ? round(0.2 + (clouds - 88) / 10, 2) : null
  const humidity = Math.round(Math.min(98, 62 + clouds * 0.25 + (day ? 0 : 8)))

  const [id, main, description, icon] =
    rain !== null
      ? [500, 'Rain', 'light rain', '10']
      : clouds < 11
        ? [800, 'Clear', 'clear sky', '01']
        : clouds < 25
          ? [801, 'Clouds', 'few clouds', '02']
          : clouds < 51
            ? [802, 'Clouds', 'scattered clouds', '03']
            : [803, 'Clouds', 'broken clouds', '04']

  // waves: a fetch-limited sea that follows the wind (Baltic-like), a small swell from the north-west
  const waveHeight = round(0.1 + 0.012 * speed * speed, 2)
  // tide: a semidiurnal one (12.42 h), ±0.4 m; its stream floods towards 120° while the water rises,
  // ebbs towards 300° while it falls, strongest half-way, plus a little wind drift
  const phase = (2 * Math.PI * t) / 12.42
  const rising = Math.cos(phase) >= 0
  return {
    observedAt: at,
    temperature: round(temp),
    feelsLike: round(temp - 0.25 * speed),
    pressure: Math.round(pressure) * 100,
    humidity: humidity / 100,
    windSpeed: round(speed),
    windDirection: Math.round(deg) * RAD,
    windGust: round(speed * 1.45),
    clouds: clouds / 100,
    visibility: rain !== null ? 6000 : 10000,
    rain1h: rain,
    snow1h: null,
    conditionId: id,
    condition: main,
    description: `${description} (simulated)`,
    icon: `${icon}${day ? 'd' : 'n'}`,
    waves: {
      height: waveHeight,
      direction: Math.round(deg) * RAD,
      period: round(1.5 + 0.35 * speed, 1),
      swellHeight: round(0.15 + 0.1 * Math.sin(t / 19), 2),
      swellDirection: 300 * RAD,
      swellPeriod: round(5 + Math.sin(t / 23), 1),
    },
    seaTemperature: round(base - 1 + 0.5 * Math.sin(t / 240)),
    waterCurrent: { drift: round(0.05 + 0.35 * Math.abs(Math.cos(phase)) + 0.01 * speed), set: (rising ? 120 : 300) * RAD },
    seaLevel: round(0.4 * Math.sin(phase)),
  }
}

/**
 * Sunrise and sunset (Unix seconds) of the UTC day of `at`, by the usual low-precision formula
 * (a minute or two off): enough for test data. Undefined during polar day or night.
 */
export function sunTimes(lat: number, lon: number, at: Date): { rise: number | undefined; set: number | undefined } {
  const rad = Math.PI / 180
  const day = Math.floor(at.getTime() / 86_400_000) // days since 1970-01-01 (UTC)
  const n = day - 10_957 + 0.0008 // days since J2000 (2000-01-01 12:00), close enough
  const transit0 = n - lon / 360
  const m = (357.5291 + 0.98560028 * transit0) % 360
  const c = 1.9148 * Math.sin(m * rad) + 0.02 * Math.sin(2 * m * rad) + 0.0003 * Math.sin(3 * m * rad)
  const lambda = (m + c + 180 + 102.9372) % 360
  const transit = 2_451_545 + transit0 + 0.0053 * Math.sin(m * rad) - 0.0069 * Math.sin(2 * lambda * rad)
  const decl = Math.asin(Math.sin(lambda * rad) * Math.sin(23.44 * rad))
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(decl)) / (Math.cos(lat * rad) * Math.cos(decl))
  const toUnix = (jd: number) => Math.round((jd - 2_440_587.5) * 86_400)
  const h = Math.abs(cosH) <= 1 ? Math.acos(cosH) / rad / 360 : undefined
  const rise = h === undefined ? undefined : toUnix(transit - h)
  const set = h === undefined ? undefined : toUnix(transit + h)
  return { rise, set }
}

/** Display names of the simulator's harbours. */
const PLACES: Record<keyof typeof HARBOURS, Place> = {
  kiel: { name: 'Kiel', state: 'Schleswig-Holstein', country: 'DE' },
  laboe: { name: 'Laboe', state: 'Schleswig-Holstein', country: 'DE' },
  holtenau: { name: 'Kiel-Holtenau', state: 'Schleswig-Holstein', country: 'DE' },
  rendsburg: { name: 'Rendsburg', state: 'Schleswig-Holstein', country: 'DE' },
  marstal: { name: 'Marstal', country: 'DK' },
  sonderborg: { name: 'Sønderborg', country: 'DK' },
  bagenkop: { name: 'Bagenkop', country: 'DK' },
  oslo: { name: 'Oslo', country: 'NO' },
}

/** Place names for test data: the nearest simulator harbour within `maxDistance` (m), else none (at sea). */
export class SimulatedGeocoder implements Geocoder {
  readonly #maxDistance: number

  constructor(maxDistance = 8_000) {
    this.#maxDistance = maxDistance
  }

  async reverse(lat: number, lon: number): Promise<{ place: Place | null; raw: unknown }> {
    let best: { key: keyof typeof HARBOURS; d: number } | undefined
    for (const [key, h] of Object.entries(HARBOURS) as Array<[keyof typeof HARBOURS, { lat: number; lon: number }]>) {
      const d = haversine({ lat, lon }, h)
      if (!best || d < best.d) best = { key, d }
    }
    if (!best || best.d > this.#maxDistance) return { place: null, raw: { simulated: true } }
    return { place: PLACES[best.key], raw: { simulated: true, harbour: best.key } }
  }
}
