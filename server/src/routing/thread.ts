import { parentPort, workerData } from 'node:worker_threads'
import { createPool } from '../db.ts'
import { objectsIn } from '../registers/register.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import { SeamapTiles, tileSource } from '../seamap/tiles.ts'
import { Depths, type GetSeamap } from '../seascape/along.ts'
import { depthsOf } from '../seascape/routes.ts'
import { SeascapeTiles } from '../seascape/tiles.ts'
import { suggestRoutes } from './suggest.ts'
import type { SuggestedRoutes, ThreadData } from './suggester.ts'

/**
 * One suggestion in a thread of its own (suggester.ts): the search takes a second or more and up to 350 MB, which are free
 * again once the thread has ended. With its own database connections: the tiles stay in the shared tables.
 */
const { job, databaseUrl, seascapeUrl, seamapUrl } = workerData as ThreadData
const pool = createPool(databaseUrl)
try {
  const tiles = SeascapeTiles.from(pool, seascapeUrl)
  const marks = seamapUrl ? new SeamapTiles({ pool, source: tileSource(seamapUrl) }) : null
  const seamap: GetSeamap | undefined = marks ? (wanted, signal) => marks.get(wanted, new Date(), signal) : undefined
  const found = await suggestRoutes(job.from, job.to, {
    tiles,
    draft: job.draft,
    airHeight: job.airHeight,
    beam: job.beam,
    seamap,
    waterways: marks ? (wanted, signal) => marks.get(wanted, new Date(), signal, WATERWAYS_ZOOM) : undefined,
    register: marks ? (box) => objectsIn(pool, box) : undefined,
  })
  let answer: SuggestedRoutes = { status: found.status, routes: [], moved: [0, 0], blockers: ('blockers' in found && found.blockers) || [] }
  if ('routes' in found) {
    const depths = new Depths(tiles, seamap)
    const routes = []
    for (const r of found.routes) routes.push({ ...r, depths: depthsOf(await depths.along(r.line), r.line, job.draft) })
    // looked for through shallow water, but the line found stays clear of it
    const deep = routes.every((r) => !r.depths.tooShallow)
    answer = { ...answer, status: found.status === 'shallow' && deep ? 'ok' : found.status, routes, moved: found.moved }
  }
  parentPort!.postMessage({ found: answer })
} finally {
  await pool.end()
}
