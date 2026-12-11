import { Link } from 'react-router'
import type { PlannedRoute } from '../api/schema.gen.ts'
import { trackCountries, trackRoute } from '../dashboard/values.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { formatDuration, formatSpeed } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { CountryFlags } from '../stats/flags.tsx'
import { SailedShare } from '../tracks/EngineSplit.tsx'
import type { BackState } from '../tracks/TrackPage.tsx'
import { useRouteHistory } from './queries.ts'
import { routeTitle } from './text.ts'

/**
 * The route's history (release 0.15): every track from one of its ends to the other, either way, also from
 * before the route was added, newest first; above them what a sailing usually takes (the median).
 */
export function RouteHistory({ boatId, route }: { boatId: string; route: PlannedRoute }) {
  const history = useRouteHistory(boatId, route.id)
  if (!history.data) return null // quietly: the route page is complete without it
  const { sailings, expected } = history.data
  const base = `/boats/${encodeURIComponent(boatId)}`
  const back: BackState = { back: { to: `${base}/routes/${encodeURIComponent(route.id)}`, label: routeTitle(route) } }
  return (
    <section className="trip-tracks route-history" aria-labelledby="route-history-title">
      <h2 className="section-label" id="route-history-title">
        {sailings.length ? tn('route.sailed', sailings.length) : t('route.history')}
      </h2>
      {/* one sailing: "takes about"; from two on "usually about", with the shortest and longest */}
      {expected ? (
        <p className="route-expected">
          <strong>{t(expected.count > 1 ? 'route.usually' : 'route.takes', { duration: formatDuration(expected.medianSeconds) })}</strong>
          {expected.count > 1 ? (
            <span className="muted">{t('route.range', { min: formatDuration(expected.minSeconds), max: formatDuration(expected.maxSeconds) })}</span>
          ) : null}
        </p>
      ) : null}
      {sailings.length ? (
        <ol>
          {sailings.map(({ track }) => (
            <li key={track.id}>
              <Link to={`${base}/tracks/${encodeURIComponent(track.id)}`} state={back}>
                <span className="trip-track-route">
                  {trackRoute(track)}
                  <CountryFlags codes={trackCountries(track)} />
                </span>
                <span className="muted trip-track-when">
                  {formatDate(track.start.ts)}, {formatTime(track.start.ts)}
                </span>
                <span className="trip-track-numbers">
                  {formatDuration(track.durationSeconds)} · {formatSpeed(track.avgSpeed)}
                  {track.engine ? <SailedShare engine={track.engine} separator /> : null}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <p className="muted">{t('route.notSailed')}</p>
      )}
    </section>
  )
}
