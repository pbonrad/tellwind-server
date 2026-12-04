import type { FastifyInstance, FastifyRequest } from 'fastify'
import { currentUser, requireUser } from '../auth/routes.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { deleteImport, listImports, previewImport, runImport, type ImportOptions } from '../import/imports.ts'
import { IMPORT_FORMATS, type ImportFormat } from '../import/parse.ts'
import type { OutlierParams } from '../tracks/outliers.ts'
import { getUserBoat } from './queries.ts'

export interface ImportRouteOptions {
  pool: Pool
  /** Largest accepted file (bytes). */
  maxBytes: number
  outliers: OutlierParams
  /** After an import or undo: tracks worker, live dashboards. */
  onChanged: (boatId: string) => void
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

function options(q: Record<string, string | undefined>): ImportOptions {
  const fileName = q.fileName?.trim()
  if (!fileName || fileName.length > 255) throw new HttpError(400, 'bad_request', 'fileName required')
  if (q.format !== undefined && !(IMPORT_FORMATS as readonly string[]).includes(q.format)) {
    throw new HttpError(400, 'bad_request', `format: one of ${IMPORT_FORMATS.join(', ')}`)
  }
  const time = (name: 'from' | 'to') => {
    const v = q[name]
    if (v === undefined) return undefined
    if (!ISO.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, 'bad_request', `${name}: ISO 8601 date-time`)
    return new Date(v)
  }
  const from = time('from')
  const to = time('to')
  if (from && to && !(from < to)) throw new HttpError(400, 'bad_request', 'from must be before to')
  const minInterval = q.minInterval === undefined ? undefined : Number(q.minInterval)
  if (minInterval !== undefined && (!Number.isInteger(minInterval) || minInterval < 0 || minInterval > 3600)) {
    throw new HttpError(400, 'bad_request', 'minInterval: integer 0–3600 (seconds)')
  }
  return {
    fileName,
    ...(q.format ? { format: q.format as ImportFormat } : {}),
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    ...(minInterval !== undefined ? { minIntervalSeconds: minInterval } : {}),
  }
}

/** Imports from GPS files. Encapsulated: here every request body is read as raw bytes. */
export async function importRoutes(app: FastifyInstance, opts: ImportRouteOptions): Promise<void> {
  const { pool } = opts
  // the session is checked before the body is read: strangers can't make us take in 64 MiB files
  const auth = { onRequest: requireUser(pool), bodyLimit: opts.maxBytes }
  app.removeAllContentTypeParsers()
  app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: opts.maxBytes }, (_req, body, done) => done(null, body))

  // imports are the owner's: crew gets 403
  const boatFor = async (req: FastifyRequest) => {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Unknown boat')
    if (boat.role !== 'owner') throw new HttpError(403, 'forbidden', "Only the boat's owner can import")
    return boat
  }
  const file = (req: FastifyRequest) => {
    const body = req.body
    if (!Buffer.isBuffer(body) || body.length === 0) throw new HttpError(400, 'bad_request', 'the file is the request body')
    return body
  }

  app.get('/api/v1/boats/:boatId/imports', auth, async (req) => ({ imports: await listImports(pool, (await boatFor(req)).id) }))

  app.post('/api/v1/boats/:boatId/imports/preview', auth, async (req) => {
    const boat = await boatFor(req)
    return previewImport(pool, boat.id, file(req), { ...options(req.query as Record<string, string | undefined>), outliers: opts.outliers })
  })

  app.post('/api/v1/boats/:boatId/imports', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const imported = await runImport(pool, boat.id, file(req), { ...options(req.query as Record<string, string | undefined>), outliers: opts.outliers })
    req.log.info({ boatId: boat.id, import: imported.id, format: imported.format, accepted: imported.accepted }, 'import')
    opts.onChanged(boat.id)
    return reply.code(201).send(imported)
  })

  app.delete('/api/v1/boats/:boatId/imports/:importId', auth, async (req, reply) => {
    const boat = await boatFor(req)
    const { importId } = req.params as { importId: string }
    if (!(await deleteImport(pool, boat.id, importId))) throw new HttpError(404, 'not_found', 'Unknown import')
    req.log.info({ boatId: boat.id, import: importId }, 'import undone')
    opts.onChanged(boat.id)
    return reply.code(204).send()
  })
}
