import type { TopicWeather } from './rows.ts'
import { format, measure } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { dayKey, formatTime, formatWeekdayTime } from '../format/time.ts'
import { angleText, currentFrom } from './pointOfSail.ts'
import type { Topic } from './topics.ts'

/**
 * What a topic says at one place and time, small (release 0.18): the map's markers along a route, the badge at the
 * outlined boat and the arrows above the charts show the same, so they never disagree.
 */
export interface TopicBadge {
  /**
   * Where `from` comes from (rad): the arrow points the way it goes, like `WindArrow` (the wind, the waves; the
   * current where it flows); for the tide `up` / `down`; null without an arrow.
   */
  from: number | null
  tide?: 'up' | 'down'
  /** The value, in the user's units: "12 (18) kn", "0.8 m". */
  text: string
  /** The angle to the course ("52° STBD", plain text: on the route map red and green are the levels'); null without. */
  angle: string | null
  /** All of it in words, for screen readers and the tooltip. */
  label: string
}

/** The sea level changing less than this (m) in an hour counts as still (the tide's way). */
export const TIDE_STILL = 0.02

const angleOf = (from: number | null, course: number | null): { text: string | null } => ({ text: angleText(from, course) })

/** How far (rad, clockwise) a downward arrow turns to show a badge: the way it goes; the tide up or down; null without. */
export function badgeTurn(b: TopicBadge): number | null {
  return b.from !== null ? b.from : b.tide === 'up' ? Math.PI : b.tide === 'down' ? 0 : null
}

/**
 * The badge of `topic` for the forecast `w` where the boat sails `course` (rad; null: no angle, e.g. after
 * arrival); `nextSeaLevel` the hour after's, for the tide's way. Null where the topic has no value there.
 */
export function topicBadge(topic: Topic, w: TopicWeather | null, course: number | null, nextSeaLevel?: number | null): TopicBadge | null {
  if (!w) return null
  const from = (dir: number | null) => (dir === null ? '' : `, ${t('weather.from')} ${format('bearing', dir)}`)
  switch (topic) {
    case 'wind': {
      if (w.windSpeed === null) return null
      const speed = measure('windSpeed', w.windSpeed, 0)
      const gust = w.windGust === null ? null : measure('windSpeed', w.windGust, 0).value
      const a = angleOf(w.windDirection, course)
      const text = gust === null ? `${speed.value} ${speed.unit}` : `${speed.value} (${gust}) ${speed.unit}`
      return { from: w.windDirection, text, angle: a.text, label: [`${t('weather.wind')} ${text}${from(w.windDirection)}`, a.text].filter(Boolean).join(', ') }
    }
    case 'waves': {
      if (w.waveHeight === null) return null
      const text = format('waveHeight', w.waveHeight)
      const a = angleOf(w.waveDirection, course)
      return { from: w.waveDirection, text, angle: a.text, label: [`${t('weather.waves')} ${text}${from(w.waveDirection)}`, a.text].filter(Boolean).join(', ') }
    }
    case 'current': {
      if (w.currentDrift === null) return null
      const text = format('speed', w.currentDrift)
      // the set is where it flows to: the arrow comes from the other side
      const comes = currentFrom(w.currentSet)
      const a = angleOf(comes, course)
      const angle = a.text
      const to = w.currentSet === null ? '' : `, ${t('weather.currentTo')} ${format('bearing', w.currentSet)}`
      return { from: comes, text, angle, label: [`${t('weather.current')} ${text}${to}`, angle].filter(Boolean).join(', ') }
    }
    case 'rain': {
      if (w.precipitation === null) {
        // a recording has the amount only (0.20)
        if (w.rain1h === null) return null
        const text = format('precipitation', w.rain1h)
        return { from: null, text, angle: null, label: `${t('topic.rainAmount')} ${text}` }
      }
      const chance = format('percent', w.precipitation)
      const amount = w.rain1h ? format('precipitation', w.rain1h) : null
      const text = amount ? `${chance} · ${amount}` : chance
      return { from: null, text, angle: null, label: `${t('topic.rainChance')} ${text}` }
    }
    case 'temperature': {
      if (w.temperature === null) return null
      const text = format('temperature', w.temperature, 0)
      const feels = w.feelsLike === null ? '' : `, ${t('topic.feelsLike', { value: format('temperature', w.feelsLike, 0) })}`
      return { from: null, text, angle: null, label: `${t('topic.air')} ${text}${feels}` }
    }
    case 'tide': {
      if (w.seaLevel === null) return null
      const text = format('waveHeight', w.seaLevel, 1)
      const way = nextSeaLevel == null || Math.abs(nextSeaLevel - w.seaLevel) < TIDE_STILL ? undefined : nextSeaLevel > w.seaLevel ? 'up' : 'down'
      const words = way ? `, ${t(way === 'up' ? 'weather.tide.rising' : 'weather.tide.falling')}` : ''
      return { from: null, ...(way ? { tide: way } : {}), text, angle: null, label: `${t('topic.seaLevel')} ${text}${words}` }
    }
  }
}

/**
 * A track's Boat tab badge (0.20, owner's decision: markers and the outlined boat show the chosen tile's value): the
 * speed over ground (m/s) in the user's unit, or the heel (rad, either side) in whole degrees; no arrow, no angle.
 */
export function boatBadge(kind: 'speed' | 'heel', value: number | null): TopicBadge | null {
  if (value === null || !Number.isFinite(value)) return null
  if (kind === 'speed') {
    const text = format('speed', value)
    return { from: null, text, angle: null, label: `${t('boatTab.sog')} ${text}` }
  }
  const text = `${Math.round(Math.abs((value * 180) / Math.PI))}°`
  return { from: null, text, angle: null, label: `${t('history.heel')} ${text}` }
}

/**
 * A marker's second row (2026-12-19, owner's decisions): when the boat is there and how far it has come, as the
 * table's rows ("18:00", "10 nm"), the time under the value and the distance under the angle; the weekday too on a
 * day after the first marker's (`firstTs`), so a passage over several days reads right. `along` in m (null: no
 * distance).
 */
export function markerWhen(ts: string, along: number | null | undefined, firstTs: string): { time: string; distance: string | null } {
  const time = dayKey(ts) === dayKey(firstTs) ? formatTime(ts) : formatWeekdayTime(ts)
  return { time, distance: along == null ? null : format('distance', along, 0) }
}
