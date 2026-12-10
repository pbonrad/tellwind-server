import type { Pool } from '../db.ts'

/** A reverse-geocoded place. `country` is the ISO 3166-1 alpha-2 code. */
export interface Place {
  name: string
  state?: string
  country: string
}

export interface Geocoder {
  /** Nearest place, or null if there is none (e.g. far out at sea). Throws on transient failures. */
  reverse(lat: number, lon: number): Promise<{ place: Place | null; raw: unknown }>
}

interface PendingLookup {
  tbl: 'tracks' | 'planned_routes'
  id: string
  side: 'start' | 'end'
  lat: number
  lon: number
  key: string
}

/**
 * Looks up start places of all tracks, end places of finished tracks and both ends of planned routes whose
 * endpoint has no place yet (or moved to other rounded coordinates). Results are cached by rounded coordinates
 * (~1 km), so rebuilt or nearby tracks cost no extra API calls. Stops at the first failure;
 * the next run retries.
 */
export async function geocodePending(
  pool: Pool,
  geocoder: Geocoder,
  opts: { finishedBefore: Date; limit?: number },
): Promise<{ lookedUp: number; apiCalls: number }> {
  const key = (col: string) =>
    `round(ST_Y(${col}::geometry)::numeric, 2)::text || ',' || round(ST_X(${col}::geometry)::numeric, 2)::text`
  const { rows } = await pool.query<PendingLookup>(
    `WITH t AS (
       SELECT id, start_place_key, end_place_key, start_place_edited, end_place_edited,
              (ended OR end_ts < $1) AS finished,
              ST_Y(start_position::geometry) AS slat, ST_X(start_position::geometry) AS slon,
              ST_Y(end_position::geometry) AS elat, ST_X(end_position::geometry) AS elon,
              ${key('start_position')} AS skey, ${key('end_position')} AS ekey
         FROM tracks
     )
     SELECT 'tracks' AS tbl, id::text, 'start' AS side, slat AS lat, slon AS lon, skey AS key FROM t
      WHERE NOT start_place_edited AND start_place_key IS DISTINCT FROM skey
     UNION ALL
     SELECT 'tracks', id::text, 'end', elat, elon, ekey FROM t
      WHERE NOT end_place_edited AND finished AND end_place_key IS DISTINCT FROM ekey
     UNION ALL
     SELECT 'planned_routes', id::text, 'start', ST_Y(start_position::geometry), ST_X(start_position::geometry), ${key('start_position')}
       FROM planned_routes WHERE NOT start_place_edited AND start_place_key IS DISTINCT FROM ${key('start_position')}
     UNION ALL
     SELECT 'planned_routes', id::text, 'end', ST_Y(end_position::geometry), ST_X(end_position::geometry), ${key('end_position')}
       FROM planned_routes WHERE NOT end_place_edited AND end_place_key IS DISTINCT FROM ${key('end_position')}
     LIMIT $2`,
    [opts.finishedBefore, opts.limit ?? 50],
  )

  let apiCalls = 0
  for (const job of rows) {
    const cached = await pool.query<{ result: Place | null }>('SELECT result FROM geocode_cache WHERE key = $1', [job.key])
    let place: Place | null
    if (cached.rowCount) {
      place = cached.rows[0]!.result
    } else {
      apiCalls++
      place = (await geocoder.reverse(job.lat, job.lon)).place
      await pool.query('INSERT INTO geocode_cache (key, result) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [
        job.key,
        place === null ? null : JSON.stringify(place),
      ])
    }
    const col = job.side === 'start' ? 'start' : 'end'
    await pool.query(`UPDATE ${job.tbl} SET ${col}_place = $2, ${col}_place_key = $3 WHERE id = $1`, [
      job.id,
      place === null ? null : JSON.stringify(place),
      job.key,
    ])
  }
  return { lookedUp: rows.length, apiCalls }
}

/**
 * The place at a position for the home harbour: the cache or the geocoder (as for track ends),
 * else the name the boat's tracks starting or ending within `radius` m have; null when nothing is known.
 * Never throws: a failed lookup just falls back.
 */
export async function placeAt(pool: Pool, geocoder: Geocoder | undefined, boatId: string, lat: number, lon: number, radius: number): Promise<Place | null> {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`
  try {
    const cached = await pool.query<{ result: Place | null }>('SELECT result FROM geocode_cache WHERE key = $1', [key])
    if (cached.rows[0]?.result) return cached.rows[0].result
    if (geocoder && !cached.rowCount) {
      const place = (await geocoder.reverse(lat, lon)).place
      await pool.query('INSERT INTO geocode_cache (key, result) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, place === null ? null : JSON.stringify(place)])
      if (place) return place
    }
  } catch {
    // no network or no key: the tracks' names below
  }
  const { rows } = await pool.query<{ place: Place }>(
    `SELECT place FROM (
       SELECT start_place AS place, start_position AS pos FROM tracks WHERE boat_id = $4 AND start_place IS NOT NULL
       UNION ALL SELECT end_place, end_position FROM tracks WHERE boat_id = $4 AND end_place IS NOT NULL) e
      WHERE ST_DWithin(e.pos, ST_MakePoint($2, $1)::geography, $3)
      GROUP BY place ORDER BY count(*) DESC LIMIT 1`,
    [lat, lon, radius, boatId],
  )
  return rows[0]?.place ?? null
}
