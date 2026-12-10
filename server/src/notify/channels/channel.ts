/** One message, as every channel gets it (messages.ts). */
export interface Message {
  title: string
  body: string
  /** The page to open (needs PUBLIC_URL); channels that can link make it the click target. */
  url?: string
  priority: 'low' | 'default' | 'high'
  /** ntfy tags (emoji short codes). */
  tags: string[]
}

/** A server channel from NOTIFY_URLS (release 0.14). */
export interface Channel {
  /** For logs: scheme and host only, never user, password, token or key. */
  readonly label: string
  send(message: Message): Promise<void>
}

export type Fetch = typeof fetch

/** Errors without the URL: it may hold a token, user and password or the Apprise key. */
export async function post(fetchFn: Fetch, label: string, url: URL, init: RequestInit): Promise<void> {
  let res: Response
  try {
    res = await fetchFn(url, { ...init, method: 'POST', signal: AbortSignal.timeout(15_000) })
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code ?? (err as Error).name
    throw new Error(`${label}: request failed (${code})`)
  }
  await res.body?.cancel().catch(() => {})
  if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`)
}
