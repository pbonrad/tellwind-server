import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Feed, LiveHub } from '../live/hub.ts'

export interface StreamOptions {
  hub: LiveHub
  boatId: string
  feed: Feed
  /** Keep-alive comment interval; `stillValid` is checked at the same pace. */
  pingMs: number
  /** E.g. the session or the share link: the stream ends when this turns false. */
  stillValid: () => Promise<boolean>
  /** Called after each event; return true to send `end` and close the stream. */
  endAfter?: (event: string, data: unknown) => boolean
}

/** Serves a feed of the live hub as Server-Sent Events on this request. */
export async function streamFeed(req: FastifyRequest, reply: FastifyReply, opts: StreamOptions): Promise<void> {
  reply.hijack()
  const res = reply.raw
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // nginx: do not buffer the stream
  })
  res.write('retry: 5000\n\n')

  let id = 0
  let closed = false
  let unsubscribe: (() => void) | undefined
  const end = () => {
    if (closed) return
    closed = true
    clearInterval(ping)
    unsubscribe?.()
    res.end()
  }
  const write = (event: string, data: unknown) => {
    if (!closed) res.write(`id: ${++id}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  const send = (event: string, data: unknown) => {
    write(event, data)
    if (opts.endAfter?.(event, data)) {
      write('end', null)
      end()
    }
  }
  const ping = setInterval(() => {
    opts.stillValid().then(
      (valid) => (valid ? res.write(': ping\n\n') : end()),
      () => res.write(': ping\n\n'), // database hiccup: keep the stream, check again next time
    )
  }, opts.pingMs)
  req.raw.on('close', end)

  try {
    unsubscribe = await opts.hub.subscribe(opts.boatId, opts.feed, send, end)
    if (closed) unsubscribe()
  } catch (err) {
    req.log.warn({ err: { message: (err as Error).message } }, 'event stream failed to start')
    end()
  }
}
