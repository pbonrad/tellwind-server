import { useMemo } from 'react'
import type { ChartDecoration } from '../charts/TimeChart.tsx'
import { t } from '../i18n/index.ts'
import type { NoteWindow } from '../weather/timeline.ts'
import type { Topic } from '../weather/topics.ts'
import type { PassageAnswer } from '../weather/PassageView.tsx'
import { PassageCharts, passageChartData } from '../weather/PassageCharts.tsx'

/** The timeline → chart columns, in display units (shared with tracks since 0.20). */
export const routeChartData = passageChartData

/** Hours shown before departure and after arrival: the server's `MARGIN_HOURS` / `AFTER_HOURS` (planned/weather.ts). */
export const ROUTE_BEFORE_HOURS = 1
export const ROUTE_AFTER_HOURS = 6

/**
 * Departure and arrival lines, the hours before and after shaded (`outside`, a route's), and the chosen topic's
 * sailing notes hatched inside the passage. Alerts mark no hours (2026-12-17, owner's decision: the curve, the level
 * and the alert list say it). A track (0.20) has no hours around it: no lines, nothing shaded.
 */
export function routeDecoration(answer: { depart: string; arrive: string }, notes: NoteWindow[] = [], outside = true): ChartDecoration {
  const [depart, arrive] = [Date.parse(answer.depart) / 1000, Date.parse(answer.arrive) / 1000]
  return {
    ...(outside ? { lines: [depart, arrive], outside: [depart, arrive] as [number, number] } : {}),
    // a beat or too little wind: calm, not the warning colour (2026-12-17, owner's decision)
    noted: notes
      .map((n) => ({ from: Math.max(depart, n.from / 1000), to: Math.min(arrive, n.to / 1000), hatch: n.kind === 'upwind' ? ('rising' as const) : ('falling' as const) }))
      .filter((n) => n.to > n.from),
  }
}

/**
 * The chosen topic's charts over the passage (0.18; before: wind with gusts and waves), from some hours before
 * departure to some after arrival (owner's decision: so leaving earlier or later can be judged). Dragged sideways they
 * move the departure (2026-12-19, owner's decision): while dragging, and after it until the new forecast is in, `shiftSeconds` slides the window over the loaded
 * timeline (the curves move, departure and arrival keep their place); the page asks for the new departure on release.
 */
export function RouteWeatherCharts({
  answer,
  topic,
  notes = [],
  hovered,
  onHover,
  shiftSeconds = 0,
  onPan,
  holdScale = false,
  hint = t('routeWeather.chartHint'),
}: {
  answer: PassageAnswer
  topic: Topic
  /** The sailing notes' hours (2026-12-17), hatched calm. */
  notes?: NoteWindow[]
  hovered: number | null
  onHover: (i: number | null) => void
  /** How far the departure shown lies after the loaded answer's (s; dragged, or asked for and not in yet); else 0. */
  shiftSeconds?: number
  onPan?: (hours: number, done: boolean) => void
  /** The y axes held (owner's decision 2026-12-19): while dragging and until the chosen departure's answer is in. */
  holdScale?: boolean
  /** The line above the charts while nothing is pointed at. */
  hint?: string
}) {
  const shift = shiftSeconds
  const [depart, arrive] = [Date.parse(answer.depart) / 1000 + shift, Date.parse(answer.arrive) / 1000 + shift]
  // the sailing notes belong to the loaded departure: not while sliding
  const decorate = useMemo(
    () =>
      shift === 0
        ? routeDecoration(answer, notes)
        : routeDecoration({ depart: new Date(depart * 1000).toISOString(), arrive: new Date(arrive * 1000).toISOString() }),
    [answer, notes, shift], // eslint-disable-line react-hooks/exhaustive-deps
  )
  // the passage with the same hours around it, so stepping the departure moves the charts and departure / arrival
  // keep their place (owner's wish, 0.16); but from the first forecast hour where the forecast has not begun yet
  // (departure now): no empty left edge (0.18, owner's decision)
  const first = answer.timeline[0] ? Date.parse(answer.timeline[0].ts) / 1000 : -Infinity
  const range: [number, number] = [Math.max(depart - ROUTE_BEFORE_HOURS * 3600, Math.min(first, depart)), arrive + ROUTE_AFTER_HOURS * 3600]
  return (
    <PassageCharts
      timeline={answer.timeline}
      range={range}
      active={[depart, arrive]}
      decorate={decorate}
      topic={topic}
      hovered={hovered}
      onHover={onHover}
      hint={hint}
      phaseWords
      syncKey="route-weather"
      {...(onPan ? { onPan } : {})}
      holdScale={holdScale}
    />
  )
}
