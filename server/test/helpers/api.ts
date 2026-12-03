import type { Pool } from '../../src/db.ts'
import { setPassword } from '../../src/auth/users.ts'
import { expectApiResponse, type HttpResult } from './spec.ts'

export const USER = 'skipper'
export const PASSWORD = 'correct horse battery staple'

export interface CallOptions {
  method?: string
  cookie?: string
  params?: Record<string, string>
  query?: Record<string, string>
  body?: unknown
  headers?: Record<string, string>
}

/**
 * Calls the read API and asserts the response matches contract/api.yaml. `template` is the
 * spec path, e.g. `/api/v1/boats/{boatId}`; `params` fill it in.
 */
export async function call(url: string, template: string, opts: CallOptions = {}): Promise<HttpResult> {
  const method = opts.method ?? 'GET'
  let path = template
  for (const [k, v] of Object.entries(opts.params ?? {})) path = path.replace(`{${k}}`, encodeURIComponent(v))
  const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : ''
  const headers: Record<string, string> = { ...opts.headers }
  if (opts.cookie) headers.cookie = opts.cookie
  if (opts.body !== undefined) headers['content-type'] ??= 'application/json'
  const res = await fetch(`${url}${path}${qs}`, {
    method,
    headers,
    ...(opts.body !== undefined ? { body: typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body) } : {}),
  })
  const text = await res.text()
  let body: unknown = text
  try {
    body = text ? JSON.parse(text) : undefined
  } catch {}
  const result = { status: res.status, headers: res.headers, body }
  expectApiResponse(template, method, result)
  return result
}

/** Gives every boat without an owner to the test user (users see only their own boats). */
export async function ownBoats(pool: Pool): Promise<void> {
  await pool.query('UPDATE boats SET user_id = (SELECT id FROM users WHERE username = $1) WHERE user_id IS NULL', [USER])
}

/**
 * Creates the test user (if needed), gives it the boats without an owner (`ownBoats`) and logs
 * in. Returns the Cookie header value.
 */
export async function login(url: string, pool: Pool): Promise<string> {
  await setPassword(pool, USER, PASSWORD)
  await ownBoats(pool)
  const res = await call(url, '/api/v1/session', { method: 'POST', body: { username: USER, password: PASSWORD } })
  if (res.status !== 200) throw new Error(`login failed: ${res.status}`)
  return res.headers.get('set-cookie')!.split(';')[0]!
}

export interface SseEvent {
  event: string
  data: unknown
}

/** Minimal Server-Sent Events client on top of fetch. */
export class EventStream {
  readonly status: number
  readonly #reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  readonly #queue: SseEvent[] = []
  #waiters: Array<() => void> = []
  #buffer = ''
  #ended = false

  private constructor(res: Response) {
    this.status = res.status
    this.#reader = res.ok ? res.body!.getReader() : undefined
    if (this.#reader) void this.#pump()
    else this.#ended = true
  }

  static async open(url: string, cookie?: string): Promise<EventStream> {
    const res = await fetch(url, { headers: cookie ? { cookie } : {} })
    return new EventStream(res)
  }

  get ended(): boolean {
    return this.#ended
  }

  async #pump(): Promise<void> {
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await this.#reader!.read()
        if (done) break
        this.#buffer += decoder.decode(value, { stream: true })
        let i: number
        while ((i = this.#buffer.indexOf('\n\n')) >= 0) {
          const block = this.#buffer.slice(0, i)
          this.#buffer = this.#buffer.slice(i + 2)
          let event = 'message'
          const data: string[] = []
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) event = line.slice(7)
            else if (line.startsWith('data: ')) data.push(line.slice(6))
          }
          if (data.length) this.#queue.push({ event, data: JSON.parse(data.join('\n')) })
        }
        this.#wake()
      }
    } catch {
      // aborted
    }
    this.#ended = true
    this.#wake()
  }

  #wake(): void {
    const w = this.#waiters
    this.#waiters = []
    for (const f of w) f()
  }

  /** Next event (optionally of a given name; events of other names stay queued) within `timeoutMs`. */
  async next(name?: string, timeoutMs = 3000): Promise<SseEvent> {
    const deadline = Date.now() + timeoutMs
    for (;;) {
      const idx = this.#queue.findIndex((e) => !name || e.event === name)
      if (idx >= 0) return this.#queue.splice(idx, 1)[0]! // other events stay queued
      if (this.#ended) throw new Error(`stream ended while waiting for ${name ?? 'an event'}`)
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`timeout waiting for ${name ?? 'an event'}; got ${this.#queue.map((e) => e.event)}`)
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, left)
        this.#waiters.push(() => {
          clearTimeout(t)
          resolve()
        })
      })
    }
  }

  /** Events received so far and not yet consumed. */
  drain(): SseEvent[] {
    return this.#queue.splice(0)
  }

  /** Resolves when the server ends the stream. */
  async closed(timeoutMs = 3000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    while (!this.#ended) {
      if (Date.now() > deadline) throw new Error('stream still open')
      await new Promise((r) => setTimeout(r, 20))
    }
  }

  async close(): Promise<void> {
    await this.#reader?.cancel().catch(() => {})
  }
}
