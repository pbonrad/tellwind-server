import { useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api/client.ts'
import type { Position, Series, TrackDetail } from '../api/schema.gen.ts'
import { hasValues, toChartData, type ChartData } from '../charts/series.ts'
import { holdScroll } from '../components/holdScroll.ts'
import { PATHS } from '../dashboard/values.ts'
import { formatDateTime } from '../format/time.ts'
import { currentUnitsKey, format, toDisplay } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import type { MapBadge } from '../map/BoatMap.tsx'
import { bearingBetween, distanceBetween, nearestAlong } from '../map/geometry.ts'
import { boatBadge } from '../weather/badges.ts'
import type { PassageMap } from '../weather/passage.ts'
import { markerSamples } from '../weather/timeline.ts'
import { TOPIC_CHART_HEIGHT, weatherFormatX } from '../weather/WeatherCharts.tsx'
import { boatAtIndex, Chart, heelOf, heelSeries, SPEED, type SeriesSource } from './BoatCharts.tsx'

/** The Boat tab's topics (0.20, owner's decision): how fast and how far over, one at a time like the weather's. */
export type BoatTopic = 'speed' | 'heel'
const BOAT_TOPICS: BoatTopic[] = ['speed', 'heel']
const PATH_LIST = [PATHS.sog, PATHS.stw, PATHS.roll]
/** Under this (m/s, 1 kn) the boat is not under way: left out of the average heel (in harbour it sits upright). */
const UNDER_WAY = 1852 / 3600

/** The tiles' values over the track: average and top SOG, average STW; average heel under way and the most. SI. */
export function boatSummary(series: Partial<Pick<Series, 'values' | 'max' | 'min'>>, track: Pick<TrackDetail, 'avgSpeed' | 'maxSpeed'>) {
  const nums = (xs: Array<number | null> | undefined) => (xs ?? []).filter((x): x is number => x !== null && Number.isFinite(x))
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null)
  const sog = series.values?.[PATHS.sog] ?? []
  const roll = series.values?.[PATHS.roll] ?? []
  const heel = roll.flatMap((r, i) => (r !== null && (sog[i] ?? 0) >= UNDER_WAY ? [Math.abs(r)] : []))
  const extremes = [...nums(series.max?.[PATHS.roll]), ...nums(series.min?.[PATHS.roll])].map(Math.abs)
  return {
    speed: hasValues(series.values?.[PATHS.sog]) ? { avg: track.avgSpeed, top: track.maxSpeed, stw: mean(nums(series.values?.[PATHS.stw])) } : null,
    heel: heel.length || extremes.length ? { avg: mean(heel), max: extremes.length ? Math.max(...extremes) : mean(heel) } : null,
  }
}

/**
 * Where each series sample lies along the track (m): the steps between the samples' fixes summed, scaled to the
 * track's distance (the samples skip the wiggles between them). Never from the line's nearest point, which a track
 * passing a place twice would get wrong. Null without a fix.
 */
export function alongSamples(positions: Array<number[] | null>, distance: number): Array<number | null> {
  let sum = 0
  let last: number[] | null = null
  const raw = positions.map((p) => {
    if (!p || p.length < 2) return null
    if (last) sum += distanceBetween(last[0]!, last[1]!, p[0]!, p[1]!)
    last = p
    return sum
  })
  return raw.map((d) => (d === null ? null : sum > 0 ? (d / sum) * distance : 0))
}

/** The sample with the distance nearest `along` (m), null without any. */
function sampleNear(alongs: Array<number | null>, along: number): number | null {
  let best: number | null = null
  alongs.forEach((d, i) => {
    if (d !== null && (best === null || Math.abs(d - along) < Math.abs(alongs[best]! - along))) best = i
  })
  return best
}

/**
 * A track's Boat tab (release 0.20, owner's decisions 2026-12-18, in place of History): two tiles, Speed and Heel, that
 * choose the one chart below, linked to the map both ways (the chart's crosshair moves the outlined boat; pointing at
 * the track's line shows that moment); markers every 2 hours with the chosen value, as the weather's.
 */
export function TrackBoat({
  source,
  track,
  onMap,
}: {
  source: SeriesSource
  track: Pick<TrackDetail, 'id' | 'start' | 'end' | 'ended' | 'geometry' | 'distance' | 'avgSpeed' | 'maxSpeed'>
  onMap: (m: PassageMap) => void
}) {
  const from = new Date(Math.floor(Date.parse(track.start.ts) / 60_000) * 60_000).toISOString()
  const to = new Date(Math.ceil((Date.parse(track.end.ts) + 1000) / 60_000) * 60_000).toISOString()
  const paths = PATH_LIST.join(',')
  const key = 'boatId' in source ? ['series', source.boatId, `boat-${track.id}`, from, to] : ['shared', source.token, `boat-${source.trackId}`, from, to]
  const query = useQuery({
    queryKey: key,
    queryFn: ({ signal }) =>
      'boatId' in source
        ? api('getSeries', { params: { boatId: source.boatId }, query: { from, to, paths, maxPoints: 300 }, signal })
        : api('getSharedSeries', { params: { token: source.token, trackId: source.trackId }, query: { paths, maxPoints: 300 }, signal }),
    // a track under way grows: the charts stay until the new ones are in (the same track only)
    placeholderData: (last, query) => (query?.queryKey.slice(0, 3).join() === key.slice(0, 3).join() ? last : undefined),
    staleTime: 30_000,
  })
  const series = query.data
  const unitsKey = currentUnitsKey()
  const data = useMemo(
    (): ChartData | undefined =>
      series ? heelOf(toChartData(series, PATH_LIST, (v, path) => (path === PATHS.roll ? (v * 180) / Math.PI : toDisplay('speed', v)))) : undefined,
    [series, unitsKey], // eslint-disable-line react-hooks/exhaustive-deps
  )
  const summary = useMemo(() => (series ? boatSummary(series, track) : null), [series, track])
  const [chosen, setChosen] = useState<BoatTopic>('speed')
  const content = useRef<HTMLDivElement>(null)
  const enabled = (k: BoatTopic) => !!summary?.[k]
  const topic: BoatTopic = !summary || enabled(chosen) ? chosen : (BOAT_TOPICS.find(enabled) ?? 'speed')
  const [hovered, setHovered] = useState<number | null>(null)
  const alongs = useMemo(() => (series ? alongSamples(series.positions ?? [], track.distance) : []), [series, track.distance])

  // the chosen value at a sample, SI, for the badges
  const valueAt = useCallback(
    (i: number) => (series ? (topic === 'speed' ? (series.values?.[PATHS.sog]?.[i] ?? null) : (series.values?.[PATHS.roll]?.[i] ?? null)) : null),
    [series, topic],
  )
  const markers = useMemo((): MapBadge[] | null => {
    if (!series) return null
    const timeline = series.ts.map((ts) => ({ ts, phase: 'passage' as const }))
    return markerSamples({ depart: track.start.ts, arrive: track.end.ts, timeline }).flatMap((i) => {
      const at = series.positions?.[i]
      const badge = boatBadge(topic, valueAt(i))
      if (!at || at.length < 2 || !badge) return []
      const [lat, lon] = [at[0]!, at[1]!]
      const next = (series.positions ?? []).slice(i + 1).find((p) => p && (p[0] !== lat || p[1] !== lon))
      return [{ position: { latitude: lat, longitude: lon }, direction: next ? bearingBetween(lat, lon, next[0]!, next[1]!) : null, ts: series.ts[i]!, along: alongs[i] ?? null, badge }]
    })
  }, [series, topic, valueAt, alongs, track.start.ts, track.end.ts])
  const boat = data && hovered !== null ? boatAtIndex(data, hovered) : null
  const badge = hovered !== null ? boatBadge(topic, valueAt(hovered)) : null
  // the moment's time and distance under its badge, as on the markers (2026-12-19, owner's wish)
  const at = hovered !== null ? series?.ts[hovered] : undefined
  const moment = at ? { ts: at, along: alongs[hovered!] ?? null, firstTs: track.start.ts } : null
  const expected = boat ? { position: boat.position, direction: boat.direction, badge, when: moment } : null
  // the mouse on the track's line: that moment, the pass nearest the one shown where the track crosses itself
  const hoverFrom = useRef({ alongs, line: track.geometry.coordinates, distance: track.distance, along: hovered === null ? null : (alongs[hovered] ?? null) })
  hoverFrom.current = { alongs, line: track.geometry.coordinates, distance: track.distance, along: hovered === null ? null : (alongs[hovered] ?? null) }
  const onHover = useCallback((p: (Position & { reach?: number }) | null) => {
    const { alongs, line, distance, along } = hoverFrom.current
    if (!p) return setHovered(null)
    setHovered(sampleNear(alongs, nearestAlong(line, distance, p.longitude, p.latitude, p.reach ?? 0, along)))
  }, [])
  useEffect(
    () => {
      onMap({ expected, levels: null, marked: null, badges: markers, onHover })
    },
    [markers, expected?.position.latitude, expected?.position.longitude, badge?.label, at], // eslint-disable-line react-hooks/exhaustive-deps
  )
  useEffect(() => () => onMap({ expected: null, levels: null, marked: null, badges: null, onHover: null }), []) // eslint-disable-line react-hooks/exhaustive-deps

  const range: [number, number] = [Date.parse(from) / 1000, Date.parse(to) / 1000]
  const formatX = weatherFormatX(range)
  const when = hovered !== null && data?.x[hovered] !== undefined ? formatDateTime(new Date(data.x[hovered]! * 1000)) : null
  const speed = SPEED.filter((s) => hasValues(data?.y[s.key]))
  const heel = heelSeries().filter((s) => hasValues(data?.y[s.key]))
  return (
    <section className="history track-boat" aria-label={t('boatTab.title')}>
      <ul className="weather-tiles topic-tiles boat-tiles" aria-label={t('boatTab.tiles')}>
        {BOAT_TOPICS.map((k) => {
          const text = summary ? tileText(k, summary) : null
          return (
            <li key={k}>
              <button
                type="button"
                className={k === topic ? 'weather-tile topic-tile selected' : 'weather-tile topic-tile'}
                aria-pressed={k === topic}
                disabled={!!summary && !enabled(k)}
                onClick={() => {
                  holdScroll(content.current)
                  setChosen(k)
                }}
              >
                <span className="topic-tile-name">{t(`boatTab.${k}`)}</span>
                <span className="weather-tile-value">{text ? text.value : '—'}</span>
                <span className="weather-tile-sub">{text?.sub ?? ' '}</span>
              </button>
            </li>
          )
        })}
      </ul>
      <p className="history-when muted" aria-live="polite">
        {when ?? (track.ended ? t('history.atEnd') : t('history.latest'))}
      </p>
      <div ref={content}>
        {!data ? (
          <div className="history-placeholder" />
        ) : !speed.length && !heel.length ? (
          <p className="muted history-empty">{t('history.empty')}</p>
        ) : (
          <div className="history-charts">
            {topic === 'speed' && speed.length ? (
              <Chart title={t('history.speed')} series={speed} data={data} index={hovered} whole={track.ended} range={range} formatX={formatX} onHover={setHovered} syncKey="track-boat" height={TOPIC_CHART_HEIGHT} />
            ) : null}
            {topic === 'heel' && heel.length ? (
              <Chart title={t('history.heel')} series={heel} data={data} index={hovered} whole={track.ended} range={range} formatX={formatX} onHover={setHovered} syncKey="track-boat" height={TOPIC_CHART_HEIGHT} />
            ) : null}
          </div>
        )}
      </div>
    </section>
  )
}

/** A tile's value and the line under it, in the user's units. */
function tileText(k: BoatTopic, s: ReturnType<typeof boatSummary>): { value: string; sub: string | null } | null {
  if (k === 'speed') {
    const x = s.speed
    if (!x) return null
    return {
      value: format('speed', x.avg),
      sub: [x.top === null ? null : t('boatTab.top', { value: format('speed', x.top) }), x.stw === null ? null : t('boatTab.stw', { value: format('speed', x.stw) })]
        .filter(Boolean)
        .join(' · '),
    }
  }
  const x = s.heel
  if (!x) return null
  const deg = (r: number | null) => (r === null ? '—' : `${Math.round((r * 180) / Math.PI)}°`)
  return { value: deg(x.avg), sub: t('boatTab.most', { value: deg(x.max) }) }
}
