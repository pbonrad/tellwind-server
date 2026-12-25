import { useState } from 'react'
import { Link, useNavigate, useOutletContext } from 'react-router'
import type { BoatWithStatus, Position } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { Loading } from '../pages/misc.tsx'
import { useBoatPosition, useRoutes } from './queries.ts'
import { EditorBars, EditorPanel, LeaveGuard, MapWorking, useRouteEditor } from './RouteEditor.tsx'

/** Drawing a new route (2026-12-24): the route page's layout, the map around the boat, else the home harbour, else the last route. */
export function DrawRoutePage() {
  const boat = useOutletContext<BoatWithStatus>()
  usePageTitle(t('routes.drawTitle'), boatName(boat))
  const position = useBoatPosition(boat.id)
  const routes = useRoutes(boat.id)
  // the map is fitted once, so it waits until it is known where
  if (position === undefined || routes.isPending) return <Loading />
  return <Draw boat={boat} position={position} />
}

function Draw({ boat, position }: { boat: BoatWithStatus; position: Position | null }) {
  const navigate = useNavigate()
  const base = `/boats/${encodeURIComponent(boat.id)}/routes`
  const last = useRoutes(boat.id).data?.[0]
  const [boatOnMap] = useState(() => position && { position, direction: null })
  const editor = useRouteEditor(boat, null, () => void navigate(base), { boat: position })
  return (
    <div className="dash track-page route-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={base}>
            <Icon name="back" size={16} />
            {t('nav.routes')}
          </Link>
          <h1>{t('routes.drawTitle')}</h1>
        </div>
      </header>
      <div className="dash-map">
        {/* the boat until there is a start, which often lies under it */}
        <BoatMap boat={editor?.map.points.length ? null : boatOnMap} home={boatOnMap ? null : boat.home} view={boatOnMap || boat.home ? null : (last?.geometry ?? null)} fitKey="draw" maxZoom={12} edit={editor?.map ?? null} shoals={editor?.shoals ?? null} way={editor?.wayMap ?? null} />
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
