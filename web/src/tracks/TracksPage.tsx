import { useEffect, useId, useRef, useState } from 'react'
import { SailedShare } from './EngineSplit.tsx'
import { usePageTitle } from '../app/title.ts'
import { boatName, isOwner } from '../app/boats.ts'
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { Boat, Track } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { shortEndName, trackCountries, trackRoute } from '../dashboard/values.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { formatDistance, formatDuration, formatSpeed, formatWindSpeed, measure } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { ErrorMessage, ListSkeleton, showError } from '../pages/misc.tsx'
import { CountryFlags } from '../stats/flags.tsx'
import { ExportMenu } from './ExportMenu.tsx'
import { useMergeTracks, useMonthTracks, useTrackMonths, useTrackSearch } from './queries.ts'
import { TrackThumb } from './TrackThumb.tsx'
import { LevelBadge, SailIndexBadge } from '../weather/WeatherOverview.tsx'

/** "4.0–8.0 kn" (one value when the wind didn't change). */
export function windRange(w: { min: number; max: number }): string {
  const min = measure('windSpeed', w.min)
  const max = measure('windSpeed', w.max)
  return min.value === max.value ? `${max.value} ${max.unit}` : `${min.value}–${max.value} ${max.unit}`
}

/** "June" (in the browser's locale). */
const monthName = (month: number) => new Intl.DateTimeFormat(undefined, { month: 'long' }).format(new Date(2000, month - 1, 1))

/** "June 2026" for a month (in the browser's locale). */
const monthTitle = (year: number, month: number) =>
  new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1))

/**
 * All tracks of the boat by month, newest first. A month's tracks load when the month comes into
 * view. "Select" turns the cards into checkboxes: merge consecutive tracks, or export several.
 */
/**
 * The Tracks page's head stays under the top bar while the list scrolls (so "Select" is always at
 * hand); its height goes to `--tracks-head` on the page, where the month headings and the selection
 * bar stack below it.
 */
function pinnedHead(head: HTMLDivElement | null) {
  const page = head?.parentElement
  if (!head || !page || typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(() => page.style.setProperty('--tracks-head', `${head.offsetHeight}px`))
  observer.observe(head)
  return () => observer.disconnect()
}

export function TracksPage() {
  const boat = useOutletContext<Boat>()
  usePageTitle(t('nav.tracks'), boatName(boat))
  const months = useTrackMonths(boat.id)
  const [selecting, setSelecting] = useState(false)
  const [selected, setSelected] = useState<Track[]>([])
  const merge = useMergeTracks(boat.id)
  const [merging, setMerging] = useState(false)
  const navigate = useNavigate()
  // the search lives in the URL (?q=), so coming back from a track shows the same results
  const [params, setParams] = useSearchParams()
  const [typed, setTyped] = useState(params.get('q') ?? '')
  const q = useDebounced(typed.trim(), 300)
  useEffect(() => {
    if ((params.get('q') ?? '') === q) return
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (q) next.set('q', q)
      else next.delete('q')
      return next
    }, { replace: true })
  }, [q, params, setParams])
  const searching = q.length >= 2
  // year and month filter (?year=2026&month=6), from the months that have tracks
  const all = months.data ?? []
  const years = [...new Set(all.map((m) => m.year))]
  const year = years.find((y) => String(y) === params.get('year'))
  const monthsOfYear = all.filter((m) => m.year === year).map((m) => m.month).sort((a, b) => a - b)
  const month = monthsOfYear.find((m) => String(m) === params.get('month'))
  const setFilter = (y: number | undefined, m: number | undefined) =>
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (y === undefined) next.delete('year')
      else next.set('year', String(y))
      if (y === undefined || m === undefined) next.delete('month')
      else next.set('month', String(m))
      return next
    }, { replace: true })
  const inFilter = (y: number, m: number) => (year === undefined || y === year) && (month === undefined || m === month)
  const shown = all.filter((m) => inFilter(m.year, m.month))

  const toggle = (track: Track) =>
    setSelected((s) => (s.some((x) => x.id === track.id) ? s.filter((x) => x.id !== track.id) : [...s, track]))
  const stopSelecting = () => {
    setSelecting(false)
    setSelected([])
    merge.reset()
  }
  // oldest first, as the server merges and exports them
  const ordered = [...selected].sort((a, b) => a.start.ts.localeCompare(b.start.ts))
  const ids = ordered.map((x) => x.id)
  const closeMerge = () => {
    setMerging(false)
    merge.reset()
  }

  if (months.isPending) return <ListSkeleton title={t('nav.tracks')} />
  if (showError(months) || months.data === undefined) return <ErrorMessage error={months.error} onRetry={() => void months.refetch()} />

  return (
    <section className="page tracks-page">
      <div className="page-head tracks-head" ref={pinnedHead}>
        <h1>{t('nav.tracks')}</h1>
        {months.data.length && !selecting && isOwner(boat) ? (
          <Link className="button-secondary tracks-import" to={`/boats/${encodeURIComponent(boat.id)}/imports`} title={t('tracks.import')}>
            <Icon name="imports" size={18} />
            <span className="button-label">{t('tracks.import')}</span>
          </Link>
        ) : null}
        {months.data.length && !selecting ? <ExportMenu boatId={boat.id} all label={t('tracks.exportAll')} /> : null}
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
            disabled={selected.length < 2}
            onClick={() => setMerging(true)}
          >
            <Icon name="merge" size={18} />
            {t('tracks.merge')}
          </button>
          <ExportMenu boatId={boat.id} trackIds={ids} disabled={!selected.length} />
          <p className="selection-hint muted">{t('tracks.selectHint')}</p>
        </div>
      ) : null}
      {merging ? (
        <Dialog
          title={t('tracks.mergeTitle')}
          onClose={closeMerge}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={closeMerge}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="button-primary"
                disabled={merge.isPending}
                onClick={() =>
                  merge.mutate(ids, {
                    onSuccess: (track) => {
                      setMerging(false)
                      stopSelecting()
                      void navigate(`/boats/${encodeURIComponent(boat.id)}/tracks/${encodeURIComponent(track.id)}`)
                    },
                  })
                }
              >
                {t('tracks.merge')}
              </button>
            </>
          }
        >
          <ul className="dialog-names">
            {ordered.map((track) => (
              <li key={track.id}>
                <strong>{trackRoute(track)}</strong>
                <span className="muted">
                  {formatDate(track.start.ts)}, {formatTime(track.start.ts)} · {formatDistance(track.distance)}
                </span>
              </li>
            ))}
          </ul>
          <p>{t('tracks.mergeText')}</p>
          {merge.error ? (
            <p className="form-error" role="alert">
              {isApiError(merge.error, 409) ? t('tracks.mergeNotConsecutive') : t('tracks.mergeFailed', { message: merge.error.message })}
            </p>
          ) : null}
        </Dialog>
      ) : null}

      {months.data.length ? (
        <div className="tracks-filters">
          <SearchField value={typed} onChange={setTyped} />
          <select
            aria-label={t('tracks.filterYear')}
            value={year ?? ''}
            onChange={(e) => {
              const y = e.target.value ? Number(e.target.value) : undefined
              // keep the month when the new year has tracks in it too
              setFilter(y, all.some((m) => m.year === y && m.month === month) ? month : undefined)
            }}
          >
            <option value="">{t('tracks.allYears')}</option>
            {years.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>
          <select
            aria-label={t('tracks.filterMonth')}
            value={month ?? ''}
            disabled={year === undefined}
            onChange={(e) => setFilter(year, e.target.value ? Number(e.target.value) : undefined)}
          >
            <option value="">{t('tracks.allMonths')}</option>
            {monthsOfYear.map((m) => (
              <option key={m} value={m}>
                {monthName(m)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {typed.trim() || year !== undefined ? (
        // what is filtered, and the way back to everything (its own line: the fields keep their size)
        <p className="tracks-active">
          <span className="muted">
            {t('tracks.filtered', {
              what: [typed.trim() ? `“${typed.trim()}”` : '', year === undefined ? '' : month === undefined ? String(year) : monthTitle(year, month)]
                .filter(Boolean)
                .join(', '),
            })}
          </span>
          <button
            type="button"
            className="button-quiet tracks-reset"
            onClick={() => {
              setTyped('')
              setFilter(undefined, undefined)
            }}
          >
            <Icon name="close" size={16} />
            {t('tracks.showAll')}
          </button>
        </p>
      ) : null}

      {searching ? (
        <SearchResults boatId={boat.id} q={q} inFilter={inFilter} selecting={selecting} selected={selected} onToggle={toggle} />
      ) : !months.data.length ? (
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
        shown.map((m, i) => (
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

/** `value`, once it has not changed for `ms`. */
export function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return debounced
}

/** The search field above a list of cards (tracks, planned routes); Escape clears it. */
export function SearchField({
  value,
  onChange,
  label = t('tracks.search'),
  placeholder = t('tracks.searchPlaceholder'),
}: {
  value: string
  onChange: (v: string) => void
  label?: string
  placeholder?: string
}) {
  const id = useId()
  return (
    <div className="tracks-search" role="search">
      <label htmlFor={id} className="visually-hidden">
        {label}
      </label>
      <Icon name="search" size={18} />
      <input
        id={id}
        type="search"
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && value) {
            e.preventDefault()
            onChange('')
          }
        }}
      />
    </div>
  )
}

/** The tracks matching the search, newest first, as one list. */
function SearchResults(props: {
  boatId: string
  q: string
  /** The year/month filter (the month a track started in, in the browser's time zone, as the months list). */
  inFilter: (year: number, month: number) => boolean
  selecting: boolean
  selected: Track[]
  onToggle: (t: Track) => void
}) {
  const result = useTrackSearch(props.boatId, props.q)
  if (result.isError) return <ErrorMessage error={result.error} onRetry={() => void result.refetch()} />
  const tracks = result.data?.filter((x) => {
    const d = new Date(x.start.ts)
    return props.inFilter(d.getFullYear(), d.getMonth() + 1)
  })
  return (
    <section className={result.isPlaceholderData ? 'month search-results updating' : 'month search-results'} aria-label={t('tracks.searchResults')}>
      <h2 className="month-head" aria-live="polite">
        <span>{tracks ? (tracks.length ? tn('tracks.found', tracks.length, { q: props.q }) : t('tracks.notFound', { q: props.q })) : t('tracks.searching')}</span>
        {tracks?.length ? (
          <span className="month-stats muted">{formatDistance(tracks.reduce((s, x) => s + x.distance, 0))}</span>
        ) : null}
      </h2>
      {tracks?.length ? (
        <ul className="track-list">
          {tracks.map((track) => (
            <li key={track.id}>
              <TrackCard boatId={props.boatId} track={track} selecting={props.selecting} selected={props.selected.some((s) => s.id === track.id)} onToggle={props.onToggle} />
            </li>
          ))}
        </ul>
      ) : tracks ? (
        <p className="muted">{t('tracks.notFoundHint')}</p>
      ) : (
        <div className="month-placeholder" />
      )}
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
          <span>{shortEndName(track.start)}</span>
          <span className="track-arrow" aria-hidden="true">
            →
          </span>
          {track.ended ? <span>{shortEndName(track.end)}</span> : <span className="badge-live">{t('tracks.current')}</span>}
          <CountryFlags codes={trackCountries(track)} />
          <LevelBadge level={track.level} />
          {track.sailIndex ? <SailIndexBadge value={track.sailIndex} /> : null}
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
          <SailedShare engine={track.engine} />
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
