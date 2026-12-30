import type { FastifyInstance, FastifyRequest } from 'fastify'
import { getUserBoat } from './api/queries.ts'
import { currentUser, requireUser } from './auth/routes.ts'
import type { Pool } from './db.ts'
import { HttpError } from './errors.ts'
import { createUserKey, getUserKey, removeUserKey, type UserKeyKind } from './user-keys.ts'

/** GET / POST / DELETE /api/v1/boats/{boatId}/routes-key, /widget-key and /mcp-key (owner and crew, each their own key; the token is shown once). */
export async function userKeyRoutes(app: FastifyInstance, { pool }: { pool: Pool }): Promise<void> {
  const auth = { onRequest: requireUser(pool) }
  const boatFor = async (req: FastifyRequest) => {
    const boat = await getUserBoat(pool, (req.params as { boatId: string }).boatId, currentUser(req).id)
    if (!boat) throw new HttpError(404, 'not_found', 'Unknown boat')
    return boat
  }
  for (const kind of ['routes', 'widget', 'mcp'] satisfies UserKeyKind[]) {
    const path = `/api/v1/boats/:boatId/${kind}-key`
    app.get(path, auth, async (req) => ({ key: await getUserKey(pool, kind, (await boatFor(req)).id, currentUser(req).id) }))

    app.post(path, auth, async (req, reply) => {
      const boat = await boatFor(req)
      const created = await createUserKey(pool, kind, boat.id, currentUser(req).id)
      req.log.info({ boatId: boat.id, prefix: created.key.prefix }, `${kind} key created`)
      return reply.code(201).send(created)
    })

    app.delete(path, auth, async (req, reply) => {
      const boat = await boatFor(req)
      if (await removeUserKey(pool, kind, boat.id, currentUser(req).id)) req.log.info({ boatId: boat.id }, `${kind} key removed`)
      return reply.code(204).send()
    })
  }
}
