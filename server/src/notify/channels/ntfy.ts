import { post, type Channel, type Fetch, type Message } from './channel.ts'

const PRIORITY = { low: 2, default: 3, high: 4 } as const

/**
 * ntfy (https://ntfy.sh), URLs like Apprise's: `ntfys://host/topic` (HTTPS), `ntfy://host/topic` (HTTP),
 * `ntfy://topic` = ntfy.sh; `user:password@` or `?token=tk_…` for protected topics. Published as JSON, so
 * titles may hold any character (headers may not).
 */
export function ntfyChannel(url: URL, fetchFn: Fetch = fetch): Channel {
  const secure = url.protocol === 'ntfys:'
  const path = url.pathname.replace(/^\/+|\/+$/g, '')
  const [host, topic] = path ? [url.host, path] : ['ntfy.sh', url.hostname]
  if (!topic || topic.includes('/')) throw new Error('ntfy URL needs one topic: ntfys://host/topic')
  const base = new URL(`${secure || !path ? 'https' : 'http'}://${host}/`)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  const token = url.searchParams.get('token')
  if (token) headers.Authorization = `Bearer ${token}`
  else if (url.username) {
    const user = decodeURIComponent(url.username)
    const pass = decodeURIComponent(url.password)
    headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
  }
  const label = `ntfy ${base.host}`
  return {
    label,
    async send(m: Message) {
      const body = {
        topic,
        title: m.title,
        message: m.body,
        priority: PRIORITY[m.priority],
        tags: m.tags,
        ...(m.url ? { click: m.url, actions: [{ action: 'view', label: 'Open dashboard', url: m.url }] } : {}),
      }
      await post(fetchFn, label, base, { headers, body: JSON.stringify(body) })
    },
  }
}
