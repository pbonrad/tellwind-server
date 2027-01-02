import { readCookie } from '../auth/sessions.ts'

/**
 * Live on board (2027-01-02): where this device finds the boat's own Signal K. Kept in a cookie, one per device and not
 * per user, because the page's Content-Security-Policy has to allow the address and is sent with the page. Readable by
 * the web app, which opens the connection; the server never connects to it.
 */
export const ON_BOARD_COOKIE = 'tellwind_on_board'
/** The longest browsers keep a cookie; renewed with every page. */
const MAX_AGE_S = 400 * 24 * 3600

/**
 * The address as an origin (`https://boat.local:3443`), undefined unless it is exactly that: it goes into a header, so
 * nothing but a host name or IPv4 address and a port gets through.
 */
export function onBoardOrigin(address: string | undefined): string | undefined {
  if (!address || address.length > 300) return undefined
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return undefined
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(url.hostname) ? url.origin : undefined
}

export const onBoardAddress = (cookies: string | undefined): string | undefined => onBoardOrigin(readCookie(cookies, ON_BOARD_COOKIE))

export function onBoardCookie(origin: string | null, secure: boolean): string {
  // not HttpOnly on purpose: the web app reads it
  return [`${ON_BOARD_COOKIE}=${encodeURIComponent(origin ?? '')}`, 'Path=/', 'SameSite=Lax', `Max-Age=${origin ? MAX_AGE_S : 0}`, ...(secure ? ['Secure'] : [])].join('; ')
}
