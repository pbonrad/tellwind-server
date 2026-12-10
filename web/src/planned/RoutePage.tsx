import { useState, type FormEvent } from 'react'
import { Link, useLocation, useNavigate, useOutletContext, useParams } from 'react-router'
import type { Boat, PlaceInput, PlannedRoute } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDate } from '../format/time.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, errorText, Loading, showError } from '../pages/misc.tsx'
import { EndRow } from '../tracks/TrackOverview.tsx'
import { backFrom } from '../tracks/TrackPage.tsx'
import { SetAsDestination } from './Destination.tsx'
import { useDeleteRoute, useRoute, useUpdateRoute } from './queries.ts'
import { routeTitle } from './text.ts'

/** Longest name the server takes (api.yaml PlannedRouteUpdate). */
const MAX_NAME = 200

/** One planned route: map, distance, both ends (editable), its name and where it came from, delete. */
export function RoutePage() {
  const boat = useOutletContext<Boat>()
  const { routeId = '' } = useParams()
  const back = backFrom(useLocation().state)
  const query = useRoute(boat.id, routeId)
  const update = useUpdateRoute(boat.id, routeId)
  const route = query.data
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
              <dt>{t('route.name')}</dt>
              <dd>
                <RouteName boatId={boat.id} route={route} />
              </dd>
              {route.creator ? (
                <>
                  <dt>{t('route.creator')}</dt>
                  <dd>{route.creator}</dd>
                </>
              ) : null}
              {route.fileName ? (
                <>
                  <dt>{t('route.file')}</dt>
                  <dd>{route.fileName}</dd>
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
        </div>
        <section className="track-actions" aria-label={t('route.actions')}>
          <SetAsDestination boatId={boat.id} routeId={route.id} />
          <DeleteRoute boatId={boat.id} route={route} base={base} />
        </section>
      </div>
    </div>
  )
}

function RouteName({ boatId, route }: { boatId: string; route: PlannedRoute }) {
  const [editing, setEditing] = useState(false)
  return (
    <span className="route-name">
      {route.name ?? <span className="muted">{t('route.noName')}</span>}
      <button type="button" className="icon-button" onClick={() => setEditing(true)} aria-label={t('route.editName')} title={t('route.editName')}>
        <Icon name="pencil" size={15} />
      </button>
      {editing ? <NameDialog boatId={boatId} route={route} onClose={() => setEditing(false)} /> : null}
    </span>
  )
}

function NameDialog({ boatId, route, onClose }: { boatId: string; route: PlannedRoute; onClose: () => void }) {
  const update = useUpdateRoute(boatId, route.id)
  const [name, setName] = useState(route.name ?? '')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    update.mutate({ name: name.trim() || null }, { onSuccess: onClose })
  }
  return (
    <Dialog
      title={t('route.editName')}
      onClose={onClose}
      actions={
        <>
          <button type="submit" form="route-name-form" className="button-primary" disabled={update.isPending}>
            {t('route.save')}
          </button>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </>
      }
    >
      <form id="route-name-form" onSubmit={submit}>
        <label className="field">
          <span>{t('route.name')}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_NAME} autoFocus />
        </label>
        {update.error ? (
          <p className="form-error" role="alert">
            {errorText(update.error)}
          </p>
        ) : null}
      </form>
    </Dialog>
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
