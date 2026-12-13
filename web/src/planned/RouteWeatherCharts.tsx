import { useMemo } from 'react'
import type { RouteWeather, RouteWeatherSample } from '../api/schema.gen.ts'
import type { ChartDecoration } from '../charts/TimeChart.tsx'
import type { ChartData } from '../charts/series.ts'
import { currentUnitsKey } from '../format/units.ts'
import { formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { WeatherCharts, weatherChartData } from '../weather/WeatherCharts.tsx'
import { isMarked } from './routeWeather.ts'

/** The timeline → chart columns, in display units. */
export function routeChartData(timeline: RouteWeatherSample[]): ChartData {
  return weatherChartData(
    timeline.map((s, i) => ({
      ts: s.ts,
      windSpeed: s.weather?.windSpeed ?? null,
      windGust: s.weather?.windGust ?? null,
      waveHeight: s.weather?.waveHeight ?? null,
      windDirection: s.weather?.windDirection ?? null,
      // the wind's angle to the course only while sailing (before departure and after arrival the boat lies still),
      // and the hours just around both ends, so the line reaches the departure and arrival between two full hours
      course: s.phase === 'passage' || timeline[i + 1]?.phase === 'passage' || timeline[i - 1]?.phase === 'passage' ? s.direction : null,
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

/**
 * Wind with gusts and, where the sea has them, waves over the passage, from some hours before departure to some
 * after arrival (owner's decision: so leaving earlier or later can be judged). Two charts, one axis each, sharing
 * the crosshair; `onHover` gives the timeline index, which moves the outlined boat on the map.
 */
export function RouteWeatherCharts({ answer, hovered, onHover }: { answer: RouteWeather; hovered: number | null; onHover: (i: number | null) => void }) {
  const unitsKey = currentUnitsKey()
  const data = useMemo(() => routeChartData(answer.timeline), [answer.timeline, unitsKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const decorate = useMemo(() => routeDecoration(answer), [answer])
  // always the passage with the same hours around it, also where the forecast has not begun yet (departure now):
  // stepping the departure moves the charts, departure and arrival keep their place (owner's wish)
  const range: [number, number] = [
    Date.parse(answer.depart) / 1000 - ROUTE_BEFORE_HOURS * 3600,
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
      caption={sample ? `${formatWeekdayTime(sample.ts)} · ${t(`routeWeather.phase.${sample.phase}`)}` : t('routeWeather.chartHint')}
      syncKey="route-weather"
    />
  )
}
