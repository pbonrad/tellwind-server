import { post, type Channel, type Fetch, type Message } from './channel.ts'

const TYPE = { low: 'info', default: 'info', high: 'warning' } as const

/**
 * An Apprise API server (https://github.com/caronc/apprise-api), which sends to whatever its
 * configuration `key` lists (Telegram, e-mail, …): `apprises://host[:port]/key` (HTTPS) or
 * `apprise://host[:port]/key` (HTTP). The link goes at the end of the text, so every service gets it.
 */
export function appriseChannel(url: URL, fetchFn: Fetch = fetch): Channel {
  const key = url.pathname.replace(/^\/+|\/+$/g, '')
  if (!url.host || !key || key.includes('/')) throw new Error('Apprise URL needs a host and a key: apprises://host/key')
  const target = new URL(`${url.protocol === 'apprises:' ? 'https' : 'http'}://${url.host}/notify/${encodeURIComponent(key)}`)
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (url.username) {
    headers.Authorization = `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`
  }
  const label = `apprise ${url.host}`
  return {
    label,
    async send(m: Message) {
      const body = { title: m.title, body: m.url ? `${m.body}\n${m.url}` : m.body, type: TYPE[m.priority], format: 'text' }
      await post(fetchFn, label, target, { headers, body: JSON.stringify(body) })
    },
  }
}
