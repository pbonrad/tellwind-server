import { parentPort, workerData } from 'node:worker_threads'
import { createPool } from '../db.ts'
import { SeamapTiles, tileSource } from '../seamap/tiles.ts'
import { Depths } from '../seascape/along.ts'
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
  const seamap = seamapUrl ? new SeamapTiles({ pool, source: tileSource(seamapUrl) }) : null
  const found = await suggestRoutes(job.from, job.to, {
    tiles,
    draft: job.draft,
    ...(seamap ? { seamap: (wanted, signal) => seamap.get(wanted, new Date(), signal) } : {}),
  })
  let answer: SuggestedRoutes = { status: found.status, routes: [], moved: [0, 0] }
  if ('routes' in found) {
    const depths = new Depths(tiles)
    const routes = []
    for (const r of found.routes) routes.push({ ...r, depths: depthsOf(await depths.along(r.line), r.line, job.draft) })
    answer = { status: found.status, routes, moved: found.moved }
  }
  parentPort!.postMessage({ found: answer })
} finally {
  await pool.end()
}
