import { useEffect, useMemo } from 'react'
import type { Destination, DestinationWeather as Answer, PlannedRoute } from '../api/schema.gen.ts'
import { ApiError } from '../api/client.ts'
import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { sliceLine } from '../map/geometry.ts'
import { LevelButton } from '../weather/WeatherOverview.tsx'
import { NO_PASSAGE_MAP, type PassageMap } from '../weather/passage.ts'
import { PassageLoading } from '../weather/PassageLoading.tsx'
import { PassageDetails, PassageOverview, usePassageView, type PassageLine } from '../weather/PassageView.tsx'
import { useDestinationWeather } from './queries.ts'

/** The part of the route still to sail, in the direction sailed: from where the answer starts. */
export function lineAhead(route: Pick<PlannedRoute, 'geometry' | 'distance'>, from: number, reverse: boolean): PassageLine {
  const line = route.geometry.coordinates
  const length = Math.max(0, route.distance - from)
  return {
    line: reverse ? sliceLine(line, route.distance, 0, length).reverse() : sliceLine(line, route.distance, from, route.distance),
    length,
    reverse: false,
    ahead: true,
  }
}

/** The destination may have changed while the answer was under way: another route's says nothing about this one. */
const answerFor = (a: Answer | undefined, d: Destination): Answer | undefined => (a?.routeId === d.routeId && a.reverse === d.reverse ? a : undefined)

/** How demanding the way ahead to this destination is; null while not known. */
export const destinationLevel = (a: Answer | undefined, d: Destination): number | null => answerFor(a, d)?.rating.level ?? null

/** The way ahead's level beside the ETA, on every tab (0.28); nothing until it is known. */
export function AheadLevel({ boatId, destination, onShow }: { boatId: string; destination: Destination; onShow: () => void }) {
  const data = answerFor(useDestinationWeather(boatId, destination).data, destination)
  return data ? <LevelButton level={data.rating.level} what={t('aheadWeather.title')} onShow={onShow} /> : null
}

/**
 * The weather on the way still ahead (0.28, owner's decisions 2026-12-19): the dashboard's *Ahead* in the Passage tab,
 * rated and drawn like a route's weather, from the boat's last position at its own speed (the planning speed while
 * that is unknown or below 1 kn). Its level colours the dashed way ahead on the map. Owner and crew only; not for
 * navigation.
 */
export function DestinationWeather({
  boatId,
  route,
  destination,
  onMap,
}: {
  boatId: string
  route: PlannedRoute
  destination: Destination
  onMap: (m: PassageMap) => void
}) {
  const query = useDestinationWeather(boatId, destination)
  const data = answerFor(query.data, destination)
  const path = useMemo(() => lineAhead(route, data?.from ?? 0, destination.reverse), [route, data?.from, destination.reverse])
  const view = usePassageView({ data, path, onMap })
  // the map's level line, markers and boat go when the tab does
  useEffect(() => () => onMap(NO_PASSAGE_MAP), [onMap])

  if (!data) {
    const gone = query.error instanceof ApiError && (query.error.code === 'not_underway' || query.error.code === 'no_destination')
    return gone ? (
      <p className="tab-empty muted">{t('aheadWeather.none')}</p>
    ) : query.isError ? (
      <WeatherUnavailable error={query.error} onRetry={() => void query.refetch()} retrying={query.isFetching} />
    ) : (
      <PassageLoading text={t('aheadWeather.loading')} />
    )
  }
  return (
    <section className="route-weather ahead-weather" aria-label={t('aheadWeather.title')}>
      <div className="route-weather-body" aria-busy={query.isFetching}>
        {/* only when it is not the boat's own speed; no arrival: the ETA stands above the tabs, and two could differ by
            minutes (owner's decisions 2026-12-23) */}
        {data.ownSpeed ? null : <p className="ahead-weather-from muted">{t('aheadWeather.planningSpeed', { speed: formatSpeed(data.speed) })}</p>}
        <PassageOverview answer={data} view={view} compact />
        <PassageDetails answer={data} view={view} from={t('aheadWeather.here')} to={shortEndName(destination.reverse ? route.start : route.end)} hint={t('aheadWeather.chartHint')} compact />
      </div>
    </section>
  )
}
