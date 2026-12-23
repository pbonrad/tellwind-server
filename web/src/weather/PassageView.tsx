import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { Position, RouteRatingWarning, RouteWeather } from '../api/schema.gen.ts'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { formatWeekdayTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import type { ExpectedBoat, MapBadge } from '../map/BoatMap.tsx'
import { alongNearest, positionAlong } from '../map/geometry.ts'
import { RouteWeatherCharts } from '../planned/RouteWeatherCharts.tsx'
import { forecastStopsAt } from '../planned/routeWeather.ts'
import { AlertsList, alertKey, mergeAlerts, SHOWN_ELSEWHERE } from './AlertsList.tsx'
import { topicBadge } from './badges.ts'
import { HarbourTides } from './HarbourTides.tsx'
import { alertLabel, alertsAt, alertStretch, levelStretches, sampleAlong, type PassageMap } from './passage.ts'
import { markerSamples } from './timeline.ts'
import { TopicPanel } from './TopicPanel.tsx'
import { TopicTable } from './TopicTable.tsx'
import { topicSummary, type Topic } from './topics.ts'
import { useTopicPanel, type TopicSource } from './useTopicPanel.ts'
import { RatingBadge, TopicTiles } from './WeatherOverview.tsx'

/** What a forecast passage needs: the route page's answer, or the dashboard's for the way ahead (0.28). */
export type PassageAnswer = Pick<RouteWeather, 'depart' | 'arrive' | 'points' | 'timeline' | 'harbourTides' | 'rating' | 'sailIndex' | 'simulated'>

/**
 * The line a passage is drawn on and its length (m). `reverse`: sailed from the line's end. The way ahead gives only the
 * part still to sail, in the direction sailed.
 */
export interface PassageLine {
  line: number[][]
  length: number
  reverse: boolean
  /** The way still ahead of a boat under way: its levels are dashed on the map. */
  ahead?: boolean
}

/**
 * A forecast passage's state and what it draws on the page's map (out of `planned/RouteWeather.tsx` in 0.28, so the
 * dashboard's weather ahead is the same): the topic panel, the alerts hovered or tapped and their stretches, the
 * line by level, the topic's markers, the outlined boat at the moment shown and the mouse on the line. `pinned`: see
 * `useTopicPanel`. Shown by `PassageOverview` and `PassageDetails`.
 */
export function usePassageView({
  data,
  path,
  onMap,
  pinned,
}: {
  data: PassageAnswer | undefined
  path: PassageLine
  onMap: (m: PassageMap) => void
  pinned?: RefObject<HTMLElement | null>
}) {
  const { line, length, reverse, ahead = false } = path
  const source = useMemo<TopicSource | null>(
    () =>
      data ? { values: [...data.points.map((p) => p.weather), ...data.timeline.map((s) => s.weather)], warnings: data.rating.warnings, timeline: data.timeline } : null,
    [data],
  )
  const panel = useTopicPanel(source, pinned)
  const { topic, hovered, setHovered, pickedKey } = panel
  const passage = useMemo(() => (data ? { points: data.points, reverse } : null), [data, reverse])
  const levels = useMemo(() => {
    if (!passage) return null
    const stretches = levelStretches(passage, line, length)
    return ahead ? stretches.map((s) => ({ ...s, properties: { ...s.properties, ahead } })) : stretches
  }, [passage, line, length, ahead])
  // an alert's stretches on the map (2026-12-17, owner's wish): while hovered (or focused), else the tapped one's while
  // its moment shows; a merged alert marks each of its runs, never the gaps between them
  const [hoverRuns, setHoverRuns] = useState<RouteRatingWarning[] | null>(null)
  const [pickedRuns, setPickedRuns] = useState<RouteRatingWarning[] | null>(null)
  // a new answer (another departure or direction) has other alerts
  useEffect(() => {
    setHoverRuns(null)
    setPickedRuns(null)
  }, [data])
  // the alerts the list shows (merged), for the marks on the map's badges and the moment's
  const listed = useMemo(() => (data ? mergeAlerts(data.rating.warnings.filter((w) => !SHOWN_ELSEWHERE.has(w.kind))) : []), [data])
  // the listed alerts the moment shown lies in (2026-12-18, owner's wish): their rows lit, the runs holding it marked
  // on the map when no alert is hovered or tapped, and a mark on the outlined boat's badge
  const at = data && hovered !== null ? data.timeline[hovered] : undefined
  const inAlerts = useMemo(() => (passage && at ? alertsAt(passage, listed, at) : []), [passage, listed, at])
  const atKeys = useMemo(() => new Set(inAlerts.map((a) => alertKey(a.alert))), [inAlerts])
  const momentRuns = useMemo(() => (inAlerts.length ? inAlerts.flatMap((a) => a.runs) : null), [inAlerts])
  const markRuns = hoverRuns ?? (pickedKey ? pickedRuns : null) ?? momentRuns
  const marked = useMemo(
    () => (passage && markRuns ? markRuns.flatMap((w) => alertStretch(passage, w, line, length)) : null),
    [passage, markRuns, line, length],
  )
  // the chosen topic at the marker places (the table's rows), on the route's own line
  const badges = useMemo((): MapBadge[] | null => {
    if (!data || !passage) return null
    return markerSamples(data).flatMap((i) => {
      const s = data.timeline[i]!
      const badge = topicBadge(topic, s.weather, s.phase === 'after' ? null : s.direction, data.timeline[i + 1]?.weather?.seaLevel)
      if (!badge) return []
      // the alert list's mark where the marker lies in an alert (2026-12-18, owner's wish), as on the outlined boat's
      const alert = alertLabel(alertsAt(passage, listed, s).map((a) => a.alert))
      // the route's line there too: the badge goes beside it (2026-12-18)
      const { position, direction } = positionAlong(reverse, line, length, s.along)
      return [{ position, direction, ts: s.ts, along: s.along, badge, alert }]
    })
  }, [data, passage, reverse, line, length, topic, listed])
  // the outlined boat on the route's own line, with the chosen topic's badge (0.18; the wind's before), its angle to
  // the sample's course before departure and under way, not after arrival
  const boatAt = at ? positionAlong(reverse, line, length, at.along) : null
  const badge = data && at && hovered !== null ? topicBadge(topic, at.weather, at.phase === 'after' ? null : at.direction, data.timeline[hovered + 1]?.weather?.seaLevel) : null
  const alert = alertLabel(inAlerts.map((a) => a.alert))
  // the moment's time and distance under its badge, as on the markers (2026-12-19, owner's wish)
  const expected: ExpectedBoat | null = boatAt && at ? { ...boatAt, badge, alert, when: { ts: at.ts, along: at.along, firstTs: data!.depart } } : null
  // the mouse on the route's line (2026-12-18, owner's wish): the passage's sample nearest that point along the route
  const hoverFrom = useRef({ data, path, setHovered })
  hoverFrom.current = { data, path, setHovered }
  const onHover = useCallback((p: Position | null) => {
    const { data, path, setHovered } = hoverFrom.current
    if (!p || !data) return setHovered(null)
    setHovered(sampleAlong(data.timeline, alongNearest(path.reverse, path.line, path.length, p.longitude, p.latitude)))
  }, [])
  // the wind overlay's hour (0.21, owner's wish): the moment pointed at, else the departure
  const windAt = at?.ts ?? data?.depart ?? null
  useEffect(
    () => {
      onMap({ expected, levels, marked, badges, onHover, at: windAt })
    },
    [levels, marked, badges, expected?.position.latitude, expected?.position.longitude, badge?.label, alert?.label, at?.ts, windAt], // eslint-disable-line react-hooks/exhaustive-deps
  )
  return { ...panel, atKeys, setHoverRuns, setPickedRuns }
}

type View = ReturnType<typeof usePassageView>

/**
 * The passage at a glance (0.18, owner's decisions): how demanding it is, the alerts that make it so (owner's wish
 * after the UX review), then a tile per topic over the passing times, right above the charts a tile chooses.
 */
/** `compact`: no word about alerts when there are none (the dashboard). */
export function PassageOverview({ answer, view, compact = false }: { answer: PassageAnswer; view: View; compact?: boolean }) {
  const summary = useMemo(() => topicSummary(answer.points.map((p) => p.weather), answer.harbourTides, answer.arrive), [answer])
  return (
    <div className="route-passage-overview">
      <RatingBadge rating={answer.rating} sailIndex={answer.sailIndex} />
      <AlertsList
        quiet={compact}
        warnings={answer.rating.warnings}
        picked={view.pickedKey}
        at={view.atKeys}
        onPick={(w, key) => {
          view.pickAlert(w, key)
          view.setPickedRuns(w.runs)
        }}
        onMark={view.setHoverRuns}
      />
      <TopicTiles summary={summary} topic={view.topic} onTopic={view.chooseTopic} enabled={view.enabled} label={t('routeWeather.extremes')} />
    </div>
  )
}

/** Where the forecast stops, the chosen topic's charts and table, and what it is not for. */
export function PassageDetails({
  answer,
  view,
  from,
  to,
  pan,
  hint,
  compact = false,
}: {
  answer: PassageAnswer
  view: View
  /** The ends' names, for the harbour tides. */
  from: string
  to: string
  /** The charts dragged sideways move the departure (the route page). */
  pan?: { shiftSeconds: number; onPan: (hours: number, done: boolean) => void; holdScale: boolean }
  /** The line above the charts while nothing is pointed at. */
  hint?: string
  /** Without the table (the dashboard, owner's decision 2026-12-23: the map's markers and the chart say the same). */
  compact?: boolean
}) {
  const { topic, panel, notes, hovered, setHovered } = view
  const stops = forecastStopsAt(answer.points)
  return (
    <>
      {stops ? <p className="route-weather-beyond muted">{t('routeWeather.beyond', { when: formatWeekdayTime(stops) })}</p> : null}
      <TopicPanel topic={topic} panel={panel}>
        <RouteWeatherCharts answer={answer} topic={topic} notes={notes} hovered={hovered} onHover={setHovered} {...pan} {...(hint ? { hint } : {})} />
        {topic === 'tide' ? <HarbourTides tides={answer.harbourTides} from={from} to={to} /> : null}
        {compact ? null : <PassageTable answer={answer} topic={topic} hovered={hovered} onHover={setHovered} />}
      </TopicPanel>
      <p className="weather-source muted">
        {t('routeWeather.notForNavigation')}
        {answer.simulated ? null : (
          <>
            {' '}
            <WeatherCredit source="open-meteo" />
          </>
        )}
      </p>
    </>
  )
}

/**
 * The table at the marker places (0.18, owner's decisions: at most 12 rows, the chosen topic's columns); its rows
 * are timeline samples, so a row's moment is the charts' too.
 */
function PassageTable({ answer, topic, hovered, onHover }: { answer: PassageAnswer; topic: Topic; hovered: number | null; onHover: (i: number | null) => void }) {
  const rows = useMemo(() => {
    const row = (i: number) => {
      const s = answer.timeline[i]
      return s && { ts: s.ts, along: s.along, course: s.phase === 'after' ? null : s.direction, weather: s.weather }
    }
    return markerSamples(answer).map((i) => ({ i, row: row(i)!, next: row(i + 1) }))
  }, [answer])
  return <TopicTable rows={rows} topic={topic} label={t('routeWeather.tableTitle')} hovered={hovered} onHover={onHover} />
}
