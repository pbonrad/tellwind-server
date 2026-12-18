import { useHarbourPins } from '../map/OnTheWay.tsx'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useParams } from 'react-router'
import { api, isApiError } from '../api/client.ts'
import { Icon } from '../components/Icon.tsx'
import { formatDateTimeRange } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { useSharedView } from '../shares/useSharedView.ts'
import { passageMapProps, TrackTabs } from '../tracks/TrackPage.tsx'
import { NO_PASSAGE_MAP, type PassageMap } from '../weather/passage.ts'
import { TrackDescription } from '../tracks/TrackDescription.tsx'
import { TrackEnds, TrackOverview } from '../tracks/TrackOverview.tsx'
import { Loading, showError } from './misc.tsx'
import { usePageTitle } from '../app/title.ts'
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
  const [passageMap, setPassageMap] = useState<PassageMap>(NO_PASSAGE_MAP)
  const title = track.data ? trackRoute(track.data) : ''
  usePageTitle(title, view.data?.boat.name)
  // the pins open the harbour there (0.23)
  const pins = useHarbourPins(track.data?.start ?? null, track.data?.ended ? track.data.end : null)

  if (track.isPending) {
    return (
      <ShareShell>
        <Loading />
      </ShareShell>
    )
  }
  if (showError(track) || track.data === undefined) {
    return (
      <ShareShell units={false}>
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
            <p className="dash-status track-date">
              <span className="muted">
                {view.data?.boat.name ? `${view.data.boat.name} · ` : ''}
                {formatDateTimeRange(tr.start.ts, tr.end.ts)}
              </span>
            </p>
          </div>
        </header>
        <div className="dash-map">
          <BoatMap
            key={tr.id}
            track={tr.geometry}
            start={tr.start.position}
            end={tr.ended ? tr.end.position : null}
            startHome={tr.start.home}
            endHome={tr.end.home}
            motoring={passageMap.levels?.length ? null : tr.motoring}
            fitKey={tr.id}
            defaultStyle="standard"
            {...passageMapProps(passageMap)}
            seamarks
            way={pins}
          />
        </div>
        <div className="dash-panel">
          <div className="tab-panel track-panel">
            <TrackOverview track={tr} />
            <TrackEnds track={tr} underway={false} />
            <TrackDescription track={tr} />
            <TrackTabs source={{ token, trackId: tr.id }} track={tr} onMap={setPassageMap} />
          </div>
        </div>
      </div>
    </ShareShell>
  )
}

