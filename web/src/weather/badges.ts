import type { RouteWeatherValues } from '../api/schema.gen.ts'
import { format, measure } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { pointOfSail, type Side } from './pointOfSail.ts'
import { angleText, currentRuns } from './TopicTable.tsx'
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
  /** Its number alone, for the strip above the charts: "12", "0.8". */
  short: string
  /** The angle to the course ("52° STBD", the current "… · against"); null without. */
  angle: string | null
  side: Side
  /** All of it in words, for screen readers and the tooltip. */
  label: string
}

/** The sea level changing less than this (m) in an hour counts as still (the tide's way). */
const TIDE_STILL = 0.02

const angleOf = (from: number | null, course: number | null): { text: string | null; side: Side } => ({
  text: angleText(from, course),
  side: pointOfSail(from, course)?.side ?? null,
})

/**
 * The badge of `topic` for the forecast `w` where the boat sails `course` (rad; null: no angle, e.g. after
 * arrival); `nextSeaLevel` the hour after's, for the tide's way. Null where the topic has no value there.
 */
export function topicBadge(topic: Topic, w: RouteWeatherValues | null, course: number | null, nextSeaLevel?: number | null): TopicBadge | null {
  if (!w) return null
  const from = (dir: number | null) => (dir === null ? '' : `, ${t('weather.from')} ${format('bearing', dir)}`)
  switch (topic) {
    case 'wind': {
      if (w.windSpeed === null) return null
      const speed = measure('windSpeed', w.windSpeed, 0)
      const gust = w.windGust === null ? null : measure('windSpeed', w.windGust, 0).value
      const a = angleOf(w.windDirection, course)
      const text = gust === null ? `${speed.value} ${speed.unit}` : `${speed.value} (${gust}) ${speed.unit}`
      return { from: w.windDirection, text, short: speed.value, angle: a.text, side: a.side, label: [`${t('weather.wind')} ${text}${from(w.windDirection)}`, a.text].filter(Boolean).join(', ') }
    }
    case 'waves': {
      if (w.waveHeight === null) return null
      const text = format('waveHeight', w.waveHeight)
      const a = angleOf(w.waveDirection, course)
      return { from: w.waveDirection, text, short: measure('waveHeight', w.waveHeight).value, angle: a.text, side: a.side, label: [`${t('weather.waves')} ${text}${from(w.waveDirection)}`, a.text].filter(Boolean).join(', ') }
    }
    case 'current': {
      if (w.currentDrift === null) return null
      const text = format('speed', w.currentDrift)
      // the set is where it flows to: the arrow comes from the other side
      const comes = w.currentSet === null ? null : w.currentSet + Math.PI
      const a = angleOf(comes, course)
      const runs = currentRuns(w.currentSet, course)
      const angle = [a.text, runs && t(`topic.current.${runs}`)].filter(Boolean).join(' · ') || null
      const to = w.currentSet === null ? '' : `, ${t('weather.currentTo')} ${format('bearing', w.currentSet)}`
      return { from: comes, text, short: measure('speed', w.currentDrift).value, angle, side: a.side, label: [`${t('weather.current')} ${text}${to}`, angle].filter(Boolean).join(', ') }
    }
    case 'rain': {
      if (w.precipitation === null) return null
      const chance = format('percent', w.precipitation)
      const amount = w.rain1h ? format('precipitation', w.rain1h) : null
      const text = amount ? `${chance} · ${amount}` : chance
      return { from: null, text, short: measure('percent', w.precipitation).value, angle: null, side: null, label: `${t('topic.rainChance')} ${text}` }
    }
    case 'temperature': {
      if (w.temperature === null) return null
      const text = format('temperature', w.temperature, 0)
      const feels = w.feelsLike === null ? '' : `, ${t('topic.feelsLike', { value: format('temperature', w.feelsLike, 0) })}`
      return { from: null, text, short: measure('temperature', w.temperature, 0).value, angle: null, side: null, label: `${t('topic.air')} ${text}${feels}` }
    }
    case 'tide': {
      if (w.seaLevel === null) return null
      const text = format('waveHeight', w.seaLevel, 1)
      const way = nextSeaLevel == null || Math.abs(nextSeaLevel - w.seaLevel) < TIDE_STILL ? undefined : nextSeaLevel > w.seaLevel ? 'up' : 'down'
      const words = way ? `, ${t(way === 'up' ? 'weather.tide.rising' : 'weather.tide.falling')}` : ''
      return { from: null, ...(way ? { tide: way } : {}), text, short: measure('waveHeight', w.seaLevel, 1).value, angle: null, side: null, label: `${t('topic.seaLevel')} ${text}${words}` }
    }
  }
}
