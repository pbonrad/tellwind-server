import { useState } from 'react'
import { Link, useOutletContext, useSearchParams } from 'react-router'
import type { Boat, PlannedRoute, SaveOutcome } from '../api/schema.gen.ts'
import { urlFor } from '../api/client.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Icon } from '../components/Icon.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatDate } from '../format/time.ts'
import { formatDistance } from '../format/units.ts'
import { t, tn } from '../i18n/index.ts'
import { ErrorMessage, ListSkeleton, showError } from '../pages/misc.tsx'
import { CountryFlags } from '../stats/flags.tsx'
import { TrackOutline } from '../tracks/TrackOutline.tsx'
import { MapCredits, SearchField } from '../tracks/TracksPage.tsx'
import { breakwaterWarning, landWarning, shallowWarning } from '../map/OnTheWay.tsx'
import { MapThumb } from '../tracks/TrackThumb.tsx'
import { ImportRoutes, PROBLEM, type Imported } from './ImportRoutes.tsx'
import { useDestinationSentence, useDestinations, useRoutes } from './queries.ts'
import { routeCountries, routeMatches, routeOrigin, routeTitle } from './text.ts'

/** Planned routes, newest first: cards like the tracks', a search, and the import (owner and crew). */
export function RoutesPage() {
  const boat = useOutletContext<Boat>()
  usePageTitle(t('nav.routes'), boatName(boat))
  const routes = useRoutes(boat.id)
  const [params, setParams] = useSearchParams()
  const near = params.get('near') === '1'
  // the routes the boat can take from where it is: the same rule as the destination picker's
  const nearby = useDestinations(boat.id, near)
  const [importing, setImporting] = useState(false)
  const [done, setDone] = useState<Imported | null>(null)

  if (routes.isPending) return <ListSkeleton title={t('nav.routes')} rows={3} />
  if (showError(routes) || routes.data === undefined) return <ErrorMessage error={routes.error} onRetry={() => void routes.refetch()} />
  const typed = params.get('q') ?? ''
  const q = typed.trim()
  const nearIds = near && nearby.data ? new Set(nearby.data.map((d) => d.routeId)) : null
  const shown = routes.data.filter((r) => (!q || routeMatches(r, q)) && (!nearIds || nearIds.has(r.id)))
  const filtered = q !== '' || near
  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  const importButton = (className: string) => (
    <button
      type="button"
      className={className}
      title={t('routes.importTitle')}
      onClick={() => {
        setDone(null)
        setImporting(true)
      }}
    >
      <Icon name="imports" size={18} />
      <span className="button-label">{t('routes.import')}</span>
    </button>
  )

  const drawLink = (
    <Link className="button-secondary" to={`/boats/${encodeURIComponent(boat.id)}/routes/new`} aria-label={t('routes.drawTitle')}>
      <Icon name="pencil" size={18} />
      {t('routes.draw')}
    </Link>
  )

  return (
    <section className="page tracks-page routes-page">
      <div className="page-head">
        <h1>{t('nav.routes')}</h1>
        {routes.data.length ? (
          <div className="page-head-actions">
            {importButton('button-secondary')}
            <a className="button-secondary" href={urlFor('exportRoutes', { params: { boatId: boat.id } })} download title={t('routes.exportHint')}>
              <Icon name="download" size={18} />
              <span className="button-label">{t('export.button')}</span>
            </a>
            {drawLink}
          </div>
        ) : null}
      </div>
      {done ? <Done boatId={boat.id} imported={done} onClose={() => setDone(null)} /> : null}

      {!routes.data.length ? (
        <div className="card empty">
          <h2>{t('routes.none')}</h2>
          <p className="muted">{t('routes.noneText')}</p>
          <p className="actions">
            {importButton('button-primary')} {drawLink}
          </p>
        </div>
      ) : (
        <>
          <div className="tracks-filters">
            <SearchField
              value={typed}
              onChange={(v) => setParam('q', v)}
              label={t('routes.search')}
              placeholder={t('routes.searchPlaceholder')}
            />
            <select aria-label={t('routes.filterNear')} value={near ? '1' : ''} onChange={(e) => setParam('near', e.target.value)}>
              <option value="">{t('routes.allRoutes')}</option>
              <option value="1">{t('routes.nearBoat')}</option>
            </select>
          </div>
          <p className="routes-count muted" aria-live="polite">
            {near && nearby.isPending
              ? t('routes.nearLoading')
              : near && nearby.isError
                ? t('routes.nearFailed')
                : !filtered
                  ? tn('routes.count', shown.length)
                  : shown.length
                    ? tn('routes.found', shown.length)
                    : near
                      ? t('routes.noneNear')
                      : t('routes.notFound')}
          </p>
          <ul className="track-list">
            {(near && !nearIds ? [] : shown).map((r) => (
              <li key={r.id}>
                <RouteCard route={r} to={`/boats/${encodeURIComponent(boat.id)}/routes/${encodeURIComponent(r.id)}`} />
              </li>
            ))}
          </ul>
          <MapCredits />
        </>
      )}
      {importing ? (
        <ImportRoutes
          boatId={boat.id}
          onClose={() => setImporting(false)}
          onDone={(imported) => {
            setImporting(false)
            setDone(imported)
          }}
        />
      ) : null}
    </section>
  )
}

function Done({ boatId, imported, onClose }: { boatId: string; imported: Imported; onClose: () => void }) {
  const sentence = useDestinationSentence(boatId)
  const { routes, destination } = imported
  const count = (outcome: SaveOutcome) => routes.filter((s) => s.outcome === outcome).length
  return (
    <div className="card imports-done" role="status">
      <Icon name="check" size={20} />
      <p>
        {count('added') ? tn('routes.doneAdded', count('added')) : null} {count('updated') ? tn('routes.doneUpdated', count('updated')) : null}{' '}
        {destination?.ok && routes[0] ? sentence(shortEndName(routes[0].route.end)) : null}
        {destination?.problem ? t('destination.notSet', { why: t(PROBLEM[destination.problem]) }) : null}
      </p>
      <button type="button" className="icon-button" aria-label={t('common.close')} onClick={onClose}>
        <Icon name="close" size={18} />
      </button>
    </div>
  )
}

const routeWarning = (route: PlannedRoute) =>
  [route.crossesLand ? landWarning(route.crossesLand) : null, route.crossesBreakwaters ? breakwaterWarning(route.crossesBreakwaters) : null, route.tooLow ? tn('way.tooLowWarning', route.tooLow) : null, route.tooShallow ? shallowWarning() : null].filter(Boolean).join(' ')

function RouteCard({ route, to }: { route: PlannedRoute; to: string }) {
  const origin = routeOrigin(route)
  return (
    <Link className="track-card" to={to}>
      <MapThumb cacheKey={`route-${route.id}`} lines={route.geometry} live={false} fallback={<TrackOutline geometry={route.geometry} ended />} />
      <div className="track-card-main">
        <p className="track-route">
          <span>{routeTitle(route)}</span>
          <CountryFlags codes={routeCountries(route)} />
          {route.crossesLand || route.crossesBreakwaters || route.tooLow || route.tooShallow ? (
            // a fixed bridge lower than the air height (0.22, owner's decision), shallower than the draft, over land (0.33) or a breakwater: the
            // route page says which
            <span className="way-list-warning" role="img" aria-label={routeWarning(route)} title={routeWarning(route)}>
              <Icon name="warning" size={16} />
            </span>
          ) : null}
        </p>
        {origin ? <p className="track-when muted">{origin}</p> : null}
        <p className="track-numbers">
          <span>{formatDistance(route.distance)}</span>
          <span className="muted">{t('routes.added', { date: formatDate(route.createdAt) })}</span>
        </p>
      </div>
      <Icon name="chevron" size={18} />
    </Link>
  )
}
