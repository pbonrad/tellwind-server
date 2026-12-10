import { appriseChannel } from './apprise.ts'
import type { Channel, Fetch } from './channel.ts'
import { ntfyChannel } from './ntfy.ts'

export type { Channel, Message } from './channel.ts'

/** Owner's decision (0.14): Web Push is the main channel; the server sends to ntfy and an Apprise API only. */
const SCHEMES: Record<string, (url: URL, fetchFn?: Fetch) => Channel> = {
  'ntfy:': ntfyChannel,
  'ntfys:': ntfyChannel,
  'apprise:': appriseChannel,
  'apprises:': appriseChannel,
}

/** One channel from a URL; errors never repeat the URL (it holds secrets). */
export function parseChannel(text: string, fetchFn?: Fetch): Channel {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase()
  if (scheme && !SCHEMES[`${scheme}:`]) {
    throw new Error(`unsupported scheme "${scheme}" (ntfy, ntfys, apprise, apprises; other services through an Apprise API)`)
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new Error('not a URL like ntfys://host/topic or apprises://host/key')
  }
  const make = SCHEMES[url.protocol]
  if (!make) throw new Error('not a URL like ntfys://host/topic or apprises://host/key')
  return make(url, fetchFn)
}

/** NOTIFY_URLS: separated by commas, spaces or new lines. */
export function splitUrls(value: string | undefined): string[] {
  return (value ?? '').split(/[\s,]+/).filter(Boolean)
}
