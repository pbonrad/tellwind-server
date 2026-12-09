import type { OwmCurrentWeather, OwmForecast, WeatherNowProvider } from '../openweathermap.ts'
import type { Geocoder, Place } from '../tracks/geocode.ts'
import { haversine } from '../tracks/geo.ts'
import { HARBOURS } from './scenarios.ts'

/**
 * Test data instead of OpenWeatherMap, for development without an API key (`SIMULATED_WEATHER=true`,
 * refused in production). Both plug into the same interfaces as the real clients, so weather and
 * place names take the normal path: the worker's 15-minute rule, the database, live dashboards.
 *
 * The weather is a smooth function of time and position: a daily temperature curve, wind that
 * veers and freshens over hours, drifting pressure, clouds and the occasional shower. Responses
 * look like OpenWeatherMap's (standard units) and say "(simulated)" in the description.
 */
export class SimulatedWeather implements WeatherNowProvider {
  readonly #now: () => Date

  constructor(now: () => Date = () => new Date()) {
    this.#now = now
  }

  async current(lat: number, lon: number): Promise<OwmCurrentWeather> {
    return simulatedWeather(lat, lon, this.#now())
  }

  /** Like OpenWeatherMap's: 40 steps of 3 hours from the next full 3 hours (UTC), the same smooth weather. */
  async forecast(lat: number, lon: number): Promise<OwmForecast> {
    const now = this.#now().getTime()
    const first = Math.floor(now / (3 * HOUR)) * 3 * HOUR + 3 * HOUR
    const list = Array.from({ length: 40 }, (_, i) => {
      const w = simulatedWeather(lat, lon, new Date(first + i * 3 * HOUR))
      const { rain, name: _name, simulated: _simulated, coord: _coord, sys: _sys, ...rest } = w
      return {
        ...rest,
        pop: rain ? 0.8 : round(Math.max(0, ((w.clouds?.all ?? 0) - 60) / 60), 2),
        ...(rain?.['1h'] !== undefined ? { rain: { '3h': round(rain['1h'] * 3, 2) } } : {}),
      }
    })
    const sun = sunTimes(lat, lon, new Date(now))
    return {
      list,
      city: { sunrise: sun.rise, sunset: sun.set, timezone: Math.round(lon / 15) * 3600 },
      simulated: true,
    }
  }
}

const HOUR = 3_600_000
const round = (v: number, digits = 2) => Number(v.toFixed(digits))

/** Weather at a place and time, in OpenWeatherMap's standard units (K, hPa, %, m/s, deg, m, mm). */
export function simulatedWeather(lat: number, lon: number, at: Date): OwmCurrentWeather {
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
  const rain = clouds > 88 ? round(0.2 + (clouds - 88) / 10, 2) : undefined
  const humidity = Math.round(Math.min(98, 62 + clouds * 0.25 + (day ? 0 : 8)))

  const [id, main, description, icon] =
    rain !== undefined
      ? [500, 'Rain', 'light rain', '10']
      : clouds < 11
        ? [800, 'Clear', 'clear sky', '01']
        : clouds < 25
          ? [801, 'Clouds', 'few clouds', '02']
          : clouds < 51
            ? [802, 'Clouds', 'scattered clouds', '03']
            : [803, 'Clouds', 'broken clouds', '04']

  return {
    dt: Math.floor(at.getTime() / 1000),
    coord: { lat: round(lat, 4), lon: round(lon, 4) },
    weather: [{ id, main, description: `${description} (simulated)`, icon: `${icon}${day ? 'd' : 'n'}` }],
    main: {
      temp: round(temp),
      feels_like: round(temp - 0.25 * speed),
      pressure: Math.round(pressure),
      humidity,
    },
    wind: { speed: round(speed), deg: Math.round(deg), gust: round(speed * 1.45) },
    clouds: { all: clouds },
    visibility: rain !== undefined ? 6000 : 10000,
    ...(rain !== undefined ? { rain: { '1h': rain } } : {}),
    sys: sunTimes(lat, lon, at, 'owm'),
    name: 'Simulated',
    simulated: true,
  }
}

/**
 * Sunrise and sunset (Unix seconds) of the UTC day of `at`, by the usual low-precision formula
 * (a minute or two off): enough for test data. Undefined during polar day or night.
 */
export function sunTimes(lat: number, lon: number, at: Date): { rise: number | undefined; set: number | undefined }
export function sunTimes(lat: number, lon: number, at: Date, shape: 'owm'): { sunrise?: number; sunset?: number }
export function sunTimes(lat: number, lon: number, at: Date, shape?: 'owm') {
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
  if (shape === 'owm') return { ...(rise !== undefined ? { sunrise: rise } : {}), ...(set !== undefined ? { sunset: set } : {}) }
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
