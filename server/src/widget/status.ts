import { getCurrentTrack, getLatest } from '../api/queries.ts'
import type { Pool } from '../db.ts'
import { batteryLevel } from '../notify/events.ts'
import { batteryName, compass, duration, inAbout, kn, nm } from '../notify/messages.ts'
import { batteryVoltages, stateOfCharge } from '../notify/watch.ts'
import { boatWarnings } from '../notify/weather-alerts.ts'
import { getDestination } from '../planned/destination.ts'
import { central } from '../records.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { getMooring } from '../tracks/moored.ts'
import { DEFAULT_TRACK_PARAMS, KNOT } from '../tracks/params.ts'
import { getBoatStatus, type BoatState } from '../tracks/status.ts'
import { weatherWithHours, type WeatherNow, type WeatherWithHours } from '../weather/now.ts'

/** How far ahead the widget's wind chart looks. */
export const CHART_HOURS = 24

/**
 * The boat's status for a widget: texts made here, so a script pasted into a phone need not change with them, in
 * English and nautical units like the notifications; times as instants (the server knows no time zone).
 * No coordinates, nothing of the course on the instruments, no MMSI or call sign.
 */
export interface WidgetStatusDto {
  boat: string
  state: BoatState
  /** Moored in the home harbour. */
  home: boolean
  /** "Moored in Kiel", "Sailing to Laboe", "Offline". */
  title: string
  /** Offline: what the boat did when last heard of. */
  last: string | null
  /** Age of the data: the newest record; offline: the last upload. */
  asOf: string | null
  /** The most important first. `at`: when it is worst; null: now. */
  warnings: Array<{ kind: 'thunder' | 'battery' | 'gusts'; text: string; short: string; at: string | null }>
  /** Wind now: kn, the direction it comes from (°). */
  wind: { speed: number; from: number | null; direction: string | null } | null
  temperature: string | null
  /** The sky now: the weather's icon code (`01d` … `50n`, weather/wmo.ts) and what it means. */
  sky: { icon: string; text: string } | null
  /** The next 24 h at the boat, kn. */
  forecast: Array<{ ts: string; wind: number; gust: number | null }>
  /** The strongest gust in `forecast`. */
  peak: { ts: string; gust: string } | null
  /** Under way only. */
  passage: {
    speed: string | null
    sailed: string | null
    destination: string | null
    toGo: string | null
    eta: string | null
    /** 0..1 along the route to the destination. */
    progress: number | null
  } | null
  battery: { name: string; text: string; low: boolean } | null
}

export interface WidgetStatusOptions {
  weatherNow?: WeatherNow | undefined
  geocoder?: Geocoder | undefined
  now?: Date
  log?: { warn(obj: object, msg: string): void }
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
const knots = (v: number) => Math.round(v / KNOT)
const degrees = (rad: number) => Math.round((((rad * 180) / Math.PI) % 360) + 360) % 360

/** A low battery before the house battery before any other; null without one. */
function batteryOf(values: Record<string, unknown>): WidgetStatusDto['battery'] {
  const soc = stateOfCharge(values)
  const volts = batteryVoltages(values)
  const rank = (b: { id: string; low: boolean }) => (b.low ? 0 : b.id === 'house' ? 1 : 2)
  const [first] = [...new Set([...Object.keys(soc), ...Object.keys(volts)])]
    .map((id) => ({ id, low: batteryLevel(soc[id], volts[id]) === 'low' }))
    .sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
  if (!first) return null
  const { id, low } = first
  const text = [soc[id] === undefined ? '' : `${Math.round(soc[id] * 100)} %`, volts[id] === undefined ? '' : `${volts[id].toFixed(1)} V`]
  return { name: capital(batteryName(id)), text: text.filter(Boolean).join(' · '), low }
}

export async function widgetStatus(pool: Pool, boatId: string, opts: WidgetStatusOptions = {}): Promise<WidgetStatusDto> {
  const now = opts.now ?? new Date()
  const [boat, status, latest, track] = await Promise.all([
    pool.query<{ name: string | null }>('SELECT name FROM boats WHERE id = $1', [boatId]),
    getBoatStatus(pool, boatId, DEFAULT_TRACK_PARAMS, now),
    getLatest(pool, boatId),
    getCurrentTrack(pool, boatId, now),
  ])
  const [mooring, bound] = await Promise.all([
    getMooring(pool, boatId, status, latest, track, opts.geocoder),
    getDestination(pool, boatId, status, latest?.position ?? null, track),
  ])
  const values = latest?.values ?? {}
  const current = track && !track.ended ? track : null
  const underWay = status.moving === true

  /** "Moored in Kiel", "Sailing to Laboe", "Sailing from Kiel". */
  const doing = (word: string) => {
    if (!underWay) return mooring?.place ? `Moored in ${mooring.place.name}` : 'Moored'
    if (bound?.place) return `${word} to ${bound.place.name}`
    return current?.start.place ? `${word} from ${current.start.place.name}` : word
  }

  // the weather service failing never costs the rest of the status
  let weather: WeatherWithHours | null = null
  if (latest?.position && opts.weatherNow) weather = await weatherWithHours(opts.weatherNow, latest.position, opts.log).catch(() => null)

  // under way the boat's own wind (at sea its instruments know best), in a harbour the forecast's, like the dashboard
  const measured = status.online ? central(values['environment.wind.speedTrue']) : null
  const measuredFrom = central(values['environment.wind.directionTrue'])
  const useMeasured = measured !== null && (underWay || weather?.current.windSpeed == null)
  const speed = useMeasured ? measured : (weather?.current.windSpeed ?? null)
  const from = useMeasured ? measuredFrom : (weather?.current.windDirection ?? null)

  const until = now.getTime() + CHART_HOURS * 3600_000
  const forecast = (weather?.forecast ?? []).flatMap((s) =>
    s.windSpeed !== null && Date.parse(s.ts) > now.getTime() && Date.parse(s.ts) <= until
      ? [{ ts: s.ts, wind: knots(s.windSpeed), gust: s.windGust === null ? null : knots(s.windGust) }]
      : [],
  )
  const gusty = forecast.filter((s) => s.gust !== null)
  const peak = gusty.length ? gusty.reduce((a, b) => (b.gust! > a.gust! ? b : a)) : null

  // the warning looks at hours, the chart at 3-hour steps: with the chart it names the chart's strongest gust, where the dot is
  const charted = underWay ? null : peak
  const battery = batteryOf(values)
  const warnings: WidgetStatusDto['warnings'] = (weather ? await boatWarnings(pool, boatId, weather.hours, now) : []).map((w) =>
    w.kind === 'thunder'
      ? { kind: w.kind, text: 'Thunderstorms', short: 'Thunderstorms', at: w.from }
      : { kind: w.kind, text: `Strong gusts: ${charted ? `${charted.gust} kn` : kn(w.gust)}`, short: 'Strong gusts', at: charted?.ts ?? w.peakAt },
  )
  if (battery?.low) warnings.push({ kind: 'battery', text: `${battery.name} low: ${battery.text}`, short: `${battery.name} low`, at: null })
  const order = ['thunder', 'battery', 'gusts']
  warnings.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))

  const sog = central(values['navigation.speedOverGround'])
  const onRoute = bound !== null && bound.distance !== null && bound.along !== null
  return {
    boat: boat.rows[0]?.name ?? 'Boat',
    state: status.state,
    home: mooring?.home ?? false,
    title: !status.online ? 'Offline' : status.state === 'waiting' ? 'Waiting' : doing(status.state === 'motoring' ? 'Motoring' : 'Sailing'),
    last: !status.online && status.moving !== null ? doing('Under way') : null,
    asOf: ((status.online ? status.lastRecordAt : null) ?? status.lastSeenAt)?.toISOString() ?? null,
    warnings,
    wind: speed === null ? null : { speed: knots(speed), from: from === null ? null : degrees(from), direction: from === null ? null : compass(from) },
    temperature: weather?.current.temperature == null ? null : `${Math.round(weather.current.temperature - 273.15) || 0}°`,
    sky: weather?.current.icon ? { icon: weather.current.icon, text: weather.current.description ?? '' } : null,
    forecast,
    peak: peak && { ts: peak.ts, gust: `${peak.gust} kn` },
    passage:
      status.online && underWay
        ? {
            speed: sog === null ? null : `${(sog / KNOT).toFixed(1)} kn`,
            sailed: current ? nm(current.distance) : null,
            destination: bound?.place?.name ?? null,
            toGo: onRoute ? nm(bound.distance) : null,
            eta: bound?.eta ?? null,
            progress: onRoute && bound.along! + bound.distance! > 0 ? Number((bound.along! / (bound.along! + bound.distance!)).toFixed(3)) : null,
          }
        : null,
    battery,
  }
}

/** The status in a few sentences, for an Apple Shortcut to show or speak. */
export function statusText(s: WidgetStatusDto, now = new Date()): string {
  const since = s.asOf ? duration(now.getTime() - Date.parse(s.asOf)) : null
  const parts: string[] = []
  if (s.state === 'offline') {
    parts.push(since ? `${s.boat} is offline: nothing received for ${since}` : `${s.boat} is offline: nothing received yet`)
    if (s.last) parts.push(`Last known: ${s.last.charAt(0).toLowerCase()}${s.last.slice(1)}`)
  } else {
    parts.push(`${s.boat}: ${s.title.charAt(0).toLowerCase()}${s.title.slice(1)}`)
  }
  if (s.passage) {
    const { eta, toGo, speed } = s.passage
    if (eta) parts.push(`There ${inAbout(Date.parse(eta) - now.getTime())}${toGo ? `, ${toGo} to go` : ''}`)
    else if (toGo) parts.push(`${toGo} to go`)
    if (speed) parts.push(`Speed ${speed}`)
  }
  if (s.wind) {
    const gusts = s.peak ? `, gusts up to ${s.peak.gust} ${inAbout(Date.parse(s.peak.ts) - now.getTime())}` : ''
    parts.push(`Wind ${s.wind.direction ? `${s.wind.direction} ` : ''}${s.wind.speed} kn${gusts}`)
  }
  // strong gusts are in the wind's sentence already
  for (const w of s.warnings) if (w.kind !== 'gusts') parts.push(w.at ? `${w.text} ${inAbout(Date.parse(w.at) - now.getTime())}` : w.text)
  if (s.state !== 'offline' && since) parts.push(`Data from ${since} ago`)
  return `${parts.join('. ')}.`
}
