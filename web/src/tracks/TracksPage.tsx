import { useEffect, useRef, useState } from 'react'
import { usePageTitle } from '../app/title.ts'
import { boatName, isOwner } from '../app/boats.ts'
import { Link, useNavigate, useOutletContext } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { Boat, Track } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { endName } from '../dashboard/values.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { formatDistance, formatDuration, formatSpeed, formatWindSpeed, measure } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { ErrorMessage, ListSkeleton, showError } from '../pages/misc.tsx'
import { ExportMenu } from './ExportMenu.tsx'
import { useMergeTracks, useMonthTracks, useTrackMonths } from './queries.ts'
import { TrackThumb } from './TrackThumb.tsx'

/** "4.0–8.0 kn" (one value when the wind didn't change). */
export function windRange(w: { min: number; max: number }): string {
  const min = measure('windSpeed', w.min)
  const max = measure('windSpeed', w.max)
  return min.value === max.value ? `${max.value} ${max.unit}` : `${min.value}–${max.value} ${max.unit}`
}

/** "June 2026" for a month (in the browser's locale). */
const monthTitle = (year: number, month: number) =>
  new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1))

/**
 * All tracks of the boat by month, newest first. A month's tracks load when the month comes into
 * view. "Select" turns the cards into checkboxes: merge consecutive tracks, or export several.
 */
export function TracksPage() {
  const boat = useOutletContext<Boat>()
  usePageTitle(t('nav.tracks'), boatName(boat))
  const months = useTrackMonths(boat.id)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Track[]>([])
  const merge = useMergeTracks(boat.id)
  const navigate = useNavigate()

  const toggle = (track: Track) =>
    setSelected((s) => (s.some((x) => x.id === track.id) ? s.filter((x) => x.id !== track.id) : [...s, track]))
  const stopSelecting = () => {
    setSelecting(false)
    setSelected([])
    merge.reset()
  }
  // oldest first, as the server merges and exports them
  const ids = [...selected].sort((a, b) => a.start.ts.localeCompare(b.start.ts)).map((x) => x.id)

  if (months.isPending) return <ListSkeleton title={t('nav.tracks')} />
  if (showError(months) || months.data === undefined) return <ErrorMessage error={months.error} onRetry={() => void months.refetch()} />

  return (
    <section className="page tracks-page">
      <div className="page-head">
        <h1>{t('nav.tracks')}</h1>
        {months.data.length && !selecting && isOwner(boat) ? (
          <Link className="button-quiet tracks-import" to={`/boats/${encodeURIComponent(boat.id)}/imports`}>
            <Icon name="imports" size={18} />
            {t('tracks.import')}
          </Link>
        ) : null}
        {months.data.length ? (
          selecting ? (
            <button type="button" className="button-quiet" onClick={stopSelecting}>
              {t('tracks.done')}
            </button>
          ) : (
            <button type="button" className="button-secondary" onClick={() => setSelecting(true)}>
              <Icon name="check" size={18} />
              {t('tracks.select')}
            </button>
          )
        ) : null}
      </div>

      {selecting ? (
        <div className="selection-bar" role="region" aria-label={t('tracks.selection')}>
          <span className="selection-count">{tn('tracks.selected', selected.length)}</span>
          <button
            type="button"
            className="button-primary"
            disabled={selected.length < 2 || merge.isPending}
            onClick={() =>
              merge.mutate(ids, {
                onSuccess: (track) => {
                  stopSelecting()
                  void navigate(`/boats/${encodeURIComponent(boat.id)}/tracks/${encodeURIComponent(track.id)}`)
                },
              })
            }
          >
            <Icon name="merge" size={18} />
            {t('tracks.merge')}
          </button>
          <ExportMenu boatId={boat.id} trackIds={ids} disabled={!selected.length} />
          <p className="selection-hint muted">{t('tracks.selectHint')}</p>
          {merge.error ? (
            <p className="form-error" role="alert">
              {isApiError(merge.error, 409) ? t('tracks.mergeNotConsecutive') : t('tracks.mergeFailed', { message: merge.error.message })}
            </p>
          ) : null}
        </div>
      ) : null}

      {!months.data.length ? (
        <div className="card empty">
          <h2>{t('tracks.none')}</h2>
          <p className="muted">{t('tracks.noneText')}</p>
          {isOwner(boat) ? (
            <p>
              <Link to={`/boats/${encodeURIComponent(boat.id)}/imports`}>{t('tracks.importOlder')}</Link>
            </p>
          ) : null}
        </div>
      ) : (
        months.data.map((m, i) => (
          <MonthSection
            key={`${m.year}-${m.month}`}
            boatId={boat.id}
            year={m.year}
            month={m.month}
            count={m.count}
            distance={m.distance}
            eager={i < 2}
            selecting={selecting}
            selected={selected}
            onToggle={toggle}
          />
        ))
      )}
      {months.data.length ? <MapCredits /> : null}
    </section>
  )
}

function MonthSection(props: {
  boatId: string
  year: number
  month: number
  count: number
  distance: number
  eager: boolean
  selecting: boolean
  selected: Track[]
  onToggle: (t: Track) => void
}) {
  const { boatId, year, month, count, distance, eager } = props
  const ref = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(eager)
  useEffect(() => {
    if (visible || !ref.current || typeof IntersectionObserver === 'undefined') {
      if (typeof IntersectionObserver === 'undefined') setVisible(true)
      return
    }
    const o = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setVisible(true), { rootMargin: '400px' })
    o.observe(ref.current)
    return () => o.disconnect()
  }, [visible])
  const tracks = useMonthTracks(boatId, year, month, visible)
  const title = monthTitle(year, month)

  return (
    <section className="month" ref={ref} aria-label={title}>
      <h2 className="month-head">
        <span>{title}</span>
        <span className="month-stats muted">
          {tn('count.tracks', count)} · {formatDistance(distance)}
        </span>
      </h2>
      {tracks.isError ? (
        <ErrorMessage error={tracks.error} onRetry={() => void tracks.refetch()} />
      ) : !tracks.data ? (
        <div className="month-placeholder" style={{ blockSize: `${Math.min(count, 6) * 114}px` }} />
      ) : (
        <ul className="track-list">
          {tracks.data.map((track) => (
            <li key={track.id}>
              <TrackCard boatId={boatId} track={track} selecting={props.selecting} selected={props.selected.some((s) => s.id === track.id)} onToggle={props.onToggle} />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function TrackCard({
  boatId,
  track,
  selecting,
  selected,
  onToggle,
}: {
  boatId: string
  track: Track
  selecting: boolean
  selected: boolean
  onToggle: (t: Track) => void
}) {
  const sameDay = formatDate(track.start.ts) === formatDate(track.end.ts)
  const content = (
    <>
      <TrackThumb trackId={track.id} geometry={track.geometry} ended={track.ended} />
      <div className="track-card-main">
        <p className="track-route">
          <span>{endName(track.start)}</span>
          <span className="track-arrow" aria-hidden="true">
            →
          </span>
          {track.ended ? <span>{endName(track.end)}</span> : <span className="badge-live">{t('tracks.current')}</span>}
        </p>
        <p className="track-when muted">
          {formatDate(track.start.ts)}, {formatTime(track.start.ts)} – {sameDay ? formatTime(track.end.ts) : `${formatDate(track.end.ts)}, ${formatTime(track.end.ts)}`}
        </p>
        <p className="track-numbers">
          <span>{formatDistance(track.distance)}</span>
          <span>{formatDuration(track.durationSeconds)}</span>
          <span>
            {formatSpeed(track.avgSpeed)} <span className="muted">{t('tracks.avg')}</span>
          </span>
          {track.trueWind ? (
            <span title={t('tracks.twsHint')}>
              <span className="muted">{t('tracks.tws')}</span> {windRange(track.trueWind)}
            </span>
          ) : null}
          {track.trueWind?.gust != null && formatWindSpeed(track.trueWind.gust) !== formatWindSpeed(track.trueWind.max) ? (
            <span title={t('tracks.gustsHint')}>
              <span className="muted">{t('tracks.gusts')}</span> {formatWindSpeed(track.trueWind.gust)}
            </span>
          ) : null}
        </p>
      </div>
    </>
  )
  if (selecting) {
    return (
      <label className={selected ? 'track-card selectable selected' : 'track-card selectable'}>
        <input type="checkbox" checked={selected} onChange={() => onToggle(track)} />
        {content}
      </label>
    )
  }
  // a track still under way is followed live on the dashboard; finished ones open their details
  const boat = `/boats/${encodeURIComponent(boatId)}`
  return (
    <Link className="track-card" to={track.ended ? `${boat}/tracks/${encodeURIComponent(track.id)}` : boat}>
      {content}
      <Icon name="chevron" size={18} />
    </Link>
  )
}

/** Credits for the map thumbnails, once under a list of cards. */
export function MapCredits() {
  return (
    <p className="map-credits muted">
      {t('tracks.mapCredits')}{' '}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
        © OpenStreetMap
      </a>
      {', '}
      <a href="https://openfreemap.org" target="_blank" rel="noopener">
        OpenFreeMap
      </a>
      {', '}
      <a href="https://openmaptiles.org" target="_blank" rel="noopener">
        OpenMapTiles
      </a>
    </p>
  )
}
