import { Marker, Popup, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '../api/client.ts'
import type { Boat, Position, UserBoat } from '../api/schema.gen.ts'
import { isOwner } from '../app/boats.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { PinIcon } from '../components/PinIcon.tsx'
import { errorText } from '../pages/misc.tsx'
import { useSetHomeAt } from '../settings/queries.ts'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { WindArrow } from '../components/WindArrow.tsx'
import { useWeatherNow } from '../dashboard/mooring.ts'
import { RainDrop } from '../dashboard/Forecast.tsx'
import { WeatherNowCard } from '../dashboard/MooringPanel.tsx'
import { format, formatPosition } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { bearingBetween, distanceBetween } from './geometry.ts'

type Point = { latitude: number; longitude: number }

/** How long a click waits for a second one (a double-click zooms and picks nothing). */
export const PICK_DELAY_MS = 300
/** Maps narrower than this show the summary as a sheet at their bottom instead of a popup at the point. */
const DOCK_BELOW_PX = 480
const DOCK_MARGIN_PX = 8
/** The sheet's height with the weather in it (while loading it is lower): the ring is kept above that. */
const SHEET_HEIGHT_PX = 200

/** What `BoatMap pick` takes: whose weather call to use, and the boat's position for "… from the boat". */
export interface PickOptions {
  boatId: string
  from?: Position | null
  /** The owner only: the home harbour can be set (or moved) to the picked point; its current place and name. */
  home?: HomeNow
}

/** The boat's home harbour as the popup needs it; `position` null = none set yet. */
export interface HomeNow {
  position: { latitude: number; longitude: number } | null
  name: string | null
}

/** The owner may set the home harbour from a point picked on the map (0.15.1); crew may not. */
export const homeFor = (boat: Boat | UserBoat): { home?: HomeNow } =>
  isOwner(boat) ? { home: { position: (boat as UserBoat).home ?? null, name: (boat as UserBoat).details?.homePort ?? null } } : {}

/** A value and its unit never split over two lines (a narrow tile breaks after "gusts" instead). */
const together = (text: string) => text.replace(/ /g, '\u00a0')

/** A point this close to the home harbour is the home harbour (no "Move here"). */
const AT_HOME_M = 50

/**
 * Weather at a point picked on the map (0.15.1; owner and crew, dashboard and route page, never share pages):
 * a click or tap on the map, not on a marker or a popup, puts a ring there with a short summary of the weather
 * now; "More" opens the whole weather card with the forecast. Another click moves it, × or Escape closes it.
 * The popup is the place for more actions on a picked point later (e.g. setting the home harbour).
 */
export function PointPick({ map, boatId, from, home }: { map: MapLibreMap } & PickOptions) {
  // `docked`: on a narrow map (phones) no popup fits beside the point, so the summary is a sheet at the map's bottom
  const [pick, setPick] = useState<{ point: Point; docked: boolean } | null>(null)
  const point = pick?.point ?? null
  const close = () => setPick(null)
  const [more, setMore] = useState(false)
  const [node] = useState(() => document.createElement('div'))
  const marker = useRef<Marker | undefined>(undefined)
  const popup = useRef<Popup | undefined>(undefined)
  const sheet = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | undefined
    const onClick = (e: MapMouseEvent) => {
      const target = e.originalEvent.target
      // the boat, pins and the popup itself are not the map
      if (target instanceof Element && target.closest('.maplibregl-marker, .maplibregl-popup')) return
      // the map repeats sideways: back to −180…180
      const p = e.lngLat.wrap()
      // a double-click zooms: wait whether a second click follows
      clearTimeout(pending)
      pending = setTimeout(() => setPick({ point: { latitude: p.lat, longitude: p.lng }, docked: map.getContainer().clientWidth < DOCK_BELOW_PX }), PICK_DELAY_MS)
    }
    const onDouble = () => clearTimeout(pending)
    map.on('click', onClick)
    map.on('dblclick', onDouble)
    return () => {
      clearTimeout(pending)
      map.off('click', onClick)
      map.off('dblclick', onDouble)
    }
  }, [map])

  // the ring (and the popup) follow the point
  useEffect(() => {
    if (!pick) {
      marker.current?.remove()
      popup.current?.remove()
      marker.current = popup.current = undefined
      return
    }
    const at: [number, number] = [pick.point.longitude, pick.point.latitude]
    if (!marker.current) {
      const el = document.createElement('div')
      el.className = 'map-pick'
      el.setAttribute('role', 'img')
      el.setAttribute('aria-label', t('pick.marker'))
      marker.current = new Marker({ element: el }).setLngLat(at).addTo(map)
    } else marker.current.setLngLat(at)
    if (pick.docked) {
      popup.current?.remove()
      popup.current = undefined
      // keep the ring above the sheet
      const box = sheet.current
      if (box) {
        const y = map.project(at).y
        const free = map.getContainer().clientHeight - Math.max(box.offsetHeight, SHEET_HEIGHT_PX) - 2 * DOCK_MARGIN_PX - 16
        if (y > free) map.panBy([0, y - free], { duration: 300 })
      }
    } else if (!popup.current) {
      popup.current = new Popup({ closeButton: false, closeOnClick: false, closeOnMove: false, focusAfterOpen: false, offset: 14, maxWidth: '330px', className: 'pick-popup' })
        .setDOMContent(node)
        .setLngLat(at)
        .addTo(map)
    } else popup.current.setLngLat(at)
  }, [map, node, pick])

  useEffect(
    () => () => {
      marker.current?.remove()
      popup.current?.remove()
    },
    [],
  )

  // MapLibre places a popup above or below its point when it opens (then just "Loading…"); once the weather is
  // in, it is taller: place it again, so it doesn't run off the map's top or bottom
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const p = popup.current
      if (p?.isOpen()) p.setLngLat(p.getLngLat())
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [node])

  // Escape closes the popup before anything else listening (the full-screen map); a dialog handles its own
  useEffect(() => {
    if (!point || more) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target instanceof Element && e.target.closest('dialog'))) return
      e.stopPropagation()
      setPick(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [point, more])

  if (!pick || !point) return null
  const summary = <PointSummary boatId={boatId} point={point} from={from ?? null} home={home} onMore={() => setMore(true)} onClose={close} />
  return (
    <>
      {pick.docked ? (
        <div ref={sheet} className="pick-sheet">
          {summary}
        </div>
      ) : (
        createPortal(summary, node)
      )}
      {more ? (
        <Dialog
          title={t('pick.title', { position: formatPosition(point.latitude, point.longitude) })}
          className="dialog-weather"
          onClose={() => setMore(false)}
          actions={
            <button type="button" className="button-quiet" onClick={() => setMore(false)}>
              {t('common.close')}
            </button>
          }
        >
          <WeatherNowCard source={{ boatId, at: point }} position={point} now={new Date()} />
        </Dialog>
      ) : null}
    </>
  )
}

/** "4.2 nm · 225° from the boat"; nothing within 50 m (that is the boat). */
export function fromBoatText(from: Position, point: Point): string | null {
  const d = distanceBetween(from.latitude, from.longitude, point.latitude, point.longitude)
  if (d < 50) return null
  return t('pick.fromBoat', {
    distance: format('distance', d),
    bearing: format('bearing', bearingBetween(from.latitude, from.longitude, point.latitude, point.longitude)),
  })
}

/** The popup: where, the weather there now in a few values, "More". */
export function PointSummary({
  boatId,
  point,
  from,
  home,
  onMore,
  onClose,
}: {
  boatId: string
  point: Point
  from: Position | null
  home?: HomeNow | undefined
  onMore: () => void
  onClose: () => void
}) {
  const weather = useWeatherNow({ boatId, at: point }, point)
  const away = from ? fromBoatText(from, point) : null
  const w = weather.data?.current
  const rainChance = weather.data?.forecast[0]?.precipitation ?? null
  return (
    <section className="pick" aria-label={t('pick.label')}>
      <header className="pick-head">
        <div>
          <p className="pick-position">{formatPosition(point.latitude, point.longitude)}</p>
          {away ? <p className="pick-away muted">{away}</p> : null}
        </div>
        <button type="button" className="icon-button pick-close" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </header>
      {weather.isPending ? (
        <p className="muted" role="status">
          {t('mooring.weatherLoading')}
        </p>
      ) : !w ? (
        <p className="muted" role="status">
          {weather.error instanceof ApiError && weather.error.status === 429 ? t('pick.tooMany') : t('weather.unavailable')}
        </p>
      ) : (
        <>
          <p className="pick-headline">
            <WeatherIcon icon={w.icon} conditionId={w.conditionId} size={32} />
            <span className="pick-temp">{format('temperature', w.temperature)}</span>
            {w.description ? <span className="pick-desc">{w.description}</span> : null}
          </p>
          {/* wind and waves as two small readings; the gusts share the wind's arrow */}
          {w.windSpeed !== null || w.waves?.height != null || rainChance !== null ? (
            <dl className="pick-tiles">
              {w.windSpeed !== null ? (
                <div className="pick-tile">
                  <dt>{t('weather.wind')}</dt>
                  <dd className="pick-tile-value">
                    <WindArrow from={w.windDirection} />
                    {format('windSpeed', w.windSpeed)}
                    {w.windDirection !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', w.windDirection)}</span> : null}
                  </dd>
                  {w.windGust !== null ? <dd className="pick-tile-sub">{t('pick.gusts', { speed: together(format('windSpeed', w.windGust)) })}</dd> : null}
                </div>
              ) : null}
              {w.waves?.height != null ? (
                <div className="pick-tile">
                  <dt>{t('weather.waves')}</dt>
                  <dd className="pick-tile-value">
                    <WindArrow from={w.waves.direction} />
                    {format('waveHeight', w.waves.height)}
                    {w.waves.direction !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', w.waves.direction)}</span> : null}
                  </dd>
                  {w.waves.period !== null ? <dd className="pick-tile-sub">{t('pick.period', { period: together(format('period', w.waves.period)) })}</dd> : null}
                </div>
              ) : null}
              {rainChance !== null ? (
                <div className="pick-tile">
                  {/* the chance in the next 3 hours (the card's "Chance of rain"); what falls now below it */}
                  <dt>{t('weather.rain')}</dt>
                  <dd className="pick-tile-value">
                    <RainDrop />
                    {format('percent', rainChance)}
                  </dd>
                  <dd className="pick-tile-sub">{w.rain1h ? t('pick.rainNow', { amount: together(format('precipitation', w.rain1h)) }) : t('pick.rainNext')}</dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          {weather.data!.source !== 'simulated' ? (
            <p className="pick-credit muted">
              <WeatherCredit source={weather.data!.source} />
            </p>
          ) : null}
        </>
      )}
      {/* one line: the owner's quiet home harbour link on the left, the way to the whole weather on the right */}
      {home || w ? (
        <div className="pick-foot">
          {home ? <HomeAction boatId={boatId} point={point} home={home} /> : null}
          {w ? (
            <button type="button" className="pick-more" onClick={onMore}>
              {t('pick.more')}
              <Icon name="chevron" size={13} />
            </button>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

/**
 * The owner's home harbour from the popup (0.15.1): a small link at the bottom ("Set as home harbour", or "Move home
 * harbour here" when one exists; owner's wish: not prominent), a plain line at the home harbour itself. Always confirmed.
 */
function HomeAction({ boatId, point, home }: { boatId: string; point: Point; home: HomeNow }) {
  const [asking, setAsking] = useState(false)
  const set = useSetHomeAt(boatId)
  const close = () => {
    setAsking(false)
    set.reset()
  }
  const here = home.position && distanceBetween(home.position.latitude, home.position.longitude, point.latitude, point.longitude) < AT_HOME_M
  if (here) {
    return (
      <p className="pick-home pick-is-home">
        <PinIcon kind="end" home size={14} />
        {home.name ? t('pick.isHomeNamed', { name: home.name }) : t('pick.isHome')}
      </p>
    )
  }
  const moving = home.position !== null
  return (
    <div className="pick-home">
      {/* quiet (owner's wish): the weather is what the popup is for */}
      <button type="button" className="link-button pick-home-link" onClick={() => setAsking(true)}>
        <PinIcon kind="end" home size={13} />
        <span className="pick-home-text">{t(moving ? 'pick.moveHome' : 'pick.setHome')}</span>
      </button>
      {asking ? (
        <Dialog
          title={t(moving ? 'pick.moveHomeTitle' : 'pick.setHomeTitle')}
          onClose={close}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={close}>
                {t('common.cancel')}
              </button>
              <button type="button" className="button-primary" disabled={set.isPending} onClick={() => set.mutate(point, { onSuccess: close })}>
                {t(moving ? 'pick.moveConfirm' : 'pick.homeConfirm')}
              </button>
            </>
          }
        >
          <p className="muted">{formatPosition(point.latitude, point.longitude)}</p>
          <p>{t('pick.homeText')}</p>
          {moving ? <p>{home.name ? t('pick.replaces', { name: home.name }) : t('pick.replacesUnnamed')}</p> : null}
          {set.isError ? (
            <p className="form-error" role="alert">
              {errorText(set.error)}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  )
}
