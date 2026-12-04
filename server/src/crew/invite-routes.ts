import type { FastifyInstance, FastifyRequest } from 'fastify'
import { readCookie, SESSION_COOKIE, sessionCookie, sessionUser, createSession } from '../auth/sessions.ts'
import { apiSpec, describeErrors } from '../contract.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { RateLimiter } from '../rate-limit.ts'
import { acceptInvite, InviteError, inviteInfo } from './crew.ts'

const validateAccept = apiSpec.compile({ $ref: '#/components/schemas/InviteAccept' })

/**
 * Public invite links (`/invite/:token` in the web app). Unknown tokens count like failed logins
 * (per IP), so nobody can try tokens; known ones are not limited beyond that.
 */
export async function inviteRoutes(app: FastifyInstance, opts: { pool: Pool; attemptsPer5Min?: number }): Promise<void> {
  const { pool } = opts
  const limiter = new RateLimiter(opts.attemptsPer5Min ?? 10, 5 * 60_000)
  const gone = () => new HttpError(404, 'not_found', 'This invite does not work (anymore)')

  const limit = async (req: FastifyRequest) => {
    const retryAfter = limiter.blocked(req.ip)
    if (retryAfter !== undefined) throw new HttpError(429, 'rate_limited', 'Too many attempts', { 'Retry-After': String(retryAfter) })
  }
  const token = (req: FastifyRequest) => (req.params as { token: string }).token
  const loggedIn = async (req: FastifyRequest) => {
    const t = readCookie(req.headers.cookie, SESSION_COOKIE)
    return t ? sessionUser(pool, t) : undefined
  }

  app.get('/api/v1/invites/:token', { onRequest: limit }, async (req) => {
    const info = await inviteInfo(pool, token(req))
    if (!info) {
      limiter.hit(req.ip)
      throw gone()
    }
    const user = await loggedIn(req)
    return { boatName: info.boatName, owner: info.owner, expiresAt: info.expiresAt, user: user ? { username: user.username } : null }
  })

  // Join: with `username` + `password` as a new account (logged in at once), or without a body
  // as the account that is logged in.
  app.post('/api/v1/invites/:token', { onRequest: limit }, async (req, reply) => {
    const body = req.body ?? {}
    if (!validateAccept(body)) throw new HttpError(400, 'bad_request', describeErrors(validateAccept.errors))
    const { username, password } = body as { username?: string; password?: string }
    let result
    try {
      if (username !== undefined && password !== undefined) {
        result = await acceptInvite(pool, token(req), { newUser: { username, password } })
      } else if (username === undefined && password === undefined) {
        const user = await loggedIn(req)
        if (!user) throw new HttpError(401, 'unauthorized', 'Log in, or choose a username and password')
        result = await acceptInvite(pool, token(req), { user })
      } else {
        throw new HttpError(400, 'bad_request', 'username and password, or neither')
      }
    } catch (err) {
      if (!(err instanceof InviteError)) throw err
      if (err.code === 'gone') {
        limiter.hit(req.ip)
        throw gone()
      }
      if (err.code === 'invalid') throw new HttpError(400, 'bad_request', err.message)
      throw new HttpError(409, 'conflict', err.message) // taken, aboard
    }
    req.log.info({ boatNumber: result.boatId, username: result.user.username, newAccount: result.created }, 'invite accepted')
    const response = { boatId: result.boatId, user: { username: result.user.username } }
    if (!result.created) return reply.code(201).send(response)
    const session = await createSession(pool, result.user.id)
    return reply.code(201).header('Set-Cookie', sessionCookie(session, req.protocol === 'https')).send(response)
  })
}
