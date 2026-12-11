import { Marker, Popup, type Map as MapLibreMap, type MapMouseEvent } from 'maplibre-gl'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ApiError } from '../api/client.ts'
import type { Position } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { WeatherIcon } from '../components/WeatherIcon.tsx'
import { WindArrow } from '../components/WindArrow.tsx'
import { useWeatherNow } from '../dashboard/mooring.ts'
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
}

/**
 * Weather at a point picked on the map (0.15.1; owner and crew, dashboard and route page, never share pages):
 * a click or tap on the map, not on a marker or a popup, puts a ring there with a short summary of the weather
 * now; "More" opens the whole weather card with the forecast. Another click moves it, × or Escape closes it.
 * The popup is the place for more actions on a picked point later (e.g. setting the home harbour).
 */
export function PointPick({ map, boatId, from }: { map: MapLibreMap } & PickOptions) {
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
      popup.current = new Popup({ closeButton: false, closeOnClick: false, closeOnMove: false, focusAfterOpen: false, offset: 14, maxWidth: '260px', className: 'pick-popup' })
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
  const summary = <PointSummary boatId={boatId} point={point} from={from ?? null} onMore={() => setMore(true)} onClose={close} />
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
export function PointSummary({ boatId, point, from, onMore, onClose }: { boatId: string; point: Point; from: Position | null; onMore: () => void; onClose: () => void }) {
  const weather = useWeatherNow({ boatId, at: point }, point)
  const away = from ? fromBoatText(from, point) : null
  const w = weather.data?.current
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
          <dl className="pick-values">
            {w.windSpeed !== null ? (
              <div>
                <dt>{t('weather.wind')}</dt>
                <dd className="weather-wind">
                  <WindArrow from={w.windDirection} />
                  {format('windSpeed', w.windSpeed)}
                  {w.windDirection !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', w.windDirection)}</span> : null}
                </dd>
              </div>
            ) : null}
            {w.windGust !== null ? (
              <div>
                <dt>{t('weather.gusts')}</dt>
                <dd>{format('windSpeed', w.windGust)}</dd>
              </div>
            ) : null}
            {w.waves?.height != null ? (
              <div>
                <dt>{t('weather.waves')}</dt>
                <dd className="weather-wind">
                  <WindArrow from={w.waves.direction} />
                  {format('waveHeight', w.waves.height)}
                  {w.waves.direction !== null ? <span className="visually-hidden"> {t('weather.from')} {format('bearing', w.waves.direction)}</span> : null}
                </dd>
              </div>
            ) : null}
          </dl>
          <p className="pick-foot">
            <button type="button" className="button-quiet button-small" onClick={onMore}>
              {t('pick.more')}
            </button>
            <span className="pick-credit muted">
              <WeatherCredit source={weather.data!.source} />
            </span>
          </p>
        </>
      )}
    </section>
  )
}
