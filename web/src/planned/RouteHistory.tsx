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
import { LevelBadge } from '../weather/WeatherOverview.tsx'

/**
 * What the route takes, under "Sailed N times" in its History tab (0.17, owner's wish: the header showed it without
 * saying where it came from): "takes about" after one sailing, "usually about" (the median) from two on, with the
 * shortest and longest written out. The Weather tab has its own, at the planning speed.
 */
function RouteDuration({ expected }: { expected: { medianSeconds: number; minSeconds: number; maxSeconds: number; count: number } }) {
  const duration = formatDuration(expected.medianSeconds)
  if (expected.count < 2) return <p className="muted route-duration">{t('route.takes', { duration })}</p>
  return (
    <p className="muted route-duration">
      {t('route.usually', { duration })}{' '}
      ({t('route.range', { min: formatDuration(expected.minSeconds), max: formatDuration(expected.maxSeconds) })})
    </p>
  )
}

/** The route's history (release 0.15): every track from one of its ends to the other, either way, also from before the route was added, newest first. */
export function RouteHistory({ boatId, route }: { boatId: string; route: PlannedRoute }) {
  const history = useRouteHistory(boatId, route.id)
  if (!history.data) return null // quietly: the route page is complete without it
  const { sailings } = history.data
  const base = `/boats/${encodeURIComponent(boatId)}`
  const back: BackState = { back: { to: `${base}/routes/${encodeURIComponent(route.id)}`, label: routeTitle(route) } }
  return (
    <section className="trip-tracks route-history" aria-label={t('route.history')}>
      {sailings.length ? <h2 className="section-label">{tn('route.sailed', sailings.length)}</h2> : null}
      {history.data.expected ? <RouteDuration expected={history.data.expected} /> : null}
      {sailings.length ? (
        <ol>
          {sailings.map(({ track }) => (
            <li key={track.id}>
              <Link to={`${base}/tracks/${encodeURIComponent(track.id)}`} state={back}>
                <span className="trip-track-route">
                  {trackRoute(track)}
                  <CountryFlags codes={trackCountries(track)} />
                  <LevelBadge level={track.level} />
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
