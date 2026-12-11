import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

/**
 * Where Web Push may send to (security review X5): a browser's push service is a public host name
 * (fcm.googleapis.com, web.push.apple.com, …). Anyone with a live share link may register an address, so
 * the server must not be made to post into its own network: no IP literals, no local names, no host that
 * resolves to a private, loopback, link-local or otherwise non-public address. Checked on subscribing and
 * again before each send (a name may be pointed elsewhere later); `pushTo` also refuses redirects.
 */
export type ResolveHost = (host: string) => Promise<string[]>

export const resolveHost: ResolveHost = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address)

export type EndpointCheck = 'ok' | 'internal' | 'unresolved'

const LOCAL_NAMES = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|home\.arpa)$/i

export async function checkEndpoint(endpoint: string, resolve: ResolveHost = resolveHost): Promise<EndpointCheck> {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return 'internal'
  }
  if (url.protocol !== 'https:' || url.username || url.password) return 'internal'
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host) || !host.includes('.') || LOCAL_NAMES.test(host)) return 'internal'
  let addresses: string[]
  try {
    addresses = await resolve(host)
  } catch {
    return 'unresolved'
  }
  if (!addresses.length) return 'unresolved'
  return addresses.some(isInternalAddress) ? 'internal' : 'ok'
}

/** Not a public unicast address: private, loopback, link-local, carrier-grade NAT, multicast, reserved … */
export function isInternalAddress(address: string): boolean {
  const v = isIP(address)
  if (v === 4) return internalV4(address)
  if (v !== 6) return true
  const a = address.toLowerCase()
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(a) ?? /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(a)
  if (mapped) return internalV4(mapped[1]!)
  const first = parseInt(expandV6(a)[0]!, 16)
  return (
    a === '::' ||
    a === '::1' ||
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (first & 0xffc0) === 0xfec0 || // fec0::/10 site-local (old)
    (first & 0xff00) === 0xff00 || // multicast
    (first === 0x2001 && parseInt(expandV6(a)[1]!, 16) === 0x0db8) || // documentation
    first === 0 // ::/16 other compatible / mapped forms
  )
}

function internalV4(address: string): boolean {
  const [a, b, c] = address.split('.').map(Number) as [number, number, number]
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF protocol assignments, documentation
    (a === 198 && b === 51 && c === 100) || // documentation
    (a === 203 && b === 0 && c === 113) || // documentation
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    a >= 224 // multicast, reserved, broadcast
  )
}

/** Eight groups of an IPv6 address (without an embedded IPv4 part). */
function expandV6(a: string): string[] {
  const [head, tail] = a.split('::') as [string, string | undefined]
  const h = head ? head.split(':') : []
  const t = tail ? tail.split(':') : []
  return tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t]
}
