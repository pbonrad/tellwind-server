import { useState } from 'react'
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router'
import type { BoatWithStatus, PlannedRoute, Position } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { useBoatPosition, useRoute, useRoutes } from './queries.ts'
import { EditorBars, EditorPanel, LeaveGuard, MapWorking, useRouteEditor } from './RouteEditor.tsx'
import { routeTitle } from './text.ts'

/** Closest the map begins at a start already set: what matters then is where to go from there. */
const ONWARD_ZOOM = 10

/**
 * Drawing a new route (2026-12-24): the route page's layout, the map around the boat, else the home harbour, else the last route.
 * `?from=<route>` (2027-01-01): it starts where that route ends, with `&reverse=1` where it starts; Cancel goes back to it.
 */
export function DrawRoutePage() {
  const boat = useOutletContext<BoatWithStatus>()
  usePageTitle(t('routes.drawTitle'), boatName(boat))
  const position = useBoatPosition(boat.id)
  const routes = useRoutes(boat.id)
  const [params] = useSearchParams()
  const from = params.get('from')
  const before = useRoute(boat.id, from)
  // the map is fitted once, so it waits until it is known where
  if (position === undefined || routes.isPending || (from !== null && before.isPending)) return <Loading />
  if (from !== null && (showError(before) || !before.data)) return <ErrorMessage error={before.error} onRetry={() => void before.refetch()} />
  return <Draw key={from} boat={boat} position={position} before={from !== null && before.data ? { route: before.data, reverse: params.get('reverse') === '1' } : null} />
}

function Draw({ boat, position, before }: { boat: BoatWithStatus; position: Position | null; before: { route: PlannedRoute; reverse: boolean } | null }) {
  const navigate = useNavigate()
  const base = `/boats/${encodeURIComponent(boat.id)}/routes`
  const back = before ? { to: `${base}/${encodeURIComponent(before.route.id)}${before.reverse ? '?reverse=1' : ''}`, label: routeTitle(before.route) } : { to: base, label: t('nav.routes') }
  const last = useRoutes(boat.id).data?.[0]
  const [start] = useState(() => before && (before.reverse ? before.route.start : before.route.end).position)
  const [boatOnMap] = useState(() => position && { position, direction: null })
  const editor = useRouteEditor(boat, null, () => void navigate(back.to), { boat: position, start })
  return (
    <div className="dash track-page route-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={back.to}>
            <Icon name="back" size={16} />
            {back.label}
          </Link>
          <h1>{t('routes.drawTitle')}</h1>
        </div>
      </header>
      <div className="dash-map">
        {/* the boat until there is a start, which often lies under it */}
        <BoatMap boat={editor?.map.points.length ? null : boatOnMap} home={boatOnMap || start ? null : boat.home} view={start ? { type: 'LineString', coordinates: [[start.longitude, start.latitude]] } : boatOnMap || boat.home ? null : (last?.geometry ?? null)} fitKey="draw" maxZoom={start ? ONWARD_ZOOM : 12} edit={editor?.map ?? null} shoals={editor?.shoals ?? null} way={editor?.wayMap ?? null} />
        <MapWorking editor={editor} />
      </div>
      {editor ? (
        <>
          <LeaveGuard editor={editor} />
          {editor.map.full ? <EditorBars editor={editor} /> : <EditorPanel editor={editor} />}
        </>
      ) : null}
    </div>
  )
}
