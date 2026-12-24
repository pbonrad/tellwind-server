import { useEffect, useId, useRef, useState } from 'react'
import { Icon } from '../components/Icon.tsx'
import { Tabs } from '../components/Tabs.tsx'
import { downloadText, polarFile, polarFileName, type PolarFormat } from './polarFile.ts'
import { PolarChart, PolarTable } from './PolarChart.tsx'
import { EngineSplit } from '../tracks/EngineSplit.tsx'
import { Link, useLocation, useOutletContext, useSearchParams } from 'react-router'
import type { Boat, Polar, Stats, StatsTrack } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { formatDate } from '../format/time.ts'
import { formatDistance, formatDuration, formatLocale, formatSpeed, formatWindSpeed } from '../format/units.ts'
import { t, tn, type MessageKey } from '../i18n/index.ts'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { DistanceChart, type ChartPeriod } from './DistanceChart.tsx'
import { countryName, Flag } from './flags.tsx'
import { usePolar, useStats } from './queries.ts'
import { StatsMap } from './StatsMap.tsx'

type View = 'overview' | 'polar'

/** Overview (a year or all years) or the polar diagram (always all data): `?view=polar`, linkable. */
function useView(): [View, (view: View) => void] {
  const [params, setParams] = useSearchParams()
  const view: View = params.get('view') === 'polar' ? 'polar' : 'overview'
  return [
    view,
    (v) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p)
          if (v === 'polar') next.set('view', 'polar')
          else next.delete('view')
          return next
        },
        { replace: true },
      ),
  ]
}

/** `?year=2025`, `?year=all`; without it the current year. Keeps `?view`. */
function useYear(): [number | null, (year: number | null) => void] {
  const [params, setParams] = useSearchParams()
  const raw = params.get('year')
  const year = raw === 'all' ? null : raw && /^\d{4}$/.test(raw) ? Number(raw) : new Date().getFullYear()
  return [
    year,
    (y) =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p)
          if (y === new Date().getFullYear()) next.delete('year')
          else next.set('year', y === null ? 'all' : String(y))
          return next
        },
        { replace: true },
      ),
  ]
}

/**
 * Statistics of a year (the current one first) or all years: totals, a map of the places visited
 * (tracks optional), records linking to their tracks, countries with flags, distance per month.
 */
export function StatsPage() {
  const boat = useOutletContext<Boat>()
  usePageTitle(t('nav.stats'), boatName(boat))
  const [year, setYear] = useYear()
  const [view, setView] = useView()
  const stats = useStats(boat.id, year)
  const selectId = useId()

  if (stats.isPending) return <Loading />
  if (showError(stats) || stats.data === undefined) return <ErrorMessage error={stats.error} onRetry={() => void stats.refetch()} />
  const s = stats.data

  if (!s.years.length) {
    return (
      <section className="page stats-page">
        <div className="page-head">
          <h1>{t('nav.stats')}</h1>
        </div>
        <div className="card empty">
          <h2>{t('stats.none')}</h2>
          <p className="muted">{t('stats.noneText')}</p>
        </div>
      </section>
    )
  }

  const thisYear = new Date().getFullYear()
  const years = [...new Set([thisYear, ...s.years])].sort((a, b) => b - a)
  const base = `/boats/${encodeURIComponent(boat.id)}/tracks`

  return (
    <section className={`page stats-page${stats.isPlaceholderData && view === 'overview' ? ' is-updating' : ''}`}>
      <div className="page-head">
        <h1>{t('nav.stats')}</h1>
        {/* the polar is always made from all data, so the year only applies to the overview; its room stays, or the tabs moved */}
          <div className="stats-year" style={view === 'overview' ? undefined : { visibility: 'hidden' }}>
            <label htmlFor={selectId}>{t('stats.year')}</label>
            <select id={selectId} value={year ?? 'all'} onChange={(e) => setYear(e.target.value === 'all' ? null : Number(e.target.value))}>
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
              <option value="all">{t('stats.allYears')}</option>
            </select>
          </div>
      </div>

      <Tabs
        className="page-tabs"
        label={t('stats.views')}
        selected={view}
        onSelect={setView}
        tabs={[
          { key: 'overview', label: t('stats.overview'), content: () => <Overview s={s} year={year} boat={boat} base={base} /> },
          { key: 'polar', label: t('polar.title'), content: () => <PolarView boat={boat} /> },
        ]}
      />
    </section>
  )
}

/** The year's (or all years') numbers: totals, places, records, countries, months. */
function Overview({ s, year, boat, base }: { s: Stats; year: number | null; boat: Boat; base: string }) {
  return (
    <>

      <div className="card stats-totals">
        <Total label={t('stats.distance')} value={formatDistance(s.totals.distance)} />
        <Total label={t('stats.underway')} value={formatDuration(s.totals.underwaySeconds)} />
        <Total label={t('stats.daysLabel')} value={String(s.totals.days)} />
        <Total label={t('stats.tracks')} value={String(s.totals.tracks)} />
        {s.totals.engine ? (
          <div className="stats-engine">
            <EngineSplit engine={s.totals.engine} />
          </div>
        ) : null}
      </div>

      {s.totals.tracks === 0 ? (
        <p className="card muted stats-empty-year">{t('stats.emptyYear', { year: String(year ?? '') })}</p>
      ) : (
        <>
          <PlacesCard stats={s} fitKey={`${boat.id}-${year ?? 'all'}`} />
          <div className="stats-columns">
            <RecordsCard records={s.records} base={base} />
            <CountriesCard countries={s.countries} />
          </div>
          <PeriodsCard stats={s} />
        </>
      )}
    </>
  )
}

function Total({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </div>
  )
}

function PlacesCard({ stats, fitKey }: { stats: Stats; fitKey: string }) {
  // tracks on for a year, off for all years (many lines); the choice holds until the year changes
  const [choice, setChoice] = useState<{ key: string; on: boolean } | null>(null)
  const showLines = choice?.key === fitKey ? choice.on : stats.year !== null
  const headingId = useId()
  return (
    <section className="card stats-places" aria-labelledby={headingId}>
      <div className="stats-card-head">
        <h2 id={headingId}>{t('stats.places')}</h2>
        <span className="muted">{tn('stats.placeCount', stats.places.length)}</span>
        <label className="checkbox stats-lines-toggle">
          <input type="checkbox" checked={showLines} onChange={(e) => setChoice({ key: fitKey, on: e.target.checked })} />
          {t('stats.showTracks')}
        </label>
      </div>
      <div className="stats-map-frame">
        <StatsMap places={stats.places} lines={stats.lines} showLines={showLines} fitKey={fitKey} />
      </div>
    </section>
  )
}

/** "Kiel → Marstal", "Round trip from Kiel". */
export function statsRoute(track: StatsTrack): string {
  const a = track.startPlace?.name
  const b = track.endPlace?.name
  if (a && a === b) return t('trips.roundTrip', { place: a })
  return `${a ?? '…'} → ${b ?? '…'}`
}

function RecordsCard({ records, base }: { records: Stats['records']; base: string }) {
  const headingId = useId()
  const location = useLocation()
  // the track's back link returns here, to the year that was shown
  const back: BackState = { back: { to: location.pathname + location.search, label: t('nav.stats') } }
  const rows: Array<{ label: MessageKey; value: string; detail?: string; track: StatsTrack } | null> = [
    records.topSpeed ? { label: 'stats.topSpeed', value: formatSpeed(records.topSpeed.value), track: records.topSpeed.track } : null,
    records.strongestWind ? { label: 'stats.strongestWind', value: formatWindSpeed(records.strongestWind.value), track: records.strongestWind.track } : null,
    records.strongestGust ? { label: 'stats.strongestGust', value: formatWindSpeed(records.strongestGust.value), track: records.strongestGust.track } : null,
    records.longestDistance
      ? {
          label: 'stats.longestDistance',
          value: formatDistance(records.longestDistance.distance),
          detail: formatDuration(records.longestDistance.durationSeconds),
          track: records.longestDistance,
        }
      : null,
  ]
  return (
    <section className="card stats-records" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('stats.records')}</h2>
      <dl>
        {rows.map((r) =>
          r ? (
            <div key={r.label} className="stats-record">
              <dt>{t(r.label)}</dt>
              <dd>
                <span className="stats-record-value">
                  {r.value}
                  {r.detail ? <span className="muted"> · {r.detail}</span> : null}
                </span>
                <Link to={`${base}/${encodeURIComponent(r.track.id)}`} state={back}>
                  {statsRoute(r.track)}
                  <span className="muted"> · {formatDate(r.track.start)}</span>
                </Link>
              </dd>
            </div>
          ) : null,
        )}
      </dl>
    </section>
  )
}

function CountriesCard({ countries }: { countries: Stats['countries'] }) {
  const headingId = useId()
  const named = countries.map((c) => ({ ...c, name: countryName(c.code) }))
  return (
    <section className="card stats-countries" aria-labelledby={headingId}>
      <div className="stats-card-head">
        <h2 id={headingId}>{t('stats.countries')}</h2>
        <span className="stats-count">{countries.length}</span>
      </div>
      {named.length ? (
        <ul className="stats-country-list">
          {named.map((c) => (
            <li key={c.code}>
              <Flag code={c.code} />
              <span className="stats-country-name">{c.name}</span>
              <span className="muted">{tn('count.tracks', c.tracks)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t('stats.noCountries')}</p>
      )}
      <p className="muted stats-note">{t('stats.countriesNote')}</p>
    </section>
  )
}

/** A year's twelve months, or every year from the first to the last; empty ones included in the chart. */
function chartPeriods(s: Stats): ChartPeriod[] {
  const short = new Intl.DateTimeFormat(formatLocale(), { month: 'short' })
  const long = new Intl.DateTimeFormat(formatLocale(), { month: 'long', year: 'numeric' })
  const find = (year: number, month: number | null) => s.periods.find((p) => p.year === year && p.month === month)
  const zero = { distance: 0, tracks: 0, days: 0, underwaySeconds: 0 }
  if (s.year !== null) {
    return Array.from({ length: 12 }, (_, i) => {
      const date = new Date(s.year!, i, 1)
      const p = find(s.year!, i + 1) ?? zero
      return { key: String(i + 1), label: short.format(date), title: long.format(date), ...pick(p) }
    })
  }
  const first = s.periods[0]?.year ?? new Date().getFullYear()
  const last = s.periods[s.periods.length - 1]?.year ?? first
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const year = first + i
    return { key: String(year), label: String(year), title: String(year), ...pick(find(year, null) ?? zero) }
  })
}
const pick = (p: { distance: number; tracks: number; days: number; underwaySeconds: number }) => ({
  distance: p.distance,
  tracks: p.tracks,
  days: p.days,
  underwaySeconds: p.underwaySeconds,
})

function PeriodsCard({ stats }: { stats: Stats }) {
  const headingId = useId()
  const byYear = stats.year === null
  const periods = chartPeriods(stats)
  const rows = periods.filter((p) => p.tracks > 0)
  return (
    <section className="card stats-periods" aria-labelledby={headingId}>
      <h2 id={headingId}>{byYear ? t('stats.byYear') : t('stats.byMonth')}</h2>
      <DistanceChart periods={periods} title={byYear ? t('stats.distancePerYear') : t('stats.distancePerMonth')} />
      <div className="table-scroll">
        <table className="stats-table">
          <thead>
            <tr>
              <th scope="col">{byYear ? t('stats.year') : t('stats.month')}</th>
              <th scope="col">{t('stats.distance')}</th>
              <th scope="col">{t('stats.underway')}</th>
              <th scope="col">{t('stats.daysLabel')}</th>
              <th scope="col">{t('stats.tracks')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.key}>
                <th scope="row">{p.title}</th>
                <td>{formatDistance(p.distance)}</td>
                <td>{formatDuration(p.underwaySeconds)}</td>
                <td>{p.days}</td>
                <td>{p.tracks}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">{t('stats.total')}</th>
              <td>{formatDistance(stats.totals.distance)}</td>
              <td>{formatDuration(stats.totals.underwaySeconds)}</td>
              <td>{stats.totals.days}</td>
              <td>{stats.totals.tracks}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  )
}

/**
 * The polar diagram from all of the boat's sailing (its own tab, loaded only when opened): only
 * with engine detection (owner's decision), and only from steady sailed intervals with wind data
 * (server: stats/polar.ts).
 */
function PolarView({ boat }: { boat: Boat & { role?: string } }) {
  const polar = usePolar(boat.id)
  const p = polar.data
  return (
    // the tab names it, so no heading of its own
    <section className="card stats-polar" aria-label={t('polar.title')}>
      {polar.isPending ? (
        <Loading />
      ) : !p ? (
        <p className="muted">{t('polar.failed')}</p>
      ) : !p.engineDetection ? (
        <p className="muted">
          {t('polar.needsEngine')} {boat.role === 'owner' ? <Link to="/settings?tab=instruments">{t('polar.toSettings')}</Link> : t('polar.ownerSetting')}
        </p>
      ) : p.curves.length === 0 ? (
        <p className="muted">{t('polar.empty')}</p>
      ) : (
        <>
          <div className="polar-head">
            <p className="muted polar-about">
              {tn('polar.basedOn', p.intervals)}
              {p.first && p.last ? ` · ${formatYears(p.first, p.last)}` : ''} ·{' '}
              {t(p.speedSource === 'sog' ? 'polar.overGround' : 'polar.throughWater')}
            </p>
            <PolarDownload polar={p} boat={boatName(boat)} />
          </div>
          <PolarChart polar={p} />
          <details className="polar-details">
            <summary>{t('polar.showTable')}</summary>
            <PolarTable curves={p.curves} />
          </details>
          <p className="muted polar-note">{t('polar.note')}</p>
        </>
      )}
    </section>
  )
}

/** "Download" button like the track pages' Export, the formats in a dropdown; files made in the browser. */
function PolarDownload({ polar, boat }: { polar: Polar; boat: string }) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  const save = (format: PolarFormat) => {
    downloadText(polarFile(polar, format), polarFileName(boat, format), format === 'csv' ? 'text/csv' : 'text/plain')
    setOpen(false)
  }
  return (
    <div className="menu polar-download" ref={root}>
      <button type="button" className="button-secondary" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
        <Icon name="download" size={18} />
        <span>{t('polar.download')}</span>
      </button>
      {open ? (
        <div className="menu-popover" id={id} role="group" aria-label={t('polar.download')}>
          <button type="button" onClick={() => save('pol')}>
            <span className="menu-option">{t('polar.pol')}</span>
            <span className="menu-hint">{t('polar.polHint')}</span>
          </button>
          <button type="button" onClick={() => save('csv')}>
            <span className="menu-option">{t('polar.csv')}</span>
            <span className="menu-hint">{t('polar.csvHint')}</span>
          </button>
        </div>
      ) : null}
    </div>
  )
}

/** "2024–2026", or one year. */
function formatYears(first: string, last: string): string {
  const a = new Date(first).getFullYear()
  const b = new Date(last).getFullYear()
  return a === b ? String(a) : `${a}–${b}`
}
