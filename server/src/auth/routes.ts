import type { FastifyInstance, FastifyRequest } from 'fastify'
import { VERSION } from '../version.ts'
import { apiSpec } from '../contract.ts'
import type { Pool } from '../db.ts'
import { HttpError } from '../errors.ts'
import { RateLimiter } from '../rate-limit.ts'
import {
  clearedSessionCookie,
  createSession,
  deleteSession,
  readCookie,
  SESSION_COOKIE,
  sessionCookie,
  sessionUser,
} from './sessions.ts'
import { changePassword, checkLogin, PasswordRuleError, USERNAME_PATTERN, type User } from './users.ts'
import { createFirstUser, SetupInputError, setupCodeMatches, setupNeeded, type SetupCode } from './setup.ts'
import { getUnits, saveUnits, type Units } from './units.ts'
import { onBoardCookie, onBoardOrigin } from '../web/on-board.ts'

const users = new WeakMap<FastifyRequest, User>()
const validateLogin = apiSpec.compile({ $ref: '#/components/schemas/LoginRequest' })
const validateSetup = apiSpec.compile({ $ref: '#/components/schemas/SetupRequest' })
const validatePasswordChange = apiSpec.compile({ $ref: '#/components/schemas/PasswordChange' })
const validateUnits = apiSpec.compile({ $ref: '#/components/schemas/Units' })
const validateOnBoard = apiSpec.compile({ $ref: '#/components/schemas/OnBoardAddress' })

/** The logged-in user of a request that passed `requireUser`. */
export function currentUser(req: FastifyRequest): User {
  const user = users.get(req)
  if (!user) throw new Error('currentUser() without requireUser')
  return user
}

/** preHandler: 401 unless the request carries a valid session cookie. */
export function requireUser(pool: Pool) {
  return async (req: FastifyRequest): Promise<void> => {
    const token = readCookie(req.headers.cookie, SESSION_COOKIE)
    const user = token ? await sessionUser(pool, token) : undefined
    if (!user) throw new HttpError(401, 'unauthorized', 'Not logged in')
    users.set(req, user)
  }
}

/** Is the session behind this request still valid? (Used by long-lived event streams.) */
export async function sessionStillValid(pool: Pool, req: FastifyRequest): Promise<boolean> {
  const token = readCookie(req.headers.cookie, SESSION_COOKIE)
  return token !== undefined && (await sessionUser(pool, token)) !== undefined
}

const isSecure = (req: FastifyRequest) => req.protocol === 'https'

/**
 * Rejects state-changing requests from other origins (CSRF). Browsers send `Origin` on such
 * requests; the boat plugin's ingest endpoint uses an API key instead of cookies and is exempt.
 */
export function registerOriginCheck(app: FastifyInstance): void {
  app.addHook('onRequest', async (req) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return
    if (!req.url.startsWith('/api/') || req.url.startsWith('/api/v1/ingest')) return
    const origin = req.headers.origin
    if (origin === undefined) return
    let host: string
    try {
      host = new URL(origin).host
    } catch {
      host = ''
    }
    if (host !== req.host) throw new HttpError(403, 'forbidden', 'Cross-origin request')
  })
}

export async function authRoutes(
  app: FastifyInstance,
  opts: { pool: Pool; setup: SetupCode; loginAttemptsPer5Min?: number; suggestRoutes?: boolean },
): Promise<void> {
  const { pool, setup } = opts
  /** What the web app needs of the logged-in user: name and display units. */
  // the version only for logged-in users: public answers don't tell which known holes to try
  const sessionBody = async (user: User) => ({ user: { username: user.username, units: await getUnits(pool, user.id) }, version: VERSION, suggestRoutes: opts.suggestRoutes ?? false })
  const limiter = new RateLimiter(opts.loginAttemptsPer5Min ?? 10, 5 * 60_000)
  // wrong setup codes, counted like failed logins
  const setupLimiter = new RateLimiter(opts.loginAttemptsPer5Min ?? 10, 5 * 60_000)

  // First run: is there an account yet? And where does the owner find the setup code?
  app.get('/api/v1/setup', async () => ({ needed: await setupNeeded(pool), codeFrom: setup.from }))

  app.post('/api/v1/setup', async (req, reply) => {
    if (!validateSetup(req.body)) throw new HttpError(400, 'bad_request', 'code, username and password required')
    if (!(await setupNeeded(pool))) throw new HttpError(409, 'conflict', 'An account exists already: log in')
    // limit, code check and counting with no await between them: parallel guesses are counted one by one
    const retryAfter = setupLimiter.blocked(req.ip)
    if (retryAfter !== undefined) {
      throw new HttpError(429, 'rate_limited', 'Too many attempts', { 'Retry-After': String(retryAfter) })
    }
    const { code, username, password } = req.body as { code: string; username: string; password: string }
    if (!setupCodeMatches(setup, code)) {
      setupLimiter.hit(req.ip)
      req.log.warn('setup: wrong setup code')
      throw new HttpError(403, 'forbidden', 'Wrong setup code')
    }
    let user
    try {
      user = await createFirstUser(pool, username.trim(), password)
    } catch (err) {
      if (err instanceof SetupInputError) throw new HttpError(400, 'bad_request', err.message)
      throw err
    }
    if (!user) throw new HttpError(409, 'conflict', 'An account exists already: log in')
    const token = await createSession(pool, user.id)
    req.log.info({ username: user.username }, 'setup: first account created')
    return reply.code(201).header('Set-Cookie', sessionCookie(token, isSecure(req))).send(await sessionBody(user))
  })

  app.post('/api/v1/session', async (req, reply) => {
    // only failed attempts count (password guessing); logging in works until they are used up.
    // Each attempt is counted before the (slow) password check and given back when it succeeds, so
    // parallel guesses cannot all pass the limit before the first failure is counted.
    if (!validateLogin(req.body)) throw new HttpError(400, 'bad_request', 'username and password required')
    const retryAfter = limiter.hit(req.ip)
    if (retryAfter !== undefined) {
      throw new HttpError(429, 'rate_limited', 'Too many login attempts', { 'Retry-After': String(retryAfter) })
    }
    const { username, password } = req.body as { username: string; password: string }
    let user
    try {
      user = await checkLogin(pool, username, password)
    } catch (err) {
      limiter.release(req.ip) // not a failed attempt (database down)
      throw err
    }
    if (user) limiter.release(req.ip)
    else {
      // what was typed: a username, or sometimes a password in the wrong field (never logged)
      req.log.info({ username: USERNAME_PATTERN.test(username) ? username : '(invalid)' }, 'login failed')
      throw new HttpError(401, 'unauthorized', 'Wrong username or password')
    }
    // told only with the right password, so it gives nothing away
    if (user.disabled) throw new HttpError(403, 'forbidden', "This account is deactivated. Ask the boat's owner.")
    const token = await createSession(pool, user.id)
    req.log.info({ username }, 'login')
    return reply.header('Set-Cookie', sessionCookie(token, isSecure(req))).send(await sessionBody(user))
  })

  app.get('/api/v1/session', { preHandler: requireUser(pool) }, async (req) => sessionBody(currentUser(req)))

  // The user's display units (values stay SI everywhere else).
  app.put('/api/v1/session/units', { onRequest: requireUser(pool) }, async (req) => {
    if (!validateUnits(req.body)) throw new HttpError(400, 'bad_request', 'units: speed, wind, distance, depth, temperature and pressure')
    await saveUnits(pool, currentUser(req).id, req.body as Units)
    return req.body
  })

  // Live on board: this device's way to the boat's Signal K (web/on-board.ts). Nothing is stored here.
  app.put('/api/v1/session/on-board', { onRequest: requireUser(pool) }, async (req, reply) => {
    const address = validateOnBoard(req.body) ? (req.body as { address: string | null }).address : undefined
    const origin = address === null ? null : onBoardOrigin(address)
    if (origin === undefined) throw new HttpError(400, 'bad_request', 'address: https://<name>:<port>, or null')
    return reply.header('Set-Cookie', onBoardCookie(origin, isSecure(req))).send({ address: origin })
  })

  // Change your own password. A wrong current password counts as a failed login (403, not 401:
  // the session itself is fine). Every session ends; this device gets a new one.
  app.post('/api/v1/session/password', { onRequest: requireUser(pool) }, async (req, reply) => {
    if (!validatePasswordChange(req.body)) throw new HttpError(400, 'bad_request', 'currentPassword and newPassword required')
    // counted before the check, given back unless the current password was wrong (as for logins)
    const retryAfter = limiter.hit(req.ip)
    if (retryAfter !== undefined) {
      throw new HttpError(429, 'rate_limited', 'Too many attempts', { 'Retry-After': String(retryAfter) })
    }
    const { currentPassword, newPassword } = req.body as { currentPassword: string; newPassword: string }
    const user = currentUser(req)
    let ok = true
    try {
      ok = await changePassword(pool, user.id, currentPassword, newPassword)
    } catch (err) {
      if (err instanceof PasswordRuleError) throw new HttpError(400, 'bad_request', err.message)
      throw err
    } finally {
      if (ok) limiter.release(req.ip)
    }
    if (!ok) {
      req.log.info({ username: user.username }, 'password change: wrong current password')
      throw new HttpError(403, 'forbidden', 'The current password is wrong')
    }
    const token = await createSession(pool, user.id)
    req.log.info({ username: user.username }, 'password changed, other sessions ended')
    return reply.code(204).header('Set-Cookie', sessionCookie(token, isSecure(req))).send()
  })

  app.delete('/api/v1/session', async (req, reply) => {
    const token = readCookie(req.headers.cookie, SESSION_COOKIE)
    if (token) await deleteSession(pool, token)
    return reply.code(204).header('Set-Cookie', clearedSessionCookie(isSecure(req))).send()
  })
}
