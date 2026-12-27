import { WeatherUnavailable } from '../components/WeatherUnavailable.tsx'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { api, isApiError } from '../api/client.ts'
import type { WindField } from '../api/schema.gen.ts'
import { WeatherCredit } from '../components/WeatherCredit.tsx'
import { formatDay, formatTime, formatWeekdayTime } from '../format/time.ts'
import { toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { currentHour, sampleWind, WIND_BREAKS, WIND_COLORS, windBucket } from './windField.ts'

/** Screen pixels a particle moves per frame for each m/s of wind (the same at every zoom). */
const SPEED = 0.3
/** Frames a particle lives before it starts again elsewhere. */
const MAX_AGE = 70
/** Screen area (px²) per particle: sparse enough to see the map through. */
const AREA_PER_PARTICLE = 1600
/** Share of a trail kept from one frame to the next (shorter trails below 1). */
const FADE = 0.9
/** Arrows (reduced motion) this many pixels apart. */
const ARROW_GAP = 64
/** Box edges are rounded for the query key (the server snaps them to its grid anyway). */
// to 0.01° outwards: stable query keys, and the box still holds the view when it is smaller than that
// (a berth at zoom 17 is about 0.004° wide; rounding to the nearest made it empty)
const down = (n: number) => Math.floor(n * 100 + 1e-9) / 100
const up = (n: number) => Math.ceil(n * 100 - 1e-9) / 100

export function boxOf(map: Pick<MapLibreMap, 'getBounds'>) {
  const b = map.getBounds()
  // a little beyond the edges, so particles reach them
  const padLat = (b.getNorth() - b.getSouth()) * 0.1
  const padLon = (b.getEast() - b.getWest()) * 0.1
  const box = {
    west: down(Math.max(-180, b.getWest() - padLon)),
    south: down(Math.max(-85, b.getSouth() - padLat)),
    east: up(Math.min(180, b.getEast() + padLon)),
    north: up(Math.min(85, b.getNorth() + padLat)),
  }
  // a view on a whole hundredth still gets an area
  if (box.east <= box.west) box.east = Math.min(180, Math.round(box.west * 100 + 1) / 100)
  if (box.north <= box.south) box.north = Math.min(85, Math.round(box.south * 100 + 1) / 100)
  return box
}

const reducedMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Wind over the map (owner's and crew's dashboards, release 0.13): particles drifting with the wind,
 * coloured by its strength, on a canvas above the map; static arrows instead when the device asks for
 * reduced motion. A slider steps through the next 48 hours (a planned route: 7 days, opening at `at`, its departure
 * or the moment pointed at, 0.21). Data from `getWindField` (Open-Meteo through
 * our server: no outside requests from the browser).
 */
export function WindOverlay({ map, boatId, hours = 48, at = null, onHour }: { map: MapLibreMap; boatId: string; hours?: number | undefined; at?: string | null | undefined; onHour?: (at: string | null) => void }) {
  const [box, setBox] = useState(() => boxOf(map))
  const canvas = useRef<HTMLCanvasElement>(null)
  // the slider's hour; on a route it holds until the moment shown (`at`) changes (0.21)
  const [chosen, setChosen] = useState<{ hour: number; at: string | null } | null>(null)
  const hour = chosen && chosen.at === at ? chosen.hour : null
  const setHour = (h: number) => setChosen({ hour: h, at })
  const sliderId = useId()

  // the visible area, once the map stops moving
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const moved = () => {
      clearTimeout(timer)
      timer = setTimeout(() => setBox(boxOf(map)), 300)
    }
    map.on('moveend', moved)
    return () => {
      clearTimeout(timer)
      map.off('moveend', moved)
    }
  }, [map])

  const query = useQuery<WindField>({
    queryKey: ['wind', boatId, hours, box.west, box.south, box.east, box.north],
    queryFn: ({ signal }) => api('getWindField', { params: { boatId }, query: hours === 48 ? box : { ...box, hours }, signal }),
    staleTime: 10 * 60_000,
    placeholderData: keepPreviousData,
    // 503 = Open-Meteo or the call budget: a large grid may need the next minute's calls to complete
    retry: (failures, err) => isApiError(err) && err.status === 503 && failures < 3,
    retryDelay: 60_000,
  })
  const field = query.data
  const shownHour = field ? Math.min(hour ?? currentHour(field.times, at ? Date.parse(at) : Date.now()), field.times.length - 1) : 0

  // the current arrows go along; null once the wind is off
  const hourShown = field?.times[shownHour] ?? null
  useEffect(() => onHour?.(hourShown), [onHour, hourShown])
  useEffect(() => () => onHour?.(null), [onHour])

  useEffect(() => {
    const el = canvas.current
    if (!el || !field) return
    const ctx = el.getContext('2d')
    if (!ctx) return
    const container = map.getContainer()
    let w = 0
    let h = 0
    const resize = () => {
      const dpr = window.devicePixelRatio || 1
      w = container.clientWidth
      h = container.clientHeight
      el.width = Math.round(w * dpr)
      el.height = Math.round(h * dpr)
      el.style.width = `${w}px`
      el.style.height = `${h}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const windAt = (x: number, y: number) => {
      const p = map.unproject([x, y])
      return sampleWind(field, shownHour, p.lat, p.lng)
    }

    if (reducedMotion()) {
      // arrows on an even screen grid, redrawn when the map moves
      const draw = () => {
        ctx.clearRect(0, 0, w, h)
        ctx.lineWidth = 2
        ctx.lineCap = 'round'
        for (let sy = ARROW_GAP / 2; sy < h; sy += ARROW_GAP) {
          for (let sx = ARROW_GAP / 2; sx < w; sx += ARROW_GAP) {
            const wind = windAt(sx, sy)
            if (!wind) continue
            const { u, v } = wind
            const at = { x: sx, y: sy }
            const speed = Math.hypot(u, v)
            const len = 8 + Math.min(speed, 20) * 1.2
            const [dx, dy] = [(u / (speed || 1)) * len, (-v / (speed || 1)) * len]
            ctx.strokeStyle = WIND_COLORS[windBucket(speed)]!
            ctx.beginPath()
            ctx.moveTo(at.x - dx / 2, at.y - dy / 2)
            ctx.lineTo(at.x + dx / 2, at.y + dy / 2)
            // arrow head
            const a = Math.atan2(dy, dx)
            ctx.moveTo(at.x + dx / 2, at.y + dy / 2)
            ctx.lineTo(at.x + dx / 2 - 5 * Math.cos(a - 0.5), at.y + dy / 2 - 5 * Math.sin(a - 0.5))
            ctx.moveTo(at.x + dx / 2, at.y + dy / 2)
            ctx.lineTo(at.x + dx / 2 - 5 * Math.cos(a + 0.5), at.y + dy / 2 - 5 * Math.sin(a + 0.5))
            ctx.stroke()
          }
        }
      }
      draw()
      const redraw = () => {
        resize()
        draw()
      }
      map.on('move', draw)
      map.on('resize', redraw)
      return () => {
        map.off('move', draw)
        map.off('resize', redraw)
        ctx.clearRect(0, 0, w, h)
      }
    }

    // particles: screen positions, a fading trail, a new start when old, outside or without wind
    const count = Math.round(Math.min(900, Math.max(120, (w * h) / AREA_PER_PARTICLE)))
    const particles = Array.from({ length: count }, () => ({ x: Math.random() * w, y: Math.random() * h, age: Math.floor(Math.random() * MAX_AGE) }))
    const respawn = (p: (typeof particles)[number]) => {
      p.x = Math.random() * w
      p.y = Math.random() * h
      p.age = 0
    }
    let frame = 0
    const tick = () => {
      // fade what is there, then draw this frame's steps grouped by colour
      ctx.globalCompositeOperation = 'destination-in'
      ctx.fillStyle = `rgba(0, 0, 0, ${FADE})`
      ctx.fillRect(0, 0, w, h)
      ctx.globalCompositeOperation = 'source-over'
      ctx.lineWidth = 1.5
      ctx.lineCap = 'round'
      const paths = WIND_COLORS.map(() => new Path2D())
      for (const p of particles) {
        const wind = p.age++ > MAX_AGE ? null : windAt(p.x, p.y)
        if (!wind) {
          respawn(p)
          continue
        }
        const nx = p.x + wind.u * SPEED
        const ny = p.y - wind.v * SPEED
        if (nx < 0 || ny < 0 || nx > w || ny > h) {
          respawn(p)
          continue
        }
        const path = paths[windBucket(Math.hypot(wind.u, wind.v))]!
        path.moveTo(p.x, p.y)
        path.lineTo(nx, ny)
        p.x = nx
        p.y = ny
      }
      paths.forEach((path, i) => {
        ctx.strokeStyle = WIND_COLORS[i]!
        ctx.stroke(path)
      })
      frame = requestAnimationFrame(tick)
    }
    // trails would smear while the map moves: start them again
    const clear = () => ctx.clearRect(0, 0, w, h)
    const onResize = () => {
      resize()
      for (const p of particles) respawn(p)
    }
    map.on('move', clear)
    map.on('resize', onResize)
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      map.off('move', clear)
      map.off('resize', onResize)
      ctx.clearRect(0, 0, w, h)
    }
  }, [map, field, shownHour])

  // the scale: the colours, the bucket limits between them in the user's wind unit
  const scale = useMemo(() => {
    const breaks = WIND_BREAKS.map((b) => String(Math.round(toDisplay('windSpeed', b))))
    const unit = unitOf('windSpeed')
    const words = WIND_COLORS.map((_, i) =>
      i === 0 ? `< ${breaks[0]}` : i === breaks.length ? `≥ ${breaks[i - 1]}` : `${breaks[i - 1]}–${breaks[i]}`,
    )
    return { breaks, unit, label: `${t('map.windLegend')} (${unit}): ${words.join(', ')}` }
  }, [])

  const when = field?.times[shownHour]
  return (
    <>
      <canvas ref={canvas} className="wind-canvas" aria-hidden="true" />
      <div className="wind-panel">
        {field && when ? (
          <>
            {/* phones: the short time next to the slider (one line less); the full label for screen readers */}
            <label className="wind-time" htmlFor={sliderId}>
              <span className="wind-time-long">{t('map.windAt', { time: `${formatDay(when)} ${formatTime(when)}` })}</span>
              <span className="wind-time-short" aria-hidden="true">
                {formatWeekdayTime(when)}
              </span>
            </label>
            <input
              id={sliderId}
              type="range"
              min={0}
              max={field.times.length - 1}
              value={shownHour}
              aria-valuetext={`${formatDay(when)} ${formatTime(when)}`}
              onChange={(e) => setHour(Number(e.target.value))}
            />
            <div className="wind-scale" role="img" aria-label={scale.label}>
              <div className="wind-scale-bar">
                {WIND_COLORS.map((c) => (
                  <span key={c} style={{ background: c }} />
                ))}
              </div>
              <div className="wind-scale-labels">
                {scale.breaks.map((b, i) => (
                  <span key={b} style={{ left: `${((i + 1) * 100) / WIND_COLORS.length}%` }}>
                    {b}
                  </span>
                ))}
                <span className="wind-scale-unit">{scale.unit}</span>
              </div>
            </div>
            <p className="wind-credit">
              <WeatherCredit source="open-meteo" />
            </p>
          </>
        ) : (
          query.isError ? (
            <WeatherUnavailable
              compact
              title={t('map.windUnavailable')}
              error={query.error}
              onRetry={() => void query.refetch()}
              retrying={query.isFetching}
            />
          ) : (
            <p className="wind-note" role="status">
              {t('map.windLoading')}
            </p>
          )
        )}
      </div>
    </>
  )
}
