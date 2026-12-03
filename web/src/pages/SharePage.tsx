import { useEffect, useMemo, type ReactNode } from 'react'
import { Link, useParams } from 'react-router'
import { isApiError } from '../api/client.ts'
import type { MultiLineString, SharedView, Track } from '../api/schema.gen.ts'
import { Icon } from '../components/Icon.tsx'
import { ThemeToggle } from '../components/ThemeToggle.tsx'
import { ConditionsRow, Instruments, STATUS_LABEL, Tiles, WeatherCard } from '../dashboard/DashboardPage.tsx'
import { endName, firstValue, PATHS } from '../dashboard/values.ts'
import { formatDate, formatDateRange, formatDateTime, formatTime } from '../format/time.ts'
import { formatDistance, formatDuration, formatSpeed } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { useNow } from '../live/useLiveDashboard.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { useSharedView } from '../shares/useSharedView.ts'
import { TrackTabs } from '../tracks/TrackPage.tsx'
import { Loading } from './misc.tsx'

/**
 * Public page behind a share link (no login): a trip or a single track on a map with its numbers;
 * while it is live also where the boat is now, its instruments and the weather. The server only
 * sends what the link may show (the shared time window, never battery values).
 */
export function SharePage() {
  const { token = '' } = useParams()
  const view = useSharedView(token)
  return (
    <ShareShell>
      {view.isPending ? (
        <Loading />
      ) : view.isError ? (
        <ShareError error={view.error} onRetry={() => void view.refetch()} />
      ) : (
        <Shared token={token} v={view.data} offline={view.live === 'offline'} />
      )}
    </ShareShell>
  )
}

/** Frame of the public pages: brand and the light/dark switch, no navigation, no account. */
export function ShareShell({ children }: { children: ReactNode }) {
  return (
    <div className="shell share-shell">
      <header className="topbar">
        <div className="brand">
          <img src="/favicon.svg" alt="" width={28} height={28} />
          <span>{t('app.name')}</span>
        </div>
        <div className="topbar-end">
          <ThemeToggle />
        </div>
      </header>
      <main id="main" className="content" tabIndex={-1}>
        {children}
      </main>
    </div>
  )
}

export function ShareError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const gone = isApiError(error, 404)
  return (
    <section className="page">
      <div className="card empty" role="alert">
        <h1>{gone ? t('shared.gone') : t('error.title')}</h1>
        <p className="muted">{gone ? t('shared.goneText') : isApiError(error) ? error.message : t('error.offline')}</p>
        {gone ? null : (
          <p className="actions">
            <button type="button" className="button-primary" onClick={onRetry}>
              {t('error.retry')}
            </button>
          </p>
        )}
      </div>
    </section>
  )
}

/** "Kiel → Laboe"; while under way "Kiel → under way". */
export const trackRoute = (track: Track) => `${endName(track.start)} → ${track.ended ? endName(track.end) : t('dash.underway')}`

function Shared({ token, v, offline }: { token: string; v: SharedView; offline: boolean }) {
  const now = useNow()
  // finished tracks and the one under way, oldest first
  const all = useMemo(() => (v.track ? [...v.tracks, v.track] : v.tracks), [v.tracks, v.track])
  const first = all[0]
  const last = all[all.length - 1]
  const single = v.kind === 'track' ? (last ?? null) : null
  const title = v.trip ? v.trip.title : single ? trackRoute(single) : t('share.title')
  const boatName = v.boat.name ?? t('shared.aBoat')

  useEffect(() => {
    const before = document.title
    document.title = `${title} · ${boatName}`
    return () => {
      document.title = before
    }
  }, [title, boatName])

  const lines = useMemo<MultiLineString | null>(
    () => (all.length ? { type: 'MultiLineString', coordinates: all.map((tr) => tr.geometry.coordinates) } : null),
    [all],
  )
  const position = v.live ? (v.latest?.position ?? null) : null
  const direction = firstValue(v.latest ?? undefined, PATHS.headingTrue, PATHS.cog, PATHS.headingMagnetic)
  const weather = v.weather.length ? v.weather[v.weather.length - 1]! : null
  const values = { latest: v.latest, weather: v.live ? weather : null, track: v.track }

  return (
    <div className="dash track-page share-page">
      <header className="dash-header">
        <div className="dash-title">
          <p className="share-boat muted">
            <Icon name="boat" size={16} /> {boatName}
          </p>
          <h1>{title}</h1>
          <p className="dash-status">
            {v.live && v.status ? (
              <span className={`status-pill status-${v.status.state}`}>
                <span className="status-dot" aria-hidden="true" />
                {t(STATUS_LABEL[v.status.state])}
              </span>
            ) : null}
            <span className="muted">
              {v.trip ? formatDateRange(v.trip.start, v.trip.end) : single ? formatDate(single.start.ts) : null}
            </span>
            {v.trip?.state === 'planned' ? <span className="badge">{t('trips.plannedBadge')}</span> : null}
          </p>
        </div>
        <span role="status">
          {v.live ? (
            offline ? (
              <span className="live-badge live-offline" title={t('live.offline.hint')}>
                <span className="live-dot" aria-hidden="true" />
                {t('live.offline')}
              </span>
            ) : (
              <span className="badge-live">{t('shared.live')}</span>
            )
          ) : null}
        </span>
      </header>

      {all.length || position ? (
        <div className="dash-map">
          <BoatMap
            track={lines}
            start={first?.start.position ?? null}
            end={!v.live && last?.ended ? last.end.position : null}
            boat={position ? { position, direction } : null}
            fitKey={String(all.length)}
            defaultStyle="standard"
          />
        </div>
      ) : null}

      <div className="dash-panel">
        <div className="tab-panel track-panel">
          {v.live && v.latest ? (
            <>
              {v.status?.state === 'offline' ? (
                <p className="dash-note">
                  <Icon name="clock" size={16} />
                  {t('dash.valuesFrom', { time: formatDateTime(v.latest.ts) })}
                </p>
              ) : null}
              <ConditionsRow d={values} />
              <Instruments d={values} />
              <Tiles d={values} />
            </>
          ) : null}

          <section className="track-summary" aria-label={t('track.summary')}>
            {single ? (
              <div className="track-stats">
                <Stat label={t('dash.duration')} text={formatDuration(single.durationSeconds)} />
                <Stat label={t('dash.distance')} text={formatDistance(single.distance)} />
                <Stat label={t('dash.avgSpeed')} text={formatSpeed(single.avgSpeed)} />
                <Stat label={t('track.maxSpeed')} text={formatSpeed(single.maxSpeed)} />
              </div>
            ) : (
              <div className="track-stats share-trip-stats">
                <Stat label={t('dash.distance')} text={formatDistance(v.summary.distance)} />
                <Stat label={t('trip.tracks')} text={String(v.summary.trackCount)} />
                <Stat label={t('trips.underwayTime')} text={formatDuration(v.summary.underwaySeconds)} />
              </div>
            )}
          </section>

          {v.trip?.description ? (
            <section className="trip-description" aria-label={t('trip.description')}>
              <p>{v.trip.description}</p>
            </section>
          ) : null}

          {v.trip ? (
            <section className="trip-tracks" aria-labelledby="share-tracks-title">
              <h2 className="section-label" id="share-tracks-title">
                {tn('count.tracks', all.length)}
              </h2>
              {all.length ? (
                <ol>
                  {[...all].reverse().map((track) => {
                    // newest first, as on the owner's trip page; finished tracks open when the link allows it
                    const row = (
                      <>
                        <span className="trip-track-route">{trackRoute(track)}</span>
                        <span className="muted trip-track-when">
                          {formatDate(track.start.ts)}, {formatTime(track.start.ts)}
                        </span>
                        <span className="trip-track-numbers">
                          {formatDistance(track.distance)} · {formatDuration(track.durationSeconds)}
                        </span>
                      </>
                    )
                    return (
                      <li key={track.id}>
                        {v.trackDetails && track.ended ? (
                          <Link to={`/share/${encodeURIComponent(token)}/tracks/${encodeURIComponent(track.id)}`}>{row}</Link>
                        ) : (
                          <div className="trip-track">{row}</div>
                        )}
                      </li>
                    )
                  })}
                </ol>
              ) : (
                <p className="muted">{v.trip.state === 'planned' ? t('trip.noTracksYet') : t('trip.noTracks')}</p>
              )}
            </section>
          ) : null}

          {single && v.trackDetails ? (
            <TrackTabs source={{ token, trackId: single.id }} track={{ ...single, weather: v.weather }} />
          ) : v.live && weather ? (
            <WeatherCard weather={weather} now={now} />
          ) : null}

          <p className="share-foot muted">
            {v.expiresAt ? t('shared.until', { when: formatDateTime(v.expiresAt) }) : t('shared.byTellwind')}
          </p>
        </div>
      </div>
    </div>
  )
}

function Stat({ label, text }: { label: string; text: string }) {
  return (
    <div className="stat">
      <span className="stat-value">{text}</span>
      <span className="stat-label">{label}</span>
    </div>
  )
}
