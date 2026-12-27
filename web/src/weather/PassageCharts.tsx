import { useMemo } from 'react'
import type { RouteWeatherValues } from '../api/schema.gen.ts'
import type { ChartArrows, ChartDecoration } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { currentUnitsKey, format, toDisplay } from '../format/units.ts'
import { formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { WeatherCharts, weatherChartData } from './WeatherCharts.tsx'
import type { Topic } from './topics.ts'
import { badgeTurn, topicBadge } from './badges.ts'
import { angleText, currentFrom } from './pointOfSail.ts'

/**
 * A sample of a passage's timeline, whatever made it (out of planned/ in 0.20: a route's forecast, a track's
 * recording): `model` only on a track (the model's wind beside the boat's).
 */
export interface PassageSample {
  ts: string
  /** m from the departure */
  along: number
  phase: 'before' | 'passage' | 'after'
  direction: number
  weather: RouteWeatherValues | null
  model?: { windSpeed: number | null } | null
}

/** The timeline → chart columns, in display units; a track's also the model's wind. */
export function passageChartData(timeline: PassageSample[]): ChartData {
  const data = weatherChartData(
    timeline.map((s) => ({
      ts: s.ts,
      windSpeed: s.weather?.windSpeed ?? null,
      windGust: s.weather?.windGust ?? null,
      waveHeight: s.weather?.waveHeight ?? null,
      windDirection: s.weather?.windDirection ?? null,
      currentDrift: s.weather?.currentDrift ?? null,
      currentRough: s.weather?.currentRough,
      rainChance: s.weather?.precipitation ?? null,
      rain: s.weather?.rain1h ?? null,
      temperature: s.weather?.temperature ?? null,
      feelsLike: s.weather?.feelsLike ?? null,
      seaLevel: s.weather?.seaLevel ?? null,
    })),
  )
  // the model's wind where the boat measured its own (0.20, owner's decision): a faint line beside it
  if (timeline.some((s) => s.model?.windSpeed != null)) {
    data.y.modelWind = timeline.map((s) => (s.model?.windSpeed == null ? null : toDisplay('windSpeed', s.model.windSpeed)))
  }
  return data
}

/**
 * What the legend doesn't say, for the hovered hour (0.18; all of it since the table went, 2026-12-24): where the wind and
 * waves come from, the waves' period, where the current flows, each with its angle to `course` (rad, null: none), the sky.
 */
export function topicDetail(topic: Topic, s: PassageSample | undefined, course: number | null = null): string | null {
  const w = s?.weather
  if (!w) return null
  switch (topic) {
    case 'wind':
      return w.windDirection === null ? null : [t('topic.from', { bearing: format('bearing', w.windDirection) }), angleText(w.windDirection, course)].filter(Boolean).join(', ')
    case 'rain':
    case 'temperature':
      return w.description || null
    case 'waves':
      return (
        [
          w.waveDirection === null ? null : t('topic.from', { bearing: format('bearing', w.waveDirection) }),
          angleText(w.waveDirection, course),
          (w.wavePeakPeriod ?? w.wavePeriod) === null ? null : format('period', w.wavePeakPeriod ?? w.wavePeriod),
        ]
          .filter(Boolean)
          .join(', ') || null
      )
    case 'current':
      return w.currentSet === null ? null : [t('topic.flowsTo', { bearing: format('bearing', w.currentSet) }), angleText(currentFrom(w.currentSet), course), w.currentRough ? t('current.rough') : null].filter(Boolean).join(', ')
    default:
      return null
  }
}

/**
 * The chosen topic's charts over a passage (0.18 for routes; 0.20 a track's too), one axis each, sharing the
 * crosshair; `onHover` gives the timeline index, which moves the outlined boat on the map. The topic's arrow at every
 * sample hour over the first chart, grey outside `active` (before departure, after arrival).
 */
export function PassageCharts({
  timeline,
  range,
  active,
  decorate,
  topic,
  hovered,
  onHover,
  hint,
  courseAt = (s) => (s.phase === 'after' ? null : s.direction),
  syncKey,
  onPan,
  holdScale = false,
  smooth = false,
}: {
  timeline: PassageSample[]
  range: [number, number]
  /** The passage itself [departure, arrival] (unix s): arrows outside it are grey. */
  active: [number, number]
  decorate: ChartDecoration
  topic: Topic
  hovered: number | null
  onHover: (i: number | null) => void
  /** The line above the charts while nothing is pointed at. */
  hint: string
  /** What a sample's angles are measured against (a track's: `courseOf`); null: no angle. */
  courseAt?: (s: PassageSample, i: number) => number | null
  syncKey: string
  /** Dragging the charts sideways (a route's departure, 2026-12-19). */
  onPan?: (hours: number, done: boolean) => void
  /** Hold the y axes while dragging (`TimeChart.holdScale`). */
  holdScale?: boolean
  /** Curves (`TimeChart.smooth`): a route's forecast, not a track's recording. */
  smooth?: boolean
}) {
  const unitsKey = currentUnitsKey()
  const data = useMemo(() => passageChartData(timeline), [timeline, unitsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const sample = hovered !== null ? timeline[hovered] : undefined
  // the topic's arrow at every hour over its first chart (0.18, owner's wish after a Windy-like app); the band also
  // where nothing has a direction (rain, temperature), so every topic's chart starts at the same place under the tiles
  const arrows = useMemo((): ChartArrows => {
    const turn = timeline.map((s, i) => {
      const badge = topicBadge(topic, s.weather, s.phase === 'after' ? null : s.direction, timeline[i + 1]?.weather?.seaLevel)
      return badge ? badgeTurn(badge) : null
    })
    return { turn, active }
  }, [timeline, topic, active[0], active[1]]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <WeatherCharts
      data={data}
      range={range}
      decorate={decorate}
      hovered={hovered}
      onHover={onHover}
      caption={
        sample
          ? [
              formatWeekdayTime(sample.ts),
              // under way how far, as on the map's markers (the map may be out of view on a phone); else still there or arrived
              sample.phase === 'passage' ? format('distance', sample.along, 0) : t(`routeWeather.phase.${sample.phase}`),
              topicDetail(topic, sample, courseAt(sample, hovered!)),
            ].filter(Boolean).join(' · ')
          : hint
      }
      syncKey={syncKey}
      topic={topic}
      arrows={arrows}
      {...(onPan ? { onPan } : {})}
      holdScale={holdScale}
      smooth={smooth}
    />
  )
}
