import { parentPort, workerData } from 'node:worker_threads'
import { createPool } from '../db.ts'
import { listingsIn } from '../registers/register.ts'
import { WATERWAYS_ZOOM } from '../seamap/waterways.ts'
import { SeamapTiles, tileSource } from '../seamap/tiles.ts'
import { Depths, type GetSeamap } from '../seascape/along.ts'
import { SeascapeTiles } from '../seascape/tiles.ts'
import { netherlandsSoundings } from '../soundings/netherlands.ts'
import { Soundings } from '../soundings/soundings.ts'
import { planLong } from './rough.ts'
import { suggestRoutes } from './suggest.ts'
import type { Task, TaskResults, ThreadData } from './suggester.ts'

/**
 * One task in a thread of its own (suggester.ts): a search takes seconds and up to 350 MB, which are free
 * again once the thread has ended. With its own database connections: the tiles stay in the shared tables.
 */
const { task, job, databaseUrl, seascapeUrl, soundings, seamapUrl } = workerData as ThreadData
const pool = createPool(databaseUrl)

async function run(): Promise<TaskResults[Task['kind']]> {
  const tiles = SeascapeTiles.from(pool, seascapeUrl, soundings ? new Soundings(pool, [netherlandsSoundings()]) : undefined)
  const marks = seamapUrl ? new SeamapTiles({ pool, source: tileSource(seamapUrl) }) : null
  const seamap: GetSeamap | undefined = marks ? (wanted, signal) => marks.get(wanted, new Date(), signal) : undefined
  if (task.kind === 'plan') return planLong(job.from, job.to, { tiles, draft: job.draft, seamap: marks ? (wanted, zoom) => marks.get(wanted, new Date(), undefined, zoom) : undefined })
  if (task.kind === 'depths') return new Depths(tiles, seamap).along(task.line)
  const found = await suggestRoutes(task.from, task.to, {
    tiles,
    draft: job.draft,
    airHeight: job.airHeight,
    beam: job.beam,
    seamap,
    waterways: marks ? (wanted, signal) => marks.get(wanted, new Date(), signal, WATERWAYS_ZOOM) : undefined,
    // out of service until then: by the time a boat setting out from the passage's own start can be there
    register: marks ? (box) => listingsIn(pool, box, job.from, job.speed) : undefined,
    sofar: (line) => parentPort!.postMessage({ line }),
  })
  const samples = []
  if (task.depths && 'routes' in found) for (const r of found.routes) samples.push(await new Depths(tiles, seamap).along(r.line))
  return { found, samples }
}

try {
  parentPort!.postMessage({ found: await run() })
} finally {
  await pool.end()
}
