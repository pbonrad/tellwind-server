import { useMemo } from 'react'
import type { RouteWeather, RouteWeatherSample } from '../api/schema.gen.ts'
import type { ChartDecoration } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { currentUnitsKey, format } from '../format/units.ts'
import { formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { WeatherCharts, weatherChartData } from '../weather/WeatherCharts.tsx'
import type { Topic } from '../weather/topics.ts'
import { isMarked } from './routeWeather.ts'

/** The timeline → chart columns, in display units. */
export function routeChartData(timeline: RouteWeatherSample[]): ChartData {
  return weatherChartData(
    timeline.map((s) => ({
      ts: s.ts,
      windSpeed: s.weather?.windSpeed ?? null,
      windGust: s.weather?.windGust ?? null,
      waveHeight: s.weather?.waveHeight ?? null,
      windDirection: s.weather?.windDirection ?? null,
      // the wind's angle to the course before departure (to the first leg: as if leaving at that hour) and under way;
      // it stops at arrival (owner's decision: a moored boat has no course), whose own sample ends the line
      course: s.phase === 'after' ? null : s.direction,
      currentDrift: s.weather?.currentDrift ?? null,
      rainChance: s.weather?.precipitation ?? null,
      rain: s.weather?.rain1h ?? null,
      temperature: s.weather?.temperature ?? null,
      feelsLike: s.weather?.feelsLike ?? null,
      seaLevel: s.weather?.seaLevel ?? null,
    })),
  )
}

/** Hours shown before departure and after arrival: the server's `MARGIN_HOURS` / `AFTER_HOURS` (planned/weather.ts). */
export const ROUTE_BEFORE_HOURS = 1
export const ROUTE_AFTER_HOURS = 6

/** Departure and arrival lines, the hours before and after shaded, and the marked hours (± half an hour). */
export function routeDecoration(answer: Pick<RouteWeather, 'depart' | 'arrive' | 'timeline'>): ChartDecoration {
  const [depart, arrive] = [Date.parse(answer.depart) / 1000, Date.parse(answer.arrive) / 1000]
  const marked: Array<[number, number]> = answer.timeline
    .filter((s) => s.phase === 'passage' && isMarked(s.flags))
    .map((s) => {
      const x = Date.parse(s.ts) / 1000
      return [Math.max(depart, x - 1800), Math.min(arrive, x + 1800)]
    })
  return {
    lines: [depart, arrive],
    outside: [depart, arrive],
    marked,
    markedColor: '#f59e0b',
  }
}

/** What the legend doesn't say, for the hovered hour (0.18): where waves come from and their period, where the current flows. */
export function topicDetail(topic: Topic, s: RouteWeatherSample | undefined): string | null {
  const w = s?.weather
  if (!w) return null
  switch (topic) {
    case 'waves':
      return [
        w.waveDirection === null ? null : t('topic.from', { bearing: format('bearing', w.waveDirection) }),
        w.wavePeakPeriod === null ? null : format('period', w.wavePeakPeriod),
      ]
        .filter(Boolean)
        .join(', ') || null
    case 'current':
      return w.currentSet === null ? null : t('topic.flowsTo', { bearing: format('bearing', w.currentSet) })
    default:
      return null
  }
}

/**
 * The chosen topic's charts over the passage (0.18; before: wind with gusts and waves), from some hours before
 * departure to some after arrival (owner's decision: so leaving earlier or later can be judged), one axis each,
 * sharing the crosshair; `onHover` gives the timeline index, which moves the outlined boat on the map.
 */
export function RouteWeatherCharts({
  answer,
  topic,
  hovered,
  onHover,
}: {
  answer: RouteWeather
  topic: Topic
  hovered: number | null
  onHover: (i: number | null) => void
}) {
  const unitsKey = currentUnitsKey()
  const data = useMemo(() => routeChartData(answer.timeline), [answer.timeline, unitsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const decorate = useMemo(() => routeDecoration(answer), [answer])
  // the passage with the same hours around it, so stepping the departure moves the charts and departure / arrival
  // keep their place (owner's wish, 0.16); but from the first forecast hour where the forecast has not begun yet
  // (departure now): no empty left edge (0.18, owner's decision)
  const first = answer.timeline[0] ? Date.parse(answer.timeline[0].ts) / 1000 : -Infinity
  const range: [number, number] = [
    Math.max(Date.parse(answer.depart) / 1000 - ROUTE_BEFORE_HOURS * 3600, Math.min(first, Date.parse(answer.depart) / 1000)),
    Date.parse(answer.arrive) / 1000 + ROUTE_AFTER_HOURS * 3600,
  ]
  const sample = hovered !== null ? answer.timeline[hovered] : undefined
  return (
    <WeatherCharts
      data={data}
      range={range}
      decorate={decorate}
      hovered={hovered}
      onHover={onHover}
      caption={
        sample
          ? [formatWeekdayTime(sample.ts), t(`routeWeather.phase.${sample.phase}`), topicDetail(topic, sample)].filter(Boolean).join(' · ')
          : t('routeWeather.chartHint')
      }
      syncKey="route-weather"
      topic={topic}
    />
  )
}
