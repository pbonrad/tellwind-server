import { useMemo, useState } from 'react'
import type { DestinationCheck, MultiLineString, RoutePreview, SavedRoute } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDistance } from '../format/units.ts'
import { t, tn, type MessageKey } from '../i18n/index.ts'
import { DropZone } from '../imports/ImportsPage.tsx'
import type { PickedFile } from '../imports/queries.ts'
import { shortEndName } from '../dashboard/values.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { errorText, Loading } from '../pages/misc.tsx'
import { CountryFlags } from '../stats/flags.tsx'
import { useImportRoutes, useRoutesPreview } from './queries.ts'
import { routeCountries, routeOrigin, routeTitle } from './text.ts'

export interface Imported {
  routes: SavedRoute[]
  destination: DestinationCheck | null
}

export const PROBLEM: Record<NonNullable<DestinationCheck['problem']>, MessageKey> = {
  several_routes: 'destination.problem.several_routes',
  no_position: 'destination.problem.no_position',
  not_near: 'destination.problem.not_near',
  there: 'destination.problem.there',
}

const ACCEPT = '.gpx,.kml,.kmz,.geojson,.json,.csv'

/** Choose a file, see the routes in it and what happens to each, then import: nothing is stored before. */
export function ImportRoutes({ boatId, onClose, onDone }: { boatId: string; onClose: () => void; onDone: (imported: Imported) => void }) {
  const [picked, setPicked] = useState<PickedFile | null>(null)
  const preview = useRoutesPreview(boatId, picked)
  const run = useImportRoutes(boatId)
  // only the user makes a route the destination: off until ticked (owner's decision)
  const [destination, setDestination] = useState(false)
  const routes = preview.data?.routes
  const asDestination = destination && preview.data?.destination.ok === true
  const fresh = routes?.filter((r) => r.outcome !== 'unchanged').length ?? 0
  // "Sail to Marstal": the one route's end, once it has a name
  const end = routes?.length === 1 && routes[0]!.end.place ? shortEndName(routes[0]!.end) : null
  const sailTo = end ? t('destination.sailTo', { place: end }) : t('destination.sailToEnd')
  return (
    <Dialog
      title={t('routes.importTitle')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          {picked && !preview.isError ? (
            <button
              type="button"
              className="button-primary"
              disabled={!(fresh || asDestination) || run.isPending}
              onClick={() => run.mutate({ file: picked.file, destination: asDestination }, { onSuccess: onDone })}
            >
              {routes ? (fresh ? tn('routes.run', fresh) : asDestination ? sailTo : t('routes.nothingNew')) : t('routes.import')}
            </button>
          ) : null}
        </>
      }
    >
      {picked ? (
        <>
          <div className="imports-file">
            <Icon name="file" size={20} />
            <span className="imports-file-name">{picked.file.name}</span>
            <button
              type="button"
              className="button-quiet imports-other"
              onClick={() => {
                run.reset()
                setDestination(false)
                setPicked(null)
              }}
            >
              {t('imports.other')}
            </button>
          </div>
          {preview.isError ? (
            <p className="form-error" role="alert">
              <strong>{t('imports.cannotRead')}</strong> {errorText(preview.error)}
            </p>
          ) : preview.data && routes ? (
            <>
              <Preview routes={routes} fitKey={String(picked.id)} />
              <label className="share-details routes-destination">
                <input type="checkbox" checked={asDestination} disabled={!preview.data.destination.ok} onChange={(e) => setDestination(e.target.checked)} />
                <span>
                  {sailTo}
                  {preview.data.destination.problem ? (
                    <span className="muted share-details-hint">{t(PROBLEM[preview.data.destination.problem])}</span>
                  ) : null}
                </span>
              </label>
            </>
          ) : (
            <Loading />
          )}
          {run.error ? (
            <p className="form-error" role="alert">
              {errorText(run.error)}
            </p>
          ) : null}
        </>
      ) : (
        <DropZone onPick={(file) => file && setPicked({ id: Date.now(), file })} accept={ACCEPT} formats={t('routes.formats')} />
      )}
    </Dialog>
  )
}

function Preview({ routes, fitKey }: { routes: RoutePreview[]; fitKey: string }) {
  const lines = useMemo<MultiLineString>(() => ({ type: 'MultiLineString', coordinates: routes.map((r) => r.geometry.coordinates) }), [routes])
  const only = routes.length === 1 ? routes[0] : undefined
  return (
    <>
      <div className="imports-map routes-preview-map">
        <BoatMap track={lines} start={only?.start.position ?? null} end={only?.end.position ?? null} fitKey={fitKey} controls={false} />
      </div>
      <h3 className="section-label">{tn('routes.inFile', routes.length)}</h3>
      <ul className="routes-preview" tabIndex={0} aria-label={tn('routes.inFile', routes.length)}>
        {routes.map((r, i) => (
          <li key={i}>
            <span className="routes-preview-title">
              {routeTitle(r)}
              <CountryFlags codes={routeCountries(r)} />
              <span className="badge">{t(`routes.outcome.${r.outcome}`)}</span>
            </span>
            <span className="muted">{[formatDistance(r.distance), routeOrigin(r)].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ul>
    </>
  )
}
