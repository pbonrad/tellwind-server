import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { weatherAt, withObservedTrend, type WeatherNow } from '../weather/now.ts'
import type { Feed, LiveHub } from '../live/hub.ts'
import { RateLimiter } from '../rate-limit.ts'
import { resolveShare, sharedTrack, sharedView } from '../shares/shares.ts'
import { getSeries, parsePaths } from './series.ts'
import { trackWeather, type TrackTides } from '../tracks/weather.ts'
import { streamFeed } from './sse.ts'

export interface SharedOptions {
  pool: Pool
  hub: LiveHub
  pingMs?: number
  /** Requests per minute per IP on the public endpoints. */
  perMinute?: number
  /** Names the place where the boat lies (mooring mode). */
  geocoder?: Geocoder
  /** Weather and forecast where the boat lies (mooring mode). */
  weatherNow?: WeatherNow
  /** High and low water at a track's harbours (0.20). */
  trackTides?: TrackTides
}

/** Public, read-only pages behind share links (no login). */
export async function sharedRoutes(app: FastifyInstance, opts: SharedOptions): Promise<void> {
  const { pool, hub } = opts
  const limiter = new RateLimiter(opts.perMinute ?? 120)

  const limit = async (req: FastifyRequest) => {
    const retryAfter = limiter.hit(req.ip)
    if (retryAfter !== undefined) {
      throw new HttpError(429, 'rate_limited', 'Too many requests', { 'Retry-After': String(retryAfter) })
    }
  }
  const notFound = () => new HttpError(404, 'not_found', 'Unknown or expired link')

  app.get('/api/v1/shared/:token', { onRequest: limit }, async (req) => {
    const share = await resolveShare(pool, (req.params as { token: string }).token)
    const view = share && (await sharedView(pool, share, undefined, opts.geocoder))
    if (!view) throw notFound()
    return view
  })

  // the weather where the boat is now: in mooring mode of a current trip, or while the view is live with a
  // position inside the window (only then: it tells where the boat is, which the page shows anyway)
  app.get('/api/v1/shared/:token/weather', { onRequest: limit }, async (req) => {
    const share = await resolveShare(pool, (req.params as { token: string }).token)
    const view = share && (await sharedView(pool, share, undefined, opts.geocoder))
    const position = view?.mooring?.position ?? (view?.live ? view.latest?.position : null)
    if (!share || !position) throw notFound()
    const at = { latitude: position.latitude, longitude: position.longitude }
    return withObservedTrend(pool, share.boat_id, await weatherAt(opts.weatherNow, at, req.log))
  })

  // A track's own page: only when the link lets visitors open tracks, only tracks the view shows.
  const trackFor = async (req: FastifyRequest) => {
    const { token, trackId } = req.params as { token: string; trackId: string }
    const share = await resolveShare(pool, token)
    const track = share && (await sharedTrack(pool, share, trackId))
    if (!share || !track) throw notFound()
    return { share, track }
  }

  app.get('/api/v1/shared/:token/tracks/:trackId', { onRequest: limit }, async (req) => (await trackFor(req)).track)

  app.get('/api/v1/shared/:token/tracks/:trackId/records', { onRequest: limit }, async (req) => {
    const { share, track } = await trackFor(req)
    const q = req.query as { paths?: string; maxPoints?: string }
    const paths = parsePaths(q.paths)
    if (paths.some((p) => p.startsWith('electrical.'))) throw new HttpError(400, 'bad_request', 'paths: electrical values are not shared')
    const maxPoints = q.maxPoints === undefined ? 300 : Number(q.maxPoints)
    if (!Number.isInteger(maxPoints) || maxPoints < 10 || maxPoints > 1000) throw new HttpError(400, 'bad_request', 'maxPoints: integer 10–1000')
    // exactly the track's time [start, end]: nothing from before or after it
    const from = new Date(track.start.ts)
    const to = new Date(Date.parse(track.end.ts) + 1)
    return getSeries(pool, share.boat_id, from, to, paths, maxPoints)
  })

  // The track's weather like on the owner's track page (0.20): its level and alerts are the track's own, not the
  // boat's weather warnings (those stay owner-only); only the track's time, as the track itself.
  app.get('/api/v1/shared/:token/tracks/:trackId/weather', { onRequest: limit }, async (req) => {
    const { share, track } = await trackFor(req)
    return trackWeather(pool, share.boat_id, track, opts.trackTides)
  })

  app.get('/api/v1/shared/:token/events', { onRequest: limit }, async (req, reply) => {
    const { token } = req.params as { token: string }
    const share = await resolveShare(pool, token)
    const view = share && (await sharedView(pool, share, undefined, opts.geocoder))
    if (!share || !view) throw notFound()
    if (!view.live) throw new HttpError(409, 'not_live', 'Not live: the trip is not current or the track has ended')

    const feed: Feed = {
      key: `share:${token}`,
      load: async () => {
        const current = await resolveShare(pool, token) // deleted or expired: ends the stream
        const v = current && (await sharedView(pool, current, undefined, opts.geocoder))
        return v ? ({ ...v } as Record<string, unknown>) : undefined
      },
      // `live` last: when it turns false the other final changes have gone out already
      sections: ['trip', 'summary', 'tracks', 'track', 'status', 'latest', 'weather', 'trackDetails', 'mooring', 'destination', 'plan', 'live', 'motoring'],
      initialEvent: 'shared',
    }
    await streamFeed(req, reply, {
      hub,
      boatId: share.boat_id,
      feed,
      pingMs: opts.pingMs ?? 25_000,
      stillValid: async () => (await resolveShare(pool, token)) !== undefined,
      endAfter: (event, data) => event === 'live' && data === false,
    })
  })
}
