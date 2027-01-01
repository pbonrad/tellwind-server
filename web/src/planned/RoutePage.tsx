import { urlFor } from '../api/client.ts'
import { useMemo, useState, type ComponentProps } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams, useSearchParams } from 'react-router'
import type { BoatWithStatus, PlaceInput, PlannedRoute } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { useSession } from '../app/session.ts'
import { usePageTitle } from '../app/title.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { Tabs } from '../components/Tabs.tsx'
import { formatClock, formatDate, formatWeekdayTime, fromLocalInput } from '../format/time.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { homeFor } from '../map/PointWeather.tsx'
import { ErrorMessage, errorText, Loading, showError } from '../pages/misc.tsx'
import { EndRow } from '../tracks/TrackOverview.tsx'
import { backFrom } from '../tracks/TrackPage.tsx'
import { RouteCourse } from './Course.tsx'
import { DepartureRow } from './DepartureRow.tsx'
import { apartTooLittle, EditorBars, EditorPanel, LeaveGuard, MapWorking, useRouteEditor } from './RouteEditor.tsx'
import { DestinationMenu } from './Destination.tsx'
import { badStretches, OnTheWay, WayDetails, wayMarkers, WayWarning } from '../map/OnTheWay.tsx'
import { useWayOpened } from '../map/WayMarkers.tsx'
import { RouteHistory } from './RouteHistory.tsx'
import { RouteWeather, type RouteWeatherMap } from './RouteWeather.tsx'
import { useDeparture, usePassageChoice, usePassageWater, type PassageChoice } from './passageChoice.ts'
import { passingTimes } from './passingTimes.ts'
import { useCorrectRouteWay, useDeleteRoute, useRoute, useUpdateRoute } from './queries.ts'
import { routeTitle } from './text.ts'
import { AddToTrip } from '../trips/AddToTrip.tsx'
import { useTrips } from '../trips/queries.ts'

type RouteTab = 'weather' | 'way' | 'history'

/** The wind overlay on a route reaches as far as its forecast (7 days, the server's WIND_MAX_HOURS). */
const ROUTE_WIND_HOURS = 168

/**
 * One planned route: map, distance, both ends (editable), where it came from, then tabs (owner's decisions: both
 * together were too much for one page; fixed names, the count inside; Weather first and open since 2026-12-17) Weather /
 * On the way (`?tab=way`, 0.22: bridges and locks, also markers on the map on every tab) / History (`?tab=history`),
 * delete. A fixed bridge lower than the air height: a warning above the tabs, on every tab (owner's decision).
 */
export function RoutePage() {
  const boat = useOutletContext<BoatWithStatus>()
  const [weatherMap, setWeatherMap] = useState<RouteWeatherMap>({ expected: null, levels: null, marked: null, badges: null, onHover: null })
  const { routeId = '' } = useParams()
  const back = backFrom(useLocation().state)
  const query = useRoute(boat.id, routeId)
  const update = useUpdateRoute(boat.id, routeId)
  const correctWay = useCorrectRouteWay(boat.id, routeId)
  const route = query.data
  const [params, setParams] = useSearchParams()
  // `?reverse=1` (the dashboard's next passage, 0.28): the weather for sailing it from its end
  const [startReverse] = useState(params.get('reverse') === '1')
  // `?plan=1&depart=…` ("Plan departure", see `planTo`): the best departures unfolded, that one chosen
  const [startPlan] = useState(() => (params.get('plan') === '1' ? { depart: params.get('depart') } : null))
  const passage = usePassageChoice(startReverse, startPlan)
  const { water, settled } = usePassageWater(boat, route, passage)
  // the depths when the boat passes at the chosen departure (0.36.0)
  const passing = water?.status === 'ready' && route?.onTheWay?.depths?.stretches.length ? water.passing : null
  const way = useMemo(() => {
    const all = route?.onTheWay
    return all?.depths && passing ? { ...all, depths: { ...all.depths, stretches: passing.stretches, tooShallow: passing.tooShallow } } : all
  }, [route, passing])
  const asked = params.get('tab')
  const tab: RouteTab = asked === 'history' ? 'history' : asked === 'way' && way ? 'way' : 'weather'
  // the bridge or lock pointed at in the list, and the one whose pop-up is open
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const { opened, look, setOpened, show } = useWayOpened()
  const markers = useMemo(() => (way && route ? wayMarkers(way, { start: route.start.position, end: route.end.position }, tab !== 'way') : null), [way, route, tab])
  const shoals = useMemo(() => badStretches(way), [way])
  // `?edit=1`: the line is being changed, in place (the map stays)
  const editing = params.get('edit') === '1'
  const editor = useRouteEditor(boat, editing ? (route ?? null) : null, () => setParams({}, { replace: true }), undefined, params.get('again') === '1')
  const canSuggest = useSession().data?.suggestRoutes ?? false
  usePageTitle(route ? (editing ? t('editor.title', { route: routeTitle(route) }) : routeTitle(route)) : t('nav.routes'), boatName(boat))
  if (query.isPending) return <Loading />
  if (showError(query) || !route) return <ErrorMessage error={query.error} onRetry={() => void query.refetch()} />
  const base = `/boats/${encodeURIComponent(boat.id)}/routes`
  const shown = tab === 'weather' && !editor
  // where the passage looked at ends: turned round, that is the route's start
  const destination = passage.reverse ? route.start : route.end
  const onward = t('route.onward', { place: shortEndName(destination) })
  const saveEnd = (which: 'startPlace' | 'endPlace') => (place: PlaceInput | null) => update.mutateAsync({ [which]: place })
  // the depths at the departure, as the water card has them
  const showWater = (id: string) => {
    selectTab('way')
    show(id)
  }
  const selectTab = (next: RouteTab) => setParams(next === 'weather' ? {} : { tab: next }, { replace: true })

  return (
    <div className="dash track-page route-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={back?.to ?? base}>
            <Icon name="back" size={16} />
            {back?.label ?? t('nav.routes')}
          </Link>
          <h1>{editor ? t('editor.title', { route: routeTitle(route) }) : routeTitle(route)}</h1>
          {editor ? null : <RouteFacts route={route} />}
        </div>
      </header>
      <div className="dash-map">
        <BoatMap
          key={route.id}
          track={editor ? null : route.geometry}
          ghost={editor ? route.geometry : null}
          edit={editor?.map ?? null}
          start={editor ? null : route.start.position}
          end={editor ? null : route.end.position}
          startHome={route.start.home}
          endHome={route.end.home}
          fitKey={`${route.id}-${route.updatedAt}`}
          pick={{ boatId: boat.id, ...homeFor(boat) }}
          gauges={{ boatId: boat.id, at: passage.departText ? (fromLocalInput(passage.departText) ?? null) : null }}
          seamarks
          expected={shown ? weatherMap.expected : null}
          levels={shown ? weatherMap.levels : null}
          shoals={editor ? editor.shoals : tab === 'way' ? shoals : null}
          marked={shown ? weatherMap.marked : null}
          look={shown ? (weatherMap.look ?? null) : null}
          badges={shown ? weatherMap.badges : null}
          onLineAt={shown ? (weatherMap.onHover ?? undefined) : undefined}
          // the dashboard's wind overlay, as far as the route's forecast, at the moment shown (0.21)
          wind={{ boatId: boat.id, hours: ROUTE_WIND_HOURS, at: shown ? (weatherMap.at ?? null) : null }}
          way={
            editor ? editor.wayMap : way && markers?.length
              ? { items: markers, quiet: tab === 'weather', highlighted, opened, look, onOpen: setOpened, details: (id) => <WayDetails way={way} id={id} /> }
              : null
          }
        />
        <MapWorking editor={editor} />
      </div>
      {editor ? (
        <>
          <LeaveGuard editor={editor} />
          {editor.map.full ? <EditorBars editor={editor} /> : <EditorPanel editor={editor} />}
        </>
      ) : (
      <div className="dash-panel">
        <div className="tab-panel track-panel">
          <section className="track-places" aria-label={t('track.places')}>
            <ol className="track-ends">
              <EndRow kind="start" end={route.start} onSave={saveEnd('startPlace')} />
              <EndRow kind="end" end={route.end} onSave={saveEnd('endPlace')} />
            </ol>
          </section>
          {route.temporary ? <KeepRoute boatId={boat.id} routeId={route.id} /> : null}
          <RouteCourse boatId={boat.id} routeId={route.id} />
          <WayWarning
            way={way}
            // the Weather tab's card says when there is enough; until it is known whether it does, nothing
            shallows={settled && water?.status !== 'no_tide' && !(water?.status === 'ready' && water.passing)}
            onShow={(id) => {
              selectTab('way')
              setOpened(id)
            }}
          />
          <DepartureRow boat={boat} route={route} passage={passage} />
          <Tabs
            tabs={[
              { key: 'weather' as const, label: t('tabs.weather'), content: () => <RouteWeather boat={boat} route={route} onMap={setWeatherMap} passage={passage} water={water} onShowWay={showWater} startOpen={!!startPlan} /> },
              ...(way
                ? [
                    {
                      key: 'way' as const,
                      label: t('tabs.way'),
                      content: () => (
                        <RouteWay
                          boat={boat}
                          route={route}
                          passage={passage}
                          way={way}
                          passing={!!passing}
                          airHeight={boat.details.airHeight}
                          owner={boat.role === 'owner'}
                          highlighted={highlighted}
                          onHighlight={setHighlighted}
                          onOpen={show}
                          onCorrect={(featureId, change) => correctWay.mutateAsync({ featureId, change })}
                        />
                      ),
                    },
                  ]
                : []),
              { key: 'history' as const, label: t('tabs.history'), content: () => <RouteHistory boatId={boat.id} route={route} /> },
            ]}
            selected={tab}
            onSelect={selectTab}
            label={t('tabs.label')}
            className="track-tabs"
          />
        </div>
        <section className="track-actions" aria-label={t('route.actions')}>
          <div className="route-more-actions">
            <DestinationMenu boatId={boat.id} routeId={route.id} />
            <AddToTrip boatId={boat.id} route={route} />
            <Link className="button-secondary button-icon route-export" to={`${base}/new?from=${encodeURIComponent(route.id)}${passage.reverse ? '&reverse=1' : ''}`} aria-label={onward} title={onward}>
              <Icon name="onward" size={18} />
            </Link>
            <button type="button" className="button-secondary button-icon route-export" onClick={() => setParams({ edit: '1' })} aria-label={t('route.edit')} title={t('route.edit')}>
              <Icon name="pencil" size={18} />
            </button>
            {canSuggest && !apartTooLittle(route.geometry.coordinates, route.through) ? (
              <button type="button" className="button-secondary button-icon route-export" onClick={() => setParams({ edit: '1', again: '1' })} aria-label={t('suggest.again')} title={t('suggest.again')}>
                <Icon name="again" size={18} />
              </button>
            ) : null}
            <a className="button-secondary button-icon route-export" href={urlFor('exportRoute', { params: { boatId: boat.id, routeId: route.id } })} download aria-label={t('route.export')} title={t('route.export')}>
              <Icon name="download" size={18} />
            </a>
            <DeleteRoute boatId={boat.id} route={route} base={base} />
          </div>
        </section>
      </div>
      )}
    </div>
  )
}

/** "On the way" with the times at the departure chosen on the Weather tab (0.37), from the same answer; without one no times. */
function RouteWay({ boat, route, passage, ...list }: { boat: BoatWithStatus; route: PlannedRoute; passage: PassageChoice } & ComponentProps<typeof OnTheWay>) {
  const { data } = useDeparture(boat, route, passage).query
  const times = useMemo(() => {
    if (!data) return {}
    const at = passingTimes(data)
    const depart = new Date(data.depart)
    return {
      timeAt: (distance: number) => {
        const ms = at(distance)
        return ms === null ? null : formatClock(new Date(ms), depart)
      },
      leaving: { end: data.reverse ? ('end' as const) : ('start' as const), when: formatWeekdayTime(data.depart) },
      stops: data.pace.stops,
    }
  }, [data])
  return <OnTheWay {...list} {...times} />
}

/**
 * Under the title: the distance, when the route was added and what it was made with (0.18.1, owner's idea: before,
 * a block of facts under the ends pushed the weather below a phone's first screen); "updated" as the added date's
 * tooltip where it differs.
 */
function RouteFacts({ route }: { route: PlannedRoute }) {
  const updated = formatDate(route.updatedAt) !== formatDate(route.createdAt) ? t('route.updatedOn', { date: formatDate(route.updatedAt) }) : undefined
  return (
    <p className="muted track-date route-facts">
      <span>{formatDistance(route.distance)}</span>
      {' · '}
      <span title={updated}>{t('routes.added', { date: formatDate(route.createdAt) })}</span>
      {route.creator ? (
        <>
          {' · '}
          <span>{t('route.madeWith', { creator: route.creator })}</span>
        </>
      ) : null}
    </p>
  )
}

/** Made by changing the destination under way: it goes by itself, unless somebody wants it. */
function KeepRoute({ boatId, routeId }: { boatId: string; routeId: string }) {
  const keep = useUpdateRoute(boatId, routeId)
  return (
    <div className="route-temporary">
      <p>{keep.error ? <span className="form-error" role="alert">{errorText(keep.error)}</span> : t('route.temporary')}</p>
      <button type="button" className="button-secondary button-small" disabled={keep.isPending} onClick={() => keep.mutate({ temporary: false })}>
        {t('route.keep')}
      </button>
    </div>
  )
}

function DeleteRoute({ boatId, route, base }: { boatId: string; route: PlannedRoute; base: string }) {
  const [confirming, setConfirming] = useState(false)
  const remove = useDeleteRoute(boatId)
  const trips = (useTrips(boatId).data ?? []).filter((trip) => trip.plan?.routeIds.includes(route.id))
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
          {trips.length ? <p>{t('route.deleteFromTrips', { trips: trips.map((trip) => trip.title).join(', ') })}</p> : null}
          {route.onBoard ? <p>{t('route.deleteOnBoard')}</p> : null}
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
