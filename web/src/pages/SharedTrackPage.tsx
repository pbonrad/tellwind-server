import { useQuery } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, useParams } from 'react-router'
import { api, isApiError } from '../api/client.ts'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { endName } from '../dashboard/values.ts'
import { formatDate, formatDateTime } from '../format/time.ts'
import { formatDistance, formatDuration, formatSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { useSharedView } from '../shares/useSharedView.ts'
import { TrackTabs } from '../tracks/TrackPage.tsx'
import { windRange } from '../tracks/TracksPage.tsx'
import { Loading } from './misc.tsx'
import { ShareError, ShareShell, trackRoute } from './SharePage.tsx'

/**
 * One track of a shared trip, read-only: map, numbers, start and end, speed and wind charts,
 * weather. Only when the link lets visitors open tracks (the server answers 404 otherwise).
 */
export function SharedTrackPage() {
  const { token = '', trackId = '' } = useParams()
  const view = useSharedView(token, { stream: false }) // for the trip's title and the boat's name
  const track = useQuery({
    queryKey: ['shared', token, 'track', trackId],
    queryFn: ({ signal }) => api('getSharedTrack', { params: { token, trackId }, signal }),
    retry: (count, error) => count < 2 && !isApiError(error, 404),
  })
  const title = track.data ? trackRoute(track.data) : ''
  useEffect(() => {
    if (!title) return
    const before = document.title
    document.title = `${title} · ${view.data?.boat.name ?? t('app.name')}`
    return () => {
      document.title = before
    }
  }, [title, view.data?.boat.name])

  if (track.isPending) {
    return (
      <ShareShell>
        <Loading />
      </ShareShell>
    )
  }
  if (track.isError) {
    return (
      <ShareShell>
        <ShareError error={track.error} onRetry={() => void track.refetch()} />
      </ShareShell>
    )
  }
  const tr = track.data
  const back = view.data?.trip?.title ?? t('share.title')

  return (
    <ShareShell>
      <div className="dash track-page share-page">
        <header className="dash-header">
          <div className="dash-title">
            <Link className="back-link" to={`/share/${encodeURIComponent(token)}`}>
              <Icon name="back" size={16} />
              {back}
            </Link>
            <h1>{title}</h1>
            <p className="muted track-date">
              {view.data?.boat.name ? `${view.data.boat.name} · ` : ''}
              {formatDate(tr.start.ts)}
            </p>
          </div>
        </header>
        <div className="dash-map">
          <BoatMap
            key={tr.id}
            track={tr.geometry}
            start={tr.start.position}
            end={tr.ended ? tr.end.position : null}
            fitKey={tr.id}
            defaultStyle="standard"
          />
        </div>
        <div className="dash-panel">
          <div className="tab-panel track-panel">
            <section className="track-summary" aria-label={t('track.summary')}>
              <div className="track-stats">
                <Stat label={t('dash.duration')} text={formatDuration(tr.durationSeconds)} />
                <Stat label={t('dash.distance')} text={formatDistance(tr.distance)} />
                <Stat label={t('dash.avgSpeed')} text={formatSpeed(tr.avgSpeed)} />
                <Stat label={t('track.maxSpeed')} text={formatSpeed(tr.maxSpeed)} />
              </div>
              {tr.trueWind ? (
                <p className="track-wind">
                  <span className="muted">{t('tracks.tws')}</span> {windRange(tr.trueWind)}
                  {tr.trueWind.gust !== null ? (
                    <>
                      {' · '}
                      <span className="muted">{t('track.gustsUpTo')}</span> {formatSpeed(tr.trueWind.gust)}
                    </>
                  ) : null}
                </p>
              ) : null}
            </section>
            <section className="track-summary" aria-label={t('track.places')}>
              <ol className="track-ends">
                <li>
                  <PinIcon kind="start" />
                  <span className="end-name">{endName(tr.start)}</span>
                  <span className="end-time muted">{formatDateTime(tr.start.ts)}</span>
                </li>
                <li>
                  <PinIcon kind="end" />
                  <span className="end-name">{endName(tr.end)}</span>
                  <span className="end-time muted">{formatDateTime(tr.end.ts)}</span>
                </li>
              </ol>
            </section>
            <TrackTabs source={{ token, trackId: tr.id }} track={tr} />
          </div>
        </div>
      </div>
    </ShareShell>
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
