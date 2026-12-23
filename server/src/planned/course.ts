import { randomUUID } from 'node:crypto'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { trySetDestination } from './destination.ts'

/**
 * The course the boat's Signal K follows (release 0.26, owner's decisions 2026-12-23): reported by the plugin, and
 * started or stopped by a command it fetches (planned/signalk.ts). Tellwind never engages a pilot, never replaces a
 * plotter's course and changes nothing while the pilot is in track mode. The plugin decides, with what it sees on board;
 * the checks here only answer sooner.
 */

/** A command not carried out by then is void: a press must not turn the boat hours later. */
const COMMAND_TTL = 2 * 60_000
/** The plugin asks for the plan at least every minute. */
const REACHABLE = 2 * 60_000
/** Reports come once a minute; older numbers are not shown. */
const FRESH = 5 * 60_000
/** How long a refused command is explained. */
const PROBLEM_SHOWN = 10 * 60_000

export type CommandResult =
  | 'started' | 'stopped' | 'disabled' | 'expired' | 'no_position' | 'not_near' | 'pilot_in_track_mode' | 'pilot_mode_unknown' | 'plotter_course'
  | 'other_course' | 'unknown_route' | 'failed'

/** As in contract/ingest.yaml (BoatCourseReport); routeId = the route's id on board. */
export interface CourseReport {
  control: boolean
  pilotInTrackMode: boolean
  pilotModeUnknown: boolean
  course: {
    source: 'signalk' | 'plotter'
    routeId: string | null
    reverse: boolean
    pointIndex: number | null
    pointTotal: number | null
    position: { latitude: number; longitude: number } | null
    name: string | null
    distance: number | null
    timeToGo: number | null
  } | null
  command: { id: string; result: CommandResult } | null
}

interface StoredCommand {
  id: string
  action: 'start' | 'stop'
  routeId: string | null
  reverse: boolean
  replace: boolean
}

interface Row {
  seen_at: Date | null
  report: CourseReport | null
  reported_at: Date | null
  command: StoredCommand | null
  command_at: Date | null
  result: CommandResult | null
  result_at: Date | null
}

export interface CourseDto {
  /** Course control is switched on in the plugin's settings on the boat. */
  control: boolean
  /** The plugin answers now, so a command arrives within seconds. */
  reachable: boolean
  pilotInTrackMode: boolean
  pilotModeUnknown: boolean
  following: {
    source: 'signalk' | 'plotter'
    /** One of the boat's routes; null: another one, or a single point. */
    routeId: string | null
    reverse: boolean
    /** The next waypoint, counted from 1 in the direction sailed. */
    point: number | null
    pointTotal: number | null
    name: string | null
    position: { latitude: number; longitude: number } | null
    /** To the next waypoint (m, s); null when the report is too old. */
    distance: number | null
    timeToGo: number | null
    asOf: string
  } | null
  pending: 'start' | 'stop' | null
  /** Why the last command was not carried out; until the course on board changes. */
  problem: Exclude<CommandResult, 'started' | 'stopped'> | null
}

const age = (d: Date | null, now: Date) => (d ? now.getTime() - d.getTime() : Infinity)

/** The plugin, last heard then, answers now. */
export const reachable = (seenAt: Date | null, now: Date): boolean => age(seenAt, now) < REACHABLE

async function read(pool: Pool, boatId: string): Promise<Row | undefined> {
  const { rows } = await pool.query<Row>(
    `SELECT c.seen_at, c.report, c.reported_at, c.command, c.command_at, c.result, c.result_at
       FROM boat_course c JOIN boats b ON b.id = c.boat_id WHERE c.boat_id = $1 AND b.source = 'signalk'`,
    [boatId],
  )
  return rows[0]
}

const openCommand = (r: Row, now: Date) => (r.command && !r.result && age(r.command_at, now) < COMMAND_TTL ? r.command : null)

/** The boat's route with this id on board. */
async function routeOnBoard(pool: Pool, boatId: string, signalkId: string | null | undefined): Promise<string | null> {
  if (!signalkId) return null
  const { rows } = await pool.query<{ id: string }>('SELECT id::text FROM planned_routes WHERE boat_id = $1 AND signalk_id = $2', [boatId, signalkId])
  return rows[0]?.id ?? null
}

export async function getCourse(pool: Pool, boatId: string, now = new Date()): Promise<CourseDto | null> {
  const r = await read(pool, boatId)
  if (!r?.report || !r.reported_at) return null
  const c = r.report.course
  const fresh = age(r.reported_at, now) < FRESH
  const refused = r.result && r.result !== 'started' && r.result !== 'stopped' && age(r.result_at, now) < PROBLEM_SHOWN ? r.result : null
  const expired = r.command && !r.result && age(r.command_at, now) >= COMMAND_TTL && age(r.command_at, now) < PROBLEM_SHOWN
  return {
    control: r.report.control,
    reachable: reachable(r.seen_at, now),
    pilotInTrackMode: r.report.pilotInTrackMode,
    pilotModeUnknown: r.report.pilotModeUnknown,
    following: c && {
      source: c.source,
      routeId: await routeOnBoard(pool, boatId, c.routeId),
      reverse: c.reverse,
      point: c.pointIndex === null ? null : c.pointIndex + 1,
      pointTotal: c.pointTotal,
      name: c.name,
      position: fresh ? c.position : null,
      distance: fresh ? c.distance : null,
      timeToGo: fresh ? c.timeToGo : null,
      asOf: r.reported_at.toISOString(),
    },
    pending: openCommand(r, now)?.action ?? null,
    problem: refused ?? (expired ? 'expired' : null),
  }
}

/**
 * The plugin was heard: it can be reached. `tracks`: it answers searches for tracks (contract 2.4); `routes`: it shares
 * routes and takes commands for the course.
 */
export async function noteSeen(pool: Pool, boatId: string, can: { tracks: boolean; routes: boolean }): Promise<void> {
  await pool.query(
    `INSERT INTO boat_course AS c (boat_id, seen_at, tracks_seen_at) VALUES ($1, CASE WHEN $2 THEN now() END, CASE WHEN $3 THEN now() END)
     ON CONFLICT (boat_id) DO UPDATE SET seen_at = coalesce(EXCLUDED.seen_at, c.seen_at), tracks_seen_at = EXCLUDED.tracks_seen_at`,
    [boatId, can.routes, can.tracks],
  )
}

/**
 * Stores what the boat follows. A route of the boat started on board becomes the destination (owner's decision). Only
 * when the route or its direction changed: a destination removed in Tellwind while the course goes on stays removed.
 */
export async function storeReport(pool: Pool, boatId: string, report: CourseReport): Promise<void> {
  const { control, pilotInTrackMode, pilotModeUnknown, course, command } = report
  const { rows } = await pool.query<{ before: CourseReport | null }>(
    `WITH old AS (SELECT report FROM boat_course WHERE boat_id = $1),
     saved AS (
       INSERT INTO boat_course AS c (boat_id, seen_at, report, reported_at) VALUES ($1, now(), $2, now())
       ON CONFLICT (boat_id) DO UPDATE SET seen_at = now(), report = $2, reported_at = now(),
         result = CASE WHEN c.command->>'id' = $3 AND c.result IS NULL THEN $4 ELSE c.result END,
         result_at = CASE WHEN c.command->>'id' = $3 AND c.result IS NULL THEN now() ELSE c.result_at END)
     SELECT (SELECT report FROM old) AS before`,
    [boatId, JSON.stringify({ control, pilotInTrackMode, pilotModeUnknown, course, command: null }), command?.id ?? null, command?.result ?? null],
  )
  const before = rows[0]?.before?.course
  const followed = (c: CourseReport['course'] | undefined) => (c ? `${c.source} ${c.routeId} ${c.reverse}` : '')
  if (!command && followed(before) !== followed(course)) {
    // changed on board since: why an earlier press did nothing no longer matters
    await pool.query(
      `UPDATE boat_course SET command = NULL, command_at = NULL, result = NULL, result_at = NULL
        WHERE boat_id = $1 AND (result IS NOT NULL OR command_at < now() - $2 * interval '1 ms')`,
      [boatId, COMMAND_TTL],
    )
  }
  if (!course?.routeId || (before?.routeId === course.routeId && before.reverse === course.reverse)) return
  const routeId = await routeOnBoard(pool, boatId, course.routeId)
  // refused away from the route or at its end: the course is only shown then
  if (routeId) await trySetDestination(pool, boatId, routeId, course.reverse)
}

const conflict = (message: string) => new HttpError(409, 'conflict', message)

async function command(pool: Pool, boatId: string, c: Omit<StoredCommand, 'id'>): Promise<void> {
  const r = await read(pool, boatId)
  if (!r?.report?.control) throw conflict('Course control is switched off in the plugin on the boat')
  if (age(r.seen_at, new Date()) >= REACHABLE) throw conflict('The boat cannot be reached')
  if (r.report.pilotInTrackMode) throw conflict('The pilot is in Track mode; put it in standby first')
  if (c.action === 'start' && r.report.pilotModeUnknown) throw conflict("The pilot's mode is unknown on the boat")
  if (r.report.course?.source === 'plotter') throw conflict('The plotter follows its own course; stop it there first')
  await pool.query('UPDATE boat_course SET command = $2, command_at = now(), result = NULL, result_at = NULL WHERE boat_id = $1', [
    boatId,
    JSON.stringify({ id: randomUUID(), ...c }),
  ])
}

/** Asks the boat to follow a route. `replace`: also when Signal K follows something else. */
export async function startCourse(pool: Pool, boatId: string, routeId: string, reverse: boolean, replace: boolean): Promise<void> {
  const { rows } = await pool.query<{ id: string }>('SELECT signalk_id::text AS id FROM planned_routes WHERE boat_id = $1 AND id = $2', [
    boatId,
    /^\d{1,18}$/.test(routeId) ? routeId : '0',
  ])
  if (!rows[0]) throw new HttpError(404, 'not_found', 'Unknown route')
  await command(pool, boatId, { action: 'start', routeId: rows[0].id, reverse, replace })
}

export const stopCourse = (pool: Pool, boatId: string): Promise<void> => command(pool, boatId, { action: 'stop', routeId: null, reverse: false, replace: false })

/** The command the plugin is to carry out, with the time left. */
export async function commandFor(pool: Pool, boatId: string, now = new Date()): Promise<(StoredCommand & { expiresInSeconds: number }) | null> {
  const r = await read(pool, boatId)
  const c = r && openCommand(r, now)
  return c ? { ...c, expiresInSeconds: Math.max(0, Math.floor((COMMAND_TTL - age(r.command_at, now)) / 1000)) } : null
}
