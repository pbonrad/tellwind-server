import type { CurrentMapSource } from '../currents/map.ts'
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
import { PAST_HOURS, windVector } from '../weather/provider.ts'
import { lowWaterAt } from '../seascape/datum.ts'
import { sunTimes } from '../weather/sun.ts'
import type { Levels } from '../tides/levels.ts'
import type { Box, Gauge } from '../tides/gauges.ts'
import { HARBOURS } from './scenarios.ts'

/**
 * Test data instead of Open-Meteo, for development and tests (`SIMULATED_WEATHER=true`, refused in
 * production). Both plug into the same interfaces as the real clients, so weather and place names take
 * the normal path: the worker's live and history steps, the database, live dashboards, the wind overlay.
 *
 * The weather is a smooth function of time and position: a daily temperature curve, wind that
 * veers and freshens over hours, drifting pressure, clouds and the occasional shower, now and then a squall
 * (gusts far above the wind, 0.19.1), waves that follow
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

  /** Hourly from PAST_HOURS back to a week after the current hour, the same smooth weather, with a chance of rain. */
  async forecast(lat: number, lon: number): Promise<Forecast> {
    const now = this.#now().getTime()
    const first = (Math.floor(now / HOUR) - PAST_HOURS) * HOUR
    const hours = Array.from({ length: PAST_HOURS + 7 * 24 }, (_, i) => forecastHour(lat, lon, new Date(first + i * HOUR)))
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

  async seaLevels(lat: number, lon: number, from: Date, to: Date): Promise<{ times: Date[]; levels: Array<number | null> }> {
    const times: Date[] = []
    for (let t = Math.floor(from.getTime() / HOUR) * HOUR; t <= to.getTime(); t += HOUR) times.push(new Date(t))
    return { times, levels: times.map((t) => simulatedWeather(lat, lon, t).seaLevel) }
  }

  async series(points: Array<{ lat: number; lon: number }>, hours: number): Promise<ForecastSeries> {
    const first = Math.floor(this.#now().getTime() / HOUR) * HOUR
    const times = Array.from({ length: hours }, (_, i) => new Date(first + i * HOUR))
    return { times, points: points.map((p) => times.map((t) => forecastHour(p.lat, p.lon, t))) }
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

  // a squall now and then (2026-12-17, so reviews see gusts that lift the rating's level): a few hours every two
  // days or so, the wind a little fresher, gusts up to 1.85 times it, a heavy shower
  const squall = squallAt(t, lon)
  // wind: freshens and eases over hours, gusts a bit above it, veering through the west
  const speed = Math.max(0.5, 6 + 3 * Math.sin(t / 3.1 + lat) + 1.5 * Math.sin(t / 0.83 + lon)) + 1.5 * squall
  const deg = (((245 + 45 * Math.sin(t / 5.3) + 15 * Math.sin(t / 1.7 + lat)) % 360) + 360) % 360

  const pressure = 1013 + 9 * Math.sin(t / 41) + 2 * Math.sin(t / 7 + lon)
  const clouds = Math.max(Math.round(50 + 50 * Math.sin(t / 4.7 + lat / 3)), squall > 0 ? Math.round(80 + 20 * squall) : 0)
  const showery = squall >= 0.3
  const rain = showery ? round(1 + 5 * squall, 2) : clouds > 88 ? round(0.2 + (clouds - 88) / 10, 2) : null
  const humidity = Math.round(Math.min(98, 62 + clouds * 0.25 + (day ? 0 : 8)))

  const [id, main, description, icon] =
    showery
      ? [521, 'Rain', 'shower rain', '09']
      : rain !== null
      ? [500, 'Rain', 'light rain', '10']
      : clouds < 11
        ? [800, 'Clear', 'clear sky', '01']
        : clouds < 25
          ? [801, 'Clouds', 'few clouds', '02']
          : clouds < 51
            ? [802, 'Clouds', 'scattered clouds', '03']
            : [803, 'Clouds', 'broken clouds', '04']

  // tide: a semidiurnal one (12.42 h), ±0.4 m; its stream floods towards 120° while the water rises,
  // ebbs towards 300° while it falls, strongest half-way, plus a little wind drift
  const phase = (2 * Math.PI * t) / 12.42
  const rising = Math.cos(phase) >= 0
  const set = rising ? 120 : 300
  // the narrows (0.18.1, so reviews see a broken sea): the stream up to 2.5 times as strong, and where the wind
  // blows against it (it comes from where the stream flows to) the sea higher and shorter: wind against tide
  // and short chop on the routes from Sønderborg
  const narrow = narrowsAt(lat, lon)
  const opposing = Math.max(0, (Math.cos((deg - set) * RAD) - 0.5) / 0.5) // 1 straight against it, 0 from 60° off
  const steep = narrow * opposing * Math.abs(Math.cos(phase))
  // waves: a fetch-limited sea that follows the wind (Baltic-like), a small swell from the north-west
  const waveHeight = round((0.1 + 0.012 * speed * speed) * (1 + 0.35 * steep), 2)
  return {
    observedAt: at,
    temperature: round(temp),
    feelsLike: round(temp - 0.25 * speed),
    pressure: Math.round(pressure) * 100,
    humidity: humidity / 100,
    windSpeed: round(speed),
    windDirection: Math.round(deg) * RAD,
    windGust: round(speed * (1.45 + 0.4 * squall)),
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
      period: round((1.5 + 0.35 * speed) * (1 - 0.5 * steep), 1),
      // the peak period a little longer than the mean, as Open-Meteo gives it (0.18 along routes, 0.20 recorded)
      peakPeriod: round((1.5 + 0.35 * speed) * (1 - 0.5 * steep) * 1.25, 1),
      swellHeight: round(0.15 + 0.1 * Math.sin(t / 19), 2),
      swellDirection: 300 * RAD,
      swellPeriod: round(5 + Math.sin(t / 23), 1),
    },
    seaTemperature: round(base - 1 + 0.5 * Math.sin(t / 240)),
    waterCurrent: { drift: round((0.05 + 0.35 * Math.abs(Math.cos(phase)) + 0.01 * speed) * (1 + 1.5 * narrow)), set: set * RAD },
    seaLevel: round(0.4 * Math.sin(phase)),
  }
}

/** The simulated tide for the water along routes (0.36.0): in step with `seaLevel`, but as high as the lowest tide there is low; no wind. */
export async function simulatedLevels(lat: number, lon: number, times: number[]): Promise<Levels> {
  const range = 0.9 * (lowWaterAt(lat, lon)?.value ?? 0)
  return { levels: times.map((t) => range * Math.sin((2 * Math.PI * t) / HOUR / 12.42)), windUntil: null }
}

/** Gauges to try the map with, about where harbours with a tide are, their tide as in `simulatedLevels`. */
const SIMULATED_GAUGES: Gauge[] = (
  [
    ['Den Helder', 52.965, 4.78],
    ['Kornwerderzand', 53.08, 5.335],
    ['Harlingen', 53.175, 5.405],
    ['Lauwersoog', 53.41, 6.2],
  ] as const
).map(([name, lat, lon]) => ({ id: `simulated/${name.toLowerCase().replace(' ', '-')}`, name, lat, lon, range: 2 * (lowWaterAt(lat, lon)?.value ?? 1) }))

export const simulatedGauges = {
  within: async (box: Box) => SIMULATED_GAUGES.filter((g) => g.lon >= box.west && g.lon <= box.east && g.lat >= box.south && g.lat <= box.north),
  levels: async (id: string, times: number[]) => {
    const g = SIMULATED_GAUGES.find((x) => x.id === id)!
    const at = await simulatedLevels(g.lat, g.lon, times)
    return typeof at === 'string' ? [] : at.levels
  },
}

/** Currents to try the map with: where they run strongest (m/s) and which way with the rising tide (degrees), in step with `simulatedLevels`. */
const SIMULATED_CURRENTS = (
  [
    [52.985, 4.72, 1.5, 75], [52.985, 4.8, 1.3, 60], [53.03, 4.9, 1, 35], [53.0, 4.62, 0.9, 90], [53.1, 4.98, 0.7, 40], [53.31, 5.13, 1.4, 160],
    [53.27, 5.16, 1.2, 170], [53.34, 5.2, 1, 70], [53.22, 5.18, 1, 150], [53.2, 5.28, 0.8, 100], [53.18, 5.36, 0.6, 110], [53.36, 5.05, 0.9, 120],
    [53.29, 5.24, 0.9, 95], [53.35, 5.34, 0.6, 75], [53.13, 5.2, 0.5, 190], [53.44, 6.12, 1.1, 150], [53.47, 6.05, 1, 140], [53.45, 6.2, 0.6, 80],
  ] as const
).map(([lat, lon, most, to]) => ({ lat, lon, most, to: to * RAD }))
/** The forecast ends after 48 hours, as the real one. */
export const simulatedCurrents: CurrentMapSource = {
  places: async (area) => ({ places: SIMULATED_CURRENTS.filter((p) => p.lon >= area.west && p.lon <= area.east && p.lat >= area.south && p.lat <= area.north), pending: false }),
  flows: async (lat, lon, times) => {
    const p = SIMULATED_CURRENTS.find((c) => c.lat === lat && c.lon === lon)
    const now = Math.floor(Date.now() / HOUR) * HOUR
    return {
      flows: times.map((t) => {
        const speed = p ? p.most * Math.cos((2 * Math.PI * t) / HOUR / 12.42) : 0
        return p ? [speed * Math.sin(p.to), speed * Math.cos(p.to)] : null
      }),
      forecast: p ? { from: now - 12 * HOUR, to: now + 48 * HOUR } : null,
    }
  },
}

/** A squall's period (h) and how much of it is squally (the cosine's top): about 6 hours in 53, moving east. */
const SQUALL_PERIOD = 53
const SQUALL_TOP = 0.93

/** How squally it is: 0 most of the time, rising smoothly to 1 at a squall's height and back. */
export function squallAt(t: number, lon: number): number {
  const x = Math.max(0, (Math.cos((2 * Math.PI * t) / SQUALL_PERIOD - lon * 0.8) - SQUALL_TOP) / (1 - SQUALL_TOP))
  return x * x * (3 - 2 * x)
}

/** Where the simulator's stream runs strong: the mouth of Als Sund, on the routes from Sønderborg (0.18.1). */
export const NARROWS = { lat: 54.855, lon: 9.94, radius: 8_000 }

/** How much of the narrows a place is in: 1 at their middle, fading smoothly to 0 at `radius`. */
function narrowsAt(lat: number, lon: number): number {
  const x = Math.max(0, 1 - haversine({ lat, lon }, NARROWS) / NARROWS.radius)
  return x * x * (3 - 2 * x)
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
  svendborg: { name: 'Svendborg', country: 'DK' },
  nyborg: { name: 'Nyborg', country: 'DK' },
  kerteminde: { name: 'Kerteminde', country: 'DK' },
  bogense: { name: 'Bogense', country: 'DK' },
  middelfart: { name: 'Middelfart', country: 'DK' },
  assens: { name: 'Assens', country: 'DK' },
  faaborg: { name: 'Faaborg', country: 'DK' },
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
