import { fromJsonSchema, McpServer } from '@modelcontextprotocol/server'
import type { FastifyBaseLogger } from 'fastify'
import { listTracks, SEARCH_LIMIT, searchTracks, sumEngine, type TrackDto, type TrackEndDto } from '../api/queries.ts'
import type { Pool } from '../db.ts'
import { levelName } from '../notify/messages.ts'
import type { Geocoder } from '../tracks/geocode.ts'
import { KNOT } from '../tracks/params.ts'
import { VERSION } from '../version.ts'
import type { WeatherNow } from '../weather/now.ts'
import { statusText, widgetStatus } from '../widget/status.ts'

export interface ToolDeps {
  pool: Pool
  weatherNow?: WeatherNow | undefined
  geocoder?: Geocoder | undefined
  log: FastifyBaseLogger
}

const DAY = 24 * 3600_000
const DEFAULT_DAYS = 30
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

const INSTRUCTIONS = `Tellwind is the logbook of one sailing boat. These tools only read: what the boat is doing now, and the tracks it has made.
Speeds are in knots, distances in nautical miles, times in UTC: convert them to the user's time zone.
The boat's data can be old, above all when it is offline: say how old it is.
Positions are place names; there are no coordinates. For planning, reviewing and the logbook, never for navigation.`

const round = (v: number, digits = 1) => Number(v.toFixed(digits))
const knots = (v: number | null) => (v === null ? null : round(v / KNOT))
const miles = (m: number) => round(m / 1852)
const hours = (s: number) => round(s / 3600)

/** Every field is named here: a track also holds its line and positions, which no assistant gets. */
const endOf = (e: TrackEndDto) => ({ time: e.ts, place: e.place?.name ?? null, country: e.place?.country ?? null, homeHarbour: e.home })
const engineOf = (e: TrackDto['engine']) =>
  e && { sailedNm: miles(e.sailDistance), sailedHours: hours(e.sailSeconds), motoredNm: miles(e.motorDistance), motoredHours: hours(e.motorSeconds) }
const trackOf = (t: TrackDto) => ({
  start: endOf(t.start),
  // under way the "end" is only the latest fix
  end: t.ended ? endOf(t.end) : null,
  underWay: !t.ended,
  distanceNm: miles(t.distance),
  hours: hours(t.durationSeconds),
  averageSpeedKn: knots(t.avgSpeed),
  topSpeedKn: knots(t.maxSpeed),
  trueWindKn: t.trueWind && { lowest: knots(t.trueWind.min), highest: knots(t.trueWind.max), gust: knots(t.trueWind.gust) },
  engine: engineOf(t.engine),
  level: t.level === null ? null : levelName(t.level),
  sailIndexPercent: t.sailIndex ? Math.round(t.sailIndex.sailIndex * 100) : null,
  description: t.description || null,
})

export interface TrackQuery {
  from?: string
  to?: string
  place?: string
  limit?: number
}

/** A question the assistant can put right; its text goes back to it. */
class QuestionError extends Error {}

const DATE = /^\d{4}-\d{2}-\d{2}$/
/** "2026-12-24" or a date-time with its zone; as an end, a date includes that day. */
function instant(name: string, text: string, end = false): Date {
  const ms = DATE.test(text) || /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(text) ? Date.parse(text) : NaN
  if (Number.isNaN(ms)) throw new QuestionError(`${name}: a date (2026-12-24) or a date and time with its zone (2026-12-24T18:00:00Z)`)
  return new Date(ms + (end && DATE.test(text) ? DAY : 0))
}

/** Tracks, newest first, with totals over all that match, also those the list leaves out. */
export async function trackList(pool: Pool, boatId: string, q: TrackQuery, now = new Date()) {
  const place = q.place?.trim()
  const to = q.to ? instant('to', q.to, true) : null
  let from = q.from ? instant('from', q.from) : null
  if (from && to && from >= to) throw new QuestionError('from must be before to')
  let found: TrackDto[]
  let searchCut = false
  if (place) {
    const all = await searchTracks(pool, boatId, place, now)
    searchCut = all.length >= SEARCH_LIMIT
    found = all.filter((t) => (!from || Date.parse(t.start.ts) >= from.getTime()) && (!to || Date.parse(t.start.ts) < to.getTime()))
  } else {
    from ??= new Date((to ?? now).getTime() - DEFAULT_DAYS * DAY)
    found = await listTracks(pool, boatId, from, to ?? new Date(now.getTime() + DAY), now)
  }
  const listed = found.slice(0, q.limit ?? DEFAULT_LIMIT)
  return {
    from: from?.toISOString() ?? null,
    to: to?.toISOString() ?? null,
    totals: {
      tracks: found.length,
      distanceNm: miles(found.reduce((s, t) => s + t.distance, 0)),
      hours: hours(found.reduce((s, t) => s + t.durationSeconds, 0)),
      engine: engineOf(sumEngine(found.map((t) => t.engine))),
    },
    ...(listed.length < found.length ? { note: `Only the newest ${listed.length} of ${found.length} tracks are listed; the totals count all of them.` } : {}),
    ...(searchCut ? { searchNote: `The search looks at the newest ${SEARCH_LIMIT} matches only: there may be older ones, which the totals leave out.` } : {}),
    tracks: listed.map(trackOf),
  }
}

const text = (...parts: string[]) => ({ content: parts.map((t) => ({ type: 'text' as const, text: t })) })
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }

const NO_ARGUMENTS = fromJsonSchema<Record<string, never>>({ type: 'object', properties: {}, additionalProperties: false })
const TRACK_QUERY = fromJsonSchema<TrackQuery>({
  type: 'object',
  additionalProperties: false,
  properties: {
    from: { type: 'string', description: 'Tracks that started at or after this: a date (2026-12-24, UTC) or a date and time with its zone.' },
    to: { type: 'string', description: 'Tracks that started before this; a date includes that whole day.' },
    place: { type: 'string', minLength: 2, maxLength: 100, description: 'Only tracks that start or end at a place with this in its name or region, or have it in their description.' },
    limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `At most this many tracks, the newest (default ${DEFAULT_LIMIT}). The totals count all.` },
  },
})

/** The MCP server of one boat, made for one request. */
export function boatServer(boatId: string, deps: ToolDeps): McpServer {
  const { pool, log } = deps
  const server = new McpServer({ name: 'tellwind', title: 'Tellwind', version: VERSION }, { instructions: INSTRUCTIONS })
  /** What went wrong inside stays in the log; the assistant learns only what it can do about it. */
  const answer = async (tool: string, make: () => Promise<ReturnType<typeof text>>) => {
    try {
      return await make()
    } catch (err) {
      if (err instanceof QuestionError) return { ...text(err.message), isError: true }
      log.error({ err, tool }, 'mcp tool failed')
      return { ...text('Something went wrong on the server, try again later.'), isError: true }
    }
  }

  server.registerTool(
    'get_boat_status',
    {
      title: 'Boat status',
      description:
        'What the boat is doing now: moored, sailing, motoring, waiting (for a lock or bridge) or offline, and where (place name); wind and weather there, the wind of the next 24 hours, warnings, the battery; under way also the destination, the distance to go and the time of arrival. `asOf` is when the boat was last heard of.',
      inputSchema: NO_ARGUMENTS,
      annotations: READ_ONLY,
    },
    () =>
      answer('get_boat_status', async () => {
        const status = await widgetStatus(pool, boatId, { weatherNow: deps.weatherNow, geocoder: deps.geocoder, log })
        return text(statusText(status), JSON.stringify(status))
      }),
  )
  server.registerTool(
    'list_tracks',
    {
      title: 'Tracks',
      description: `The boat's past passages and the one under way, newest first, with totals: when, from where to where, distance, duration, speed, wind, sailed or motored. Without dates: the last ${DEFAULT_DAYS} days, or with \`place\` all time.`,
      inputSchema: TRACK_QUERY,
      annotations: READ_ONLY,
    },
    (q) => answer('list_tracks', async () => text(JSON.stringify(await trackList(pool, boatId, q)))),
  )
  return server
}
