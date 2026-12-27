import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Position, RouteRatingWarning, TrackDetail, TrackWeather as TrackWeatherAnswer, TrackWeatherSample } from '../api/schema.gen.ts'
import type { ExpectedBoat, MapBadge } from '../map/BoatMap.tsx'
import { CurrentCredit, WeatherCredit } from '../components/WeatherCredit.tsx'
import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { t } from '../i18n/index.ts'
import { nearestAlong, positionAlong } from '../map/geometry.ts'
import { AlertsList, alertKey, mergeAlerts, SHOWN_ELSEWHERE } from '../weather/AlertsList.tsx'
import { HarbourTides } from '../weather/HarbourTides.tsx'
import { PassageCharts } from '../weather/PassageCharts.tsx'
import { PassageLoading } from '../weather/PassageLoading.tsx'
import { alertLabel, alertsAt, alertStretch, levelStretches, sampleAlong, type PassageMap } from '../weather/passage.ts'
import { topicBadge } from '../weather/badges.ts'
import { markerSamples } from '../weather/timeline.ts'
import { TopicPanel } from '../weather/TopicPanel.tsx'
import { TopicTable } from '../weather/TopicTable.tsx'
import { topicSummary, type Topic } from '../weather/topics.ts'
import { useTopicPanel, type TopicSource } from '../weather/useTopicPanel.ts'
import { RatingBadge, TopicTiles } from '../weather/WeatherOverview.tsx'
import { routeDecoration } from '../planned/RouteWeatherCharts.tsx'
import { useTrackWeather } from './queries.ts'

/** Where the map shows the boat for a moment (an outlined boat, as on a route's weather). */
export type ExpectedAt = ExpectedBoat | null

const TAU = 2 * Math.PI

/**
 * The course a sample's angles are measured against: where the boat measured its wind angle, the heading that angle
 * was taken from (TWD − TWA), so the table and the badges say what the boat measured (0.20, owner's decision); else
 * its course over ground.
 */
export function courseOf(s: Pick<TrackWeatherSample, 'direction' | 'twa' | 'windSource' | 'weather'>): number {
  const from = s.weather?.windDirection
  return s.windSource === 'boat' && s.twa !== null && from != null ? (((from - s.twa) % TAU) + TAU) % TAU : s.direction
}

/**
 * A track's weather like a route's (release 0.20, owner's decisions 2026-12-18): the level, the alerts, the six
 * tiles and the chosen topic's charts and table, without the route's departure and arrival block (the track's header
 * has them). The wind is the boat's own where it measured one, and the chart draws the model's
 * faintly beside it. The level colours, the topic's markers and the outlined boat go to the page's map (`onMap`).
 * The owner's track (`boatId`) or one behind a share link (`token`).
 */
export function TrackWeather({
  source,
  track,
  onMap,
  compact = false,
}: {
  source: { boatId: string } | { token: string }
  track: Pick<TrackDetail, 'id' | 'start' | 'end' | 'ended' | 'geometry' | 'distance'>
  onMap: (m: PassageMap) => void
  /** The dashboard's: no word about alerts when there are none, no table. */
  compact?: boolean
}) {
  const query = useTrackWeather(source, track.id, track.end.ts)
  const data = query.data
  const line = track.geometry.coordinates
  const timeline = data?.timeline
  const topicSource = useMemo<TopicSource | null>(
    () => (data ? { values: data.timeline.map((s) => s.weather), warnings: data.rating.warnings, timeline: data.timeline } : null),
    [data],
  )
  const { topic, enabled, chooseTopic, hovered, setHovered, pickedKey, pickAlert, notes, panel } = useTopicPanel(topicSource)
  // the line by level: the timeline's samples are the points the level was worked out over
  const passage = useMemo(() => (data ? { points: data.timeline, reverse: false } : null), [data])
  const levels = useMemo(() => (passage ? levelStretches(passage, line, track.distance) : null), [passage, line, track.distance])
  const [hoverRuns, setHoverRuns] = useState<RouteRatingWarning[] | null>(null)
  const [pickedRuns, setPickedRuns] = useState<RouteRatingWarning[] | null>(null)
  useEffect(() => {
    setHoverRuns(null)
    setPickedRuns(null)
  }, [data])
  const listed = useMemo(() => (data ? mergeAlerts(data.rating.warnings.filter((w) => !SHOWN_ELSEWHERE.has(w.kind))) : []), [data])
  const moment = timeline && hovered !== null ? timeline[hovered] : undefined
  const inAlerts = useMemo(() => (passage && moment ? alertsAt(passage, listed, moment) : []), [passage, listed, moment])
  const atKeys = useMemo(() => new Set(inAlerts.map((a) => alertKey(a.alert))), [inAlerts])
  const momentRuns = useMemo(() => (inAlerts.length ? inAlerts.flatMap((a) => a.runs) : null), [inAlerts])
  const markRuns = hoverRuns ?? (pickedKey ? pickedRuns : null) ?? momentRuns
  const marked = useMemo(
    () => (passage && markRuns ? markRuns.flatMap((w) => alertStretch(passage, w, line, track.distance)) : null),
    [passage, markRuns, line, track.distance],
  )
  const markers = useMemo(() => (data ? markerSamples(data) : []), [data])
  // the chosen topic at the marker places (the table's rows), on the track's own line
  const badges = useMemo((): MapBadge[] | null => {
    if (!data || !passage) return null
    return markers.flatMap((i) => {
      const s = data.timeline[i]!
      const badge = topicBadge(topic, s.weather, courseOf(s), data.timeline[i + 1]?.weather?.seaLevel)
      if (!badge) return []
      const alert = alertLabel(alertsAt(passage, listed, s).map((a) => a.alert))
      const { position, direction } = positionAlong(false, line, track.distance, s.along)
      return [{ position, direction, ts: s.ts, along: s.along, badge, alert }]
    })
  }, [data, passage, markers, topic, listed, line, track.distance])
  const boatAt = moment ? positionAlong(false, line, track.distance, moment.along) : null
  const badge = moment && hovered !== null ? topicBadge(topic, moment.weather, courseOf(moment), timeline![hovered + 1]?.weather?.seaLevel) : null
  const alert = alertLabel(inAlerts.map((a) => a.alert))
  // the moment's time and distance under its badge, as on the markers (2026-12-19, owner's wish)
  const expected: ExpectedBoat | null = boatAt && moment ? { ...boatAt, badge, alert, when: { ts: moment.ts, along: moment.along, firstTs: data!.depart } } : null
  // the mouse on the line: the sample nearest that point along the track, the pass nearest the moment shown when the
  // track crosses itself (0.20)
  const hoverFrom = useRef({ timeline, line, distance: track.distance, setHovered, along: moment?.along ?? null })
  hoverFrom.current = { timeline, line, distance: track.distance, setHovered, along: moment?.along ?? null }
  const onHover = useCallback((p: (Position & { reach?: number }) | null) => {
    const { timeline, line, distance, setHovered, along } = hoverFrom.current
    if (!p || !timeline) return setHovered(null)
    setHovered(sampleAlong(timeline, nearestAlong(line, distance, p.longitude, p.latitude, p.reach ?? 0, along)))
  }, [])
  useEffect(
    () => {
      onMap({ expected, levels, marked, badges, onHover })
    },
    [levels, marked, badges, expected?.position.latitude, expected?.position.longitude, badge?.label, alert?.label, moment?.ts], // eslint-disable-line react-hooks/exhaustive-deps
  )
  // the map's level line, markers and boat go when the tab does
  useEffect(() => () => onMap({ expected: null, levels: null, marked: null, badges: null, onHover: null }), []) // eslint-disable-line react-hooks/exhaustive-deps

  if (!data) {
    return query.isError ? (
      <WeatherUnavailable error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
    ) : (
      <PassageLoading text={t('trackWeather.loading')} />
    )
  }
  if (!data.timeline.some((s) => s.weather)) return <p className="tab-empty muted">{t('weather.unavailable')}</p>
  return (
    <section className="route-weather track-weather" aria-label={t('trackWeather.title')}>
      {/* not dimmed while it loads again: on the dashboard every record makes the track longer (0.28) */}
      <div className="route-weather-body" aria-busy={query.isFetching}>
        <Overview
          answer={data}
          visitor={'token' in source}
          topic={topic}
          onTopic={chooseTopic}
          enabled={enabled}
          alerts={
            <AlertsList
              quiet={compact}
              warnings={data.rating.warnings}
              picked={pickedKey}
              at={atKeys}
              onPick={(w, key) => {
                pickAlert(w, key)
                setPickedRuns(w.runs)
              }}
              onMark={setHoverRuns}
            />
          }
        />
        <TopicPanel topic={topic} panel={panel}>
          <TrackCharts answer={data} topic={topic} notes={notes} hovered={hovered} onHover={setHovered} />
          {topic === 'tide' ? <HarbourTides tides={data.harbourTides} from={shortEndName(track.start)} to={track.ended ? shortEndName(track.end) : t('dash.underway')} /> : null}
          {compact ? null : (
            <TopicTable
              rows={markers.map((i) => ({ i, row: tableRow(data.timeline[i]!), next: data.timeline[i + 1] && tableRow(data.timeline[i + 1]!) }))}
              topic={topic}
              label={t('trackWeather.tableTitle')}
              onPick={setHovered}
            />
          )}
        </TopicPanel>
        <p className="weather-source muted">
          {data.sources
            .filter((s) => s !== 'simulated')
            .map((s, i) => (
              <span key={s}>
                {i > 0 ? ' · ' : null}
                <WeatherCredit source={s} />
              </span>
            ))}
          {topic === 'current' && data.sources.includes('open-meteo') ? <> · <CurrentCredit /></> : null}
        </p>
      </div>
    </section>
  )
}

const tableRow = (s: TrackWeatherSample) => ({ ts: s.ts, along: s.along, course: courseOf(s), weather: s.weather })

/** The level, the alerts and the tiles (a route's overview without its passage block). */
function Overview({
  answer,
  visitor,
  topic,
  onTopic,
  enabled,
  alerts,
}: {
  answer: TrackWeatherAnswer
  /** On a share page: without the Sail index (owner's decision 2026-12-23), the level stays. */
  visitor: boolean
  topic: Topic
  onTopic: (t: Topic) => void
  enabled: (t: Topic) => boolean
  alerts: ReactNode
}) {
  const summary = useMemo(() => topicSummary(answer.timeline.map((s) => s.weather), answer.harbourTides, answer.arrive), [answer])
  return (
    <div className="route-passage-overview">
      <RatingBadge rating={answer.rating} sailIndex={visitor ? null : answer.sailIndex} />
      {alerts}
      <TopicTiles summary={summary} topic={topic} onTopic={onTopic} enabled={enabled} label={t('trackWeather.extremes')} />
    </div>
  )
}

/** The topic's charts over exactly the track's time (no hours around it: a track is in the past). */
function TrackCharts({
  answer,
  topic,
  notes,
  hovered,
  onHover,
}: {
  answer: TrackWeatherAnswer
  topic: Topic
  notes: ReturnType<typeof useTopicPanel>['notes']
  hovered: number | null
  onHover: (i: number | null) => void
}) {
  const [depart, arrive] = [Date.parse(answer.depart) / 1000, Math.max(Date.parse(answer.arrive), Date.parse(answer.depart) + 60_000) / 1000]
  const decorate = useMemo(() => routeDecoration(answer, notes, false), [answer, notes])
  return (
    <PassageCharts
      timeline={answer.timeline}
      range={[depart, arrive]}
      active={[depart, arrive]}
      decorate={decorate}
      topic={topic}
      hovered={hovered}
      onHover={onHover}
      hint={t('trackWeather.chartHint')}
      courseAt={(_, i) => courseOf(answer.timeline[i]!)}
      syncKey="track-weather"
    />
  )
}
