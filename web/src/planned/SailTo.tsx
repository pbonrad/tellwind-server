import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router'
import type { BoatWithStatus, Destination, KnownPlace, Position } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { usePageTitle } from '../app/title.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { shortEndName } from '../dashboard/values.ts'
import { formatEta, formatEtaAbout } from '../format/eta.ts'
import { formatDistance } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { BoatMap } from '../map/BoatMap.tsx'
import { distanceBetween } from '../map/geometry.ts'
import { ErrorMessage, errorText, Loading, showError } from '../pages/misc.tsx'
import { ChoiceList, PickOnMap, sailHref } from './Destination.tsx'
import { lengthOf } from './editLine.ts'
import { LevelBadge } from '../weather/WeatherOverview.tsx'
import { destinationLevel } from './DestinationWeather.tsx'
import { useDestinationWeather, useDrawnLevel, usePlaces, useRemoveDestination, useSailTo, useSetDestination, useUnderway } from './queries.ts'
import { EditorBars, EditorPanel, LeaveGuard, MapWorking, useRouteEditor, type RouteEditor } from './RouteEditor.tsx'

type Point = Pick<Position, 'latitude' | 'longitude'>

/** The home harbour has no name of its own where no route ends there. */
const named = (p: KnownPlace): KnownPlace => (p.place || !p.home ? p : { ...p, place: { name: t('track.homeHarbour'), country: '' } })

/** An end this near a known place (m) is that place. */
const THERE = 300
const placeAt = (places: KnownPlace[], p: Point) => places.find((x) => distanceBetween(x.position.latitude, x.position.longitude, p.latitude, p.longitude) <= THERE)

/**
 * "Where to?" under way (owner's decisions 2027-01-01): one list of the places the boat knows, each once, without distances or routes, as a saved route
 * hardly ever leads on from where one changes one's mind. Choosing one compares, it sets nothing yet.
 */
export function PlacePicker({ boatId, hasDestination, onClose }: { boatId: string; hasDestination: boolean; onClose: () => void }) {
  const places = usePlaces(boatId)
  const remove = useRemoveDestination(boatId)
  const navigate = useNavigate()
  const known = places.data?.places.map(named) ?? []
  const choose = (key: string) => {
    const place = known[Number(key)]!
    if (place.current) onClose()
    else void navigate(sailHref(boatId, place.position))
  }
  const pick = <PickOnMap boatId={boatId} />
  return (
    <Dialog
      title={t('destination.choose')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <>
          {hasDestination ? (
            <button type="button" className="button-quiet destination-remove" disabled={remove.isPending} onClick={() => remove.mutate(undefined, { onSuccess: onClose })}>
              {t('destination.remove')}
            </button>
          ) : null}
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
        </>
      }
    >
      {places.isPending ? (
        <Loading />
      ) : known.length ? (
        <ChoiceList
          label={t('destination.title')}
          notFound={t('destination.unknownPlace')}
          onChoose={choose}
          choices={known.map((p, i) => ({ key: String(i), end: p, current: p.current }))}
        >
          {pick}
        </ChoiceList>
      ) : (
        pick
      )}
      {(places.error ?? remove.error) ? (
        <p className="form-error" role="alert">
          {errorText(places.error ?? remove.error)}
        </p>
      ) : null}
    </Dialog>
  )
}

/**
 * `/boats/:id/sail?to=lat,lon`: the way from the boat to another place beside the one sailed now, and one button that changes the destination. A saved
 * route that leads there is taken as it is, else one is suggested, else drawn by hand. Moored it is the next destination (owner, 2027-01-01): no arrival or
 * level, as nobody leaves now, and the route made for it is an ordinary one.
 */
export function SailToPage() {
  const boat = useOutletContext<BoatWithStatus>()
  const underway = useUnderway(boat.id)
  const places = usePlaces(boat.id)
  const [params] = useSearchParams()
  const to = params.get('to')
  usePageTitle(t(underway.data?.moored ? 'destination.next' : 'destination.change'), boatName(boat))
  const failed = [underway, places].find((q) => showError(q))
  if (failed) return <ErrorMessage error={failed.error} onRetry={() => void failed.refetch()} />
  if (!underway.data || !places.data) return <Loading />
  const { position, destination, moored } = underway.data
  if (!position) return <p>{t('destination.problem.no_position')}</p>
  return <Sail key={to} boat={boat} position={position} destination={destination} moored={moored} known={places.data} to={parse(to)} />
}

function parse(to: string | null): Point | null {
  const [latitude, longitude] = (to ?? '').split(',').map(Number)
  return to && Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude!) <= 90 && Math.abs(longitude!) <= 180 ? { latitude: latitude!, longitude: longitude! } : null
}

function Sail({ boat, position, destination, moored, known, to }: { boat: BoatWithStatus; position: Position & { ts: string }; destination: Destination | null; moored: boolean; known: { places: KnownPlace[]; speed: number; ownSpeed: boolean }; to: Point | null }) {
  const navigate = useNavigate()
  const dashboard = `/boats/${encodeURIComponent(boat.id)}`
  // the boat sails on and is asked about again; what is drawn began here. The server starts the route where the boat is in the end
  const [from] = useState(position)
  const [route] = useState(() => (to && placeAt(known.places, to)?.route) ?? null)
  const sailTo = useSailTo(boat.id)
  const set = useSetDestination(boat.id)
  const error = sailTo.error ?? set.error
  const editor = useRouteEditor(boat, null, () => void navigate(dashboard), {
    boat: from,
    start: from,
    end: to,
    line: route?.line.coordinates ?? null,
    sail: {
      fixed: !!to,
      saving: sailTo.isPending || set.isPending,
      error: error ? errorText(error) : null,
      save: (line, unchanged) => {
        sailTo.reset()
        set.reset()
        return unchanged && route ? set.mutateAsync({ routeId: route.routeId, reverse: route.reverse }) : sailTo.mutateAsync({ ...line, keep: moored })
      },
    },
  })
  const view = useMemo(() => ({ type: 'LineString' as const, coordinates: route?.line.coordinates ?? [from, ...(to ? [to] : [])].map((p) => [p.longitude, p.latitude]) }), [from, to?.latitude, to?.longitude, route])
  if (!editor) return <Loading />
  const name = endOf(editor, known.places)
  // a saved route as it is counts as sailed before, whatever the map says of its harbours
  const overLand = !(route && !editor.dirty) && !editor.way.stale && !!editor.way.way?.land?.length
  const sail = {
    label: name ? t('destination.sailTo', { place: name }) : t('sail.here'),
    overLand,
    compare: <Compare boatId={boat.id} editor={editor} overLand={overLand} moored={moored} name={name} destination={destination} from={from} speed={known.speed} ownSpeed={known.ownSpeed} />,
  }
  return (
    <div className="dash track-page route-page">
      <header className="dash-header">
        <div className="dash-title">
          <Link className="back-link" to={dashboard}>
            <Icon name="back" size={16} />
            {t('nav.dashboard')}
          </Link>
          <h1>{t(moored ? (destination ? 'destination.next' : 'destination.setNext') : destination ? 'destination.change' : 'destination.set')}</h1>
        </div>
      </header>
      <div className="dash-map">
        <BoatMap boat={null} ghost={destination?.line ?? null} view={view} fitKey="sail" maxZoom={to ? 12 : PICK_ZOOM} edit={editor.map} shoals={editor.shoals} way={editor.wayMap} />
        <MapWorking editor={editor} />
      </div>
      <LeaveGuard editor={editor} />
      {editor.map.full ? <EditorBars editor={editor} sail={sail} /> : <EditorPanel editor={editor} sail={sail} />}
    </div>
  )
}

/** Closest the map begins at the boat where the place is still to be picked. */
const PICK_ZOOM = 9

/** As on the dashboard; nothing until it is known. */
function LevelNow({ boatId, destination }: { boatId: string; destination: Destination }) {
  return <LevelBadge level={destinationLevel(useDestinationWeather(boatId, destination).data, destination)} />
}

/** What the line leads to: a place the boat knows, else the harbour mapped there. */
function endOf({ drawing: { points }, way }: RouteEditor, places: KnownPlace[]): string | null {
  const end = points.length > 1 ? points.at(-1)! : null
  if (!end) return null
  const place = placeAt(places, { longitude: end[0], latitude: end[1] })
  const harbour = way.stale ? undefined : way.way?.harbours.find((h) => h.end === 'end')
  return place ? shortEndName(named(place)) : (harbour?.name ?? null)
}

/** Distance, arrival and how demanding it is, there and to the destination now (neither over land: nobody sails that, sailor and UX review 2027-01-01; nor moored: only the distance): both at the speed of the dashboard's ETA and with the locks and bridges on the way. */
function Compare({ boatId, editor, overLand, moored, name, destination: d, from, speed, ownSpeed }: { boatId: string; editor: RouteEditor; overLand: boolean; moored: boolean; name: string | null; destination: Destination | null; from: { ts: string }; speed: number; ownSpeed: boolean }) {
  const { points } = editor.drawing
  // nothing of the straight line while the way is being worked out
  const distance = editor.complete ? lengthOf(points) : null
  const arrive = distance !== null && editor.way.settled && !overLand && !moored ? new Date(Date.parse(from.ts) + (distance / speed + (editor.way.way?.stopSeconds ?? 0)) * 1000) : null
  const level = useDrawnLevel(boatId, arrive ? points : null)
  const now = new Date()
  const row = (label: string, far: number | null, eta: string | null, rated: ReactNode) => (
    <tr role="row">
      <th scope="row" role="rowheader">
        {label}
      </th>
      <td role="cell">{far === null ? '' : formatDistance(far)}</td>
      <td role="cell" className="sail-eta">{eta === null ? '' : t('destination.eta', { time: eta })}</td>
      <td role="cell" className="sail-level">
        {rated}
      </td>
    </tr>
  )
  return (
    // its own roles: laid out as a grid it is no table to some browsers
    <table role="table" className="sail-compare" aria-label={t('sail.compare')}>
      <tbody>
        {row(name ?? t('sail.new'), distance, arrive && (ownSpeed ? formatEta : formatEtaAbout)(arrive, now), overLand ? t(points.length > 2 ? 'way.land' : 'sail.overLand') : <LevelBadge level={level ?? null} />)}
        {d ? row(t('sail.now', { place: shortEndName(d) }), d.distance, d.eta && !moored ? formatEta(d.eta, now) : null, moored ? null : <LevelNow boatId={boatId} destination={d} />) : null}
      </tbody>
    </table>
  )
}
