import { Map as MapLibreMap } from 'maplibre-gl'
import { BufferTarget, CanvasSource, getFirstEncodableVideoCodec, Mp4OutputFormat, Output, QUALITY_HIGH, WebMOutputFormat } from 'mediabunny'
import type { LineString, Track } from '../api/schema.gen.ts'
import { PATHS, trackRoute, value } from '../dashboard/values.ts'
import { formatDate, formatTime } from '../format/time.ts'
import { formatSpeed, formatWindSpeed } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { addBorders } from '../map/borders.ts'
import { MAP_COLORS, MAP_STYLES, SEAMARK_ATTRIBUTION, SEAMARK_TILES, type MapStyleKey } from '../map/mapStyle.ts'
import { frameAt, type Frame, type Replay } from './replay.ts'

/** 16:9 Full HD: the map is laid out like a 1280 × 720 screen and drawn 1.5 times as sharp. */
export const VIDEO = { width: 1920, height: 1080, fps: 30, layoutWidth: 1280, layoutHeight: 720 } as const
const SCALE = VIDEO.width / VIDEO.layoutWidth

/** The track still at its start and at its end (seconds), part of the chosen length. */
const HOLD_START = 1
const HOLD_END = 2

export interface VideoOptions {
  /** Length of the video in seconds. */
  seconds: number
  style: MapStyleKey
  boatName: string
  /** The route still to come, dashed. */
  ghost: boolean
  /** The box with route, date, time, speed and wind. */
  caption: boolean
  signal?: AbortSignal
  onProgress?: (done: number) => void
}

export interface VideoResult {
  blob: Blob
  fileName: string
}

/** The replay time of each video frame: still at the start, the track at an even pace, still at the end. */
export function frameTimes(replay: Pick<Replay, 'start' | 'end'>, seconds: number, fps: number = VIDEO.fps): number[] {
  const total = Math.max(1, Math.round(seconds * fps))
  const hold = seconds >= 8 ? { start: HOLD_START * fps, end: HOLD_END * fps } : { start: 0, end: 0 }
  const moving = Math.max(2, total - hold.start - hold.end)
  const times: number[] = []
  for (let k = 0; k < total; k++) {
    const m = Math.min(moving - 1, Math.max(0, k - hold.start))
    times.push(replay.start + ((replay.end - replay.start) * m) / (moving - 1))
  }
  return times
}

/** "tellwind-2026-11-28-marstal-sonderborg.mp4" */
export function videoFileName(track: Pick<Track, 'start' | 'end' | 'ended'>, extension: string): string {
  const slug = (s: string) =>
    s
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ø/gi, 'o')
      .replace(/æ/gi, 'ae')
      .replace(/å/gi, 'a')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  const name = (end: Pick<Track, 'start'>['start']) => slug(end.place?.name ?? '') || 'position'
  return `tellwind-${track.start.ts.slice(0, 10)}-${name(track.start)}-${name(track.end)}.${extension}`
}

/** The text of an attribution (HTML with links and entities such as &copy;); DOMParser runs nothing. */
const stripTags = (html: string) => (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim()

/** A map nobody sees, in the video's size, showing the whole track; resolves once every tile is drawn. */
async function wholeTrackMap(geometry: LineString, style: MapStyleKey, withCaption: boolean, signal?: AbortSignal) {
  const container = document.createElement('div')
  container.style.cssText = `position:fixed;left:-20000px;top:0;width:${VIDEO.layoutWidth}px;height:${VIDEO.layoutHeight}px;`
  container.setAttribute('aria-hidden', 'true')
  document.body.append(container)
  const map = new MapLibreMap({
    container,
    style: MAP_STYLES[style].style,
    pixelRatio: SCALE,
    interactive: false,
    attributionControl: false,
    fadeDuration: 0,
    canvasContextAttributes: { preserveDrawingBuffer: true },
  })
  const cleanup = () => {
    map.remove()
    container.remove()
  }
  try {
    await new Promise<void>((resolve, reject) => {
      map.once('load', () => resolve())
      map.once('error', (e) => reject(e.error ?? new Error('map failed')))
      signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    addBorders(map, style)
    if (MAP_STYLES[style].seamarks) {
      map.addSource('seamarks', { type: 'raster', tiles: [SEAMARK_TILES], tileSize: 256, maxzoom: 18, attribution: SEAMARK_ATTRIBUTION })
      map.addLayer({ id: 'seamarks', type: 'raster', source: 'seamarks', minzoom: 9, paint: { 'raster-opacity': 0.9 } })
    }
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [x, y] of geometry.coordinates) {
      minX = Math.min(minX, x!)
      minY = Math.min(minY, y!)
      maxX = Math.max(maxX, x!)
      maxY = Math.max(maxY, y!)
    }
    // room for the caption top left (when shown) and the credits at the bottom
    map.fitBounds([minX, minY, maxX, maxY], { padding: { top: withCaption ? 150 : 80, bottom: 70, left: 80, right: 80 }, maxZoom: 14, animate: false })
    await new Promise<void>((resolve) => map.once('idle', () => resolve()))
    // the credits as the map shows them (a vector source gets its own from its TileJSON once loaded)
    const attribution = [
      ...new Set(
        Object.keys(map.getStyle().sources)
          .map((id) => {
            const a = (map.getSource(id) as { attribution?: unknown } | undefined)?.attribution
            return typeof a === 'string' ? stripTags(a) : ''
          })
          .filter(Boolean),
      ),
    ].join(' · ')
    // the map stays as it is for the whole video: one picture of it
    const base = document.createElement('canvas')
    base.width = VIDEO.width
    base.height = VIDEO.height
    base.getContext('2d')!.drawImage(map.getCanvas(), 0, 0, VIDEO.width, VIDEO.height)
    const project = (lon: number, lat: number): [number, number] => {
      const p = map.project([lon, lat])
      return [p.x * SCALE, p.y * SCALE]
    }
    return { base, project, attribution, cleanup }
  } catch (err) {
    cleanup()
    throw err
  }
}

type Project = (lon: number, lat: number) => [number, number]

function path(ctx: CanvasRenderingContext2D, points: Array<[number, number]>) {
  ctx.beginPath()
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
}

function pin(ctx: CanvasRenderingContext2D, [x, y]: [number, number], color: string) {
  // the app's map pin: a drop with a white dot, its tip on the spot
  const s = SCALE
  ctx.save()
  ctx.translate(x, y)
  ctx.fillStyle = color
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 2 * s
  ctx.beginPath()
  ctx.moveTo(0, 0)
  ctx.bezierCurveTo(-4 * s, -9 * s, -11 * s, -14 * s, -11 * s, -22 * s)
  ctx.arc(0, -22 * s, 11 * s, Math.PI, 0)
  ctx.bezierCurveTo(11 * s, -14 * s, 4 * s, -9 * s, 0, 0)
  ctx.fill()
  ctx.stroke()
  ctx.fillStyle = '#ffffff'
  ctx.beginPath()
  ctx.arc(0, -22 * s, 4.5 * s, 0, 2 * Math.PI)
  ctx.fill()
  ctx.restore()
}

function boat(ctx: CanvasRenderingContext2D, [x, y]: [number, number], direction: number | null) {
  const s = SCALE
  ctx.save()
  ctx.translate(x, y)
  if (direction !== null) ctx.rotate(direction)
  ctx.fillStyle = MAP_COLORS.boat
  ctx.strokeStyle = '#ffffff'
  ctx.lineWidth = 2.5 * s
  ctx.lineJoin = 'round'
  if (direction === null) {
    ctx.beginPath()
    ctx.arc(0, 0, 8 * s, 0, 2 * Math.PI)
  } else {
    // the app's boat marker: an arrow 32 px tall, pointing where the boat heads
    ctx.beginPath()
    ctx.moveTo(0, -13 * s)
    ctx.lineTo(9 * s, 11 * s)
    ctx.lineTo(0, 6 * s)
    ctx.lineTo(-9 * s, 11 * s)
    ctx.closePath()
  }
  ctx.stroke()
  ctx.fill()
  ctx.restore()
}

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

/** Top left: the route, date and boat; the time of day; speed and true wind at that moment. */
function caption(ctx: CanvasRenderingContext2D, frame: Frame, track: Track, boatName: string) {
  const s = SCALE
  const x = 24 * s
  const y = 24 * s
  const latest = frame.latest ?? undefined
  const sog = value(latest, PATHS.sog)
  const tws = value(latest, PATHS.tws) ?? frame.weather?.windSpeed ?? null
  const title = trackRoute(track)
  const sub = `${boatName} · ${formatDate(track.start.ts)}`
  const time = formatTime(new Date(frame.ms))
  const stats: Array<[string, string]> = [
    [t('dash.sog.short'), formatSpeed(sog)],
    [t('dash.trueWind'), formatWindSpeed(tws)],
  ]

  ctx.font = `650 ${20 * s}px ${FONT}`
  const titleW = ctx.measureText(title).width
  ctx.font = `${15 * s}px ${FONT}`
  const subW = ctx.measureText(sub).width
  const w = Math.max(titleW, subW, 300 * s) + 32 * s
  const h = 128 * s

  ctx.save()
  ctx.shadowColor = 'rgba(15, 23, 42, 0.18)'
  ctx.shadowBlur = 16 * s
  ctx.shadowOffsetY = 4 * s
  ctx.fillStyle = 'rgba(255, 255, 255, 0.94)'
  roundRect(ctx, x, y, w, h, 12 * s)
  ctx.fill()
  ctx.restore()

  ctx.textBaseline = 'alphabetic'
  ctx.fillStyle = '#0f172a'
  ctx.font = `650 ${20 * s}px ${FONT}`
  ctx.fillText(title, x + 16 * s, y + 32 * s)
  ctx.fillStyle = '#475569'
  ctx.font = `${15 * s}px ${FONT}`
  ctx.fillText(sub, x + 16 * s, y + 54 * s)

  ctx.fillStyle = '#0f172a'
  ctx.font = `700 ${34 * s}px ${FONT}`
  ctx.fillText(time, x + 16 * s, y + 106 * s)
  let sx = x + 16 * s + ctx.measureText(time).width + 28 * s
  for (const [label, text] of stats) {
    ctx.fillStyle = '#0f172a'
    ctx.font = `650 ${22 * s}px ${FONT}`
    ctx.fillText(text, sx, y + 100 * s)
    const tw = ctx.measureText(text).width
    ctx.fillStyle = '#475569'
    ctx.font = `${13 * s}px ${FONT}`
    ctx.fillText(label, sx, y + 118 * s)
    sx += Math.max(tw, ctx.measureText(label).width) + 24 * s
  }
}

/** Bottom: Tellwind on the left, the map's credits on the right (required by the map's licences). */
function footer(ctx: CanvasRenderingContext2D, attribution: string) {
  const s = SCALE
  ctx.font = `${12 * s}px ${FONT}`
  const w = ctx.measureText(attribution).width + 16 * s
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)'
  roundRect(ctx, VIDEO.width - w - 12 * s, VIDEO.height - 30 * s, w, 22 * s, 4 * s)
  ctx.fill()
  ctx.fillStyle = '#334155'
  ctx.fillText(attribution, VIDEO.width - w - 4 * s, VIDEO.height - 14 * s)

  ctx.font = `650 ${15 * s}px ${FONT}`
  const brand = 'Tellwind'
  const bw = ctx.measureText(brand).width + 20 * s
  ctx.fillStyle = 'rgba(255, 255, 255, 0.85)'
  roundRect(ctx, 12 * s, VIDEO.height - 36 * s, bw, 26 * s, 4 * s)
  ctx.fill()
  ctx.fillStyle = MAP_COLORS.track
  ctx.fillText(brand, 22 * s, VIDEO.height - 17 * s)
}

/** One picture of the video: map, route still to come (dashed, optional), sailed line, pins, boat, caption (optional). */
export function paintFrame(
  ctx: CanvasRenderingContext2D,
  scene: { base: CanvasImageSource; project: Project; ghost: Array<[number, number]>; attribution: string },
  frame: Frame,
  track: Track,
  show: { boatName: string; ghost: boolean; caption: boolean },
  atEnd: boolean,
) {
  const s = SCALE
  ctx.drawImage(scene.base, 0, 0)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (show.ghost) {
    path(ctx, scene.ghost)
    ctx.strokeStyle = 'rgba(11, 92, 173, 0.35)'
    ctx.lineWidth = 3 * s
    ctx.setLineDash([6 * s, 6 * s])
    ctx.stroke()
    ctx.setLineDash([])
  }

  const sailed = frame.sailed.coordinates.map(([lon, lat]) => scene.project(lon!, lat!))
  if (sailed.length > 1) {
    path(ctx, sailed)
    ctx.strokeStyle = MAP_COLORS.casing
    ctx.globalAlpha = 0.85
    ctx.lineWidth = 7 * s
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.strokeStyle = MAP_COLORS.track
    ctx.lineWidth = 3.5 * s
    ctx.stroke()
  }

  pin(ctx, scene.project(track.start.position.longitude, track.start.position.latitude), MAP_COLORS.start)
  if (atEnd) pin(ctx, scene.project(track.end.position.longitude, track.end.position.latitude), MAP_COLORS.end)
  if (frame.position && !atEnd) boat(ctx, scene.project(frame.position.longitude, frame.position.latitude), frame.direction)

  if (show.caption) caption(ctx, frame, track, show.boatName)
  footer(ctx, scene.attribution)
}

/**
 * Renders the replay as a video, frame by frame (not in real time, so every frame is exact),
 * and encodes it in the browser: H.264 in MP4 where the browser can, else VP9 in WebM.
 */
export async function makeVideo(track: Track, replay: Replay, opts: VideoOptions): Promise<VideoResult> {
  const { signal } = opts
  const codec = await getFirstEncodableVideoCodec(['avc', 'vp9', 'av1'], { width: VIDEO.width, height: VIDEO.height })
  if (!codec) throw new Error(t('video.unsupported'))
  const mp4 = codec === 'avc'
  const scene = await wholeTrackMap(track.geometry, opts.style, opts.caption, signal)
  const canvas = document.createElement('canvas')
  canvas.width = VIDEO.width
  canvas.height = VIDEO.height
  const ctx = canvas.getContext('2d')!
  const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(), target: new BufferTarget() })
  try {
    const source = new CanvasSource(canvas, { codec, bitrate: QUALITY_HIGH, keyFrameInterval: 2 })
    output.addVideoTrack(source, { frameRate: VIDEO.fps })
    await output.start()
    const ghost = track.geometry.coordinates.map(([lon, lat]) => scene.project(lon!, lat!))
    const times = frameTimes(replay, opts.seconds)
    for (let k = 0; k < times.length; k++) {
      signal?.throwIfAborted()
      const ms = times[k]!
      paintFrame(ctx, { ...scene, ghost }, frameAt(replay, ms), track, opts, ms >= replay.end)
      await source.add(k / VIDEO.fps, 1 / VIDEO.fps)
      if (k % 15 === 0) {
        opts.onProgress?.(k / times.length)
        await new Promise((r) => setTimeout(r)) // let the page show the progress
      }
    }
    await output.finalize()
    opts.onProgress?.(1)
    const buffer = (output.target as BufferTarget).buffer!
    return {
      blob: new Blob([buffer], { type: mp4 ? 'video/mp4' : 'video/webm' }),
      fileName: videoFileName(track, mp4 ? 'mp4' : 'webm'),
    }
  } catch (err) {
    await output.cancel().catch(() => {})
    throw err
  } finally {
    scene.cleanup()
  }
}
