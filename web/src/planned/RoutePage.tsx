import { useState } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router'
import type { BoatWithStatus, PlaceInput, PlannedRoute } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { Tabs } from '../components/Tabs.tsx'
import { formatDate } from '../format/time.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { homeFor } from '../map/PointWeather.tsx'
import { ErrorMessage, errorText, Loading, showError } from '../pages/misc.tsx'
import { EndRow } from '../tracks/TrackOverview.tsx'
import { backFrom } from '../tracks/TrackPage.tsx'
import { SetAsDestination } from './Destination.tsx'
import { RouteHistory } from './RouteHistory.tsx'
import { RouteWeather, type RouteWeatherMap } from './RouteWeather.tsx'
import { useDeleteRoute, useRoute, useUpdateRoute } from './queries.ts'
import { routeTitle } from './text.ts'

type RouteTab = 'weather' | 'history'

/**
 * One planned route: map, distance, both ends (editable), where it came from, then tabs (owner's decisions: both
 * together were too much for one page; fixed names, the count inside; History first and open) History / Weather
 * (`?tab=weather`), delete.
 */
export function RoutePage() {
  const boat = useOutletContext<BoatWithStatus>()
  const [weatherMap, setWeatherMap] = useState<RouteWeatherMap>({ marks: null, expected: null, levels: null, badges: null })
  const { routeId = '' } = useParams()
  const back = backFrom(useLocation().state)
  const query = useRoute(boat.id, routeId)
  const update = useUpdateRoute(boat.id, routeId)
  const route = query.data
  const [params, setParams] = useSearchParams()
  const tab: RouteTab = params.get('tab') === 'weather' ? 'weather' : 'history'
  usePageTitle(route ? routeTitle(route) : t('nav.routes'), boatName(boat))
  if (query.isPending) return <Loading />
  if (showError(query) || !route) return <ErrorMessage error={query.error} onRetry={() => void query.refetch()} />
  const base = `/boats/${encodeURIComponent(boat.id)}/routes`
  const saveEnd = (which: 'startPlace' | 'endPlace') => (place: PlaceInput | null) => update.mutateAsync({ [which]: place })

  return (
    <div className="dash track-page route-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={back?.to ?? base}>
            <Icon name="back" size={16} />
            {back?.label ?? t('nav.routes')}
          </Link>
          <h1>{routeTitle(route)}</h1>
          <p className="muted track-date">{formatDistance(route.distance)}</p>
        </div>
      </header>
      <div className="dash-map">
        <BoatMap
          key={route.id}
          track={route.geometry}
          start={route.start.position}
          end={route.end.position}
          startHome={route.start.home}
          endHome={route.end.home}
          fitKey={`${route.id}-${route.updatedAt}`}
          pick={{ boatId: boat.id, ...homeFor(boat) }}
          marks={tab === 'weather' ? weatherMap.marks : null}
          expected={tab === 'weather' ? weatherMap.expected : null}
          levels={tab === 'weather' ? weatherMap.levels : null}
          badges={tab === 'weather' ? weatherMap.badges : null}
        />
      </div>
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          <section className="track-places" aria-label={t('track.places')}>
            <ol className="track-ends">
              <EndRow kind="start" end={route.start} onSave={saveEnd('startPlace')} />
              <EndRow kind="end" end={route.end} onSave={saveEnd('endPlace')} />
            </ol>
          </section>
          <section className="route-about" aria-label={t('route.about')}>
            <dl className="settings-facts">
              {route.creator ? (
                <>
                  <dt>{t('route.creator')}</dt>
                  <dd>{route.creator}</dd>
                </>
              ) : null}
              <dt>{t('route.added')}</dt>
              <dd>{formatDate(route.createdAt)}</dd>
              {formatDate(route.updatedAt) !== formatDate(route.createdAt) ? (
                <>
                  <dt>{t('route.updated')}</dt>
                  <dd>{formatDate(route.updatedAt)}</dd>
                </>
              ) : null}
            </dl>
          </section>
          <Tabs
            tabs={[
              { key: 'history', label: t('tabs.history'), content: () => <RouteHistory boatId={boat.id} route={route} /> },
              { key: 'weather', label: t('tabs.weather'), content: () => <RouteWeather boat={boat} route={route} onMap={setWeatherMap} /> },
            ]}
            selected={tab}
            onSelect={(next: RouteTab) => setParams(next === 'history' ? {} : { tab: next }, { replace: true })}
            label={t('tabs.label')}
            className="track-tabs"
          />
        </div>
        <section className="track-actions" aria-label={t('route.actions')}>
          <SetAsDestination boatId={boat.id} routeId={route.id} />
          <DeleteRoute boatId={boat.id} route={route} base={base} />
        </section>
      </div>
    </div>
  )
}

function DeleteRoute({ boatId, route, base }: { boatId: string; route: PlannedRoute; base: string }) {
  const [confirming, setConfirming] = useState(false)
  const remove = useDeleteRoute(boatId)
  const navigate = useNavigate()
  const close = () => {
    setConfirming(false)
    remove.reset()
  }
  return (
    <>
      <button type="button" className="button-danger button-icon" onClick={() => setConfirming(true)} aria-label={t('route.delete')} title={t('route.delete')}>
        <Icon name="trash" size={18} />
      </button>
      {confirming ? (
        <Dialog
          title={t('route.deleteTitle')}
          onClose={close}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={close}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="button-danger"
                disabled={remove.isPending}
                onClick={() => remove.mutate(route.id, { onSuccess: () => void navigate(base, { replace: true }) })}
              >
                {t('route.delete')}
              </button>
            </>
          }
        >
          <p>{t('route.deleteText', { route: routeTitle(route) })}</p>
          {remove.error ? (
            <p className="form-error" role="alert">
              {errorText(remove.error)}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  )
}
