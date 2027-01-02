/** The boat's own Signal K for this device (Settings → Connections), in a cookie the server sets: see server/src/web/on-board.ts. */
const COOKIE = 'tellwind_on_board'
/** Signal K's own https port. */
const PORT = 3443

export function onBoardAddress(): string | null {
  const found = document.cookie.split('; ').find((c) => c.startsWith(`${COOKIE}=`))
  try {
    return (found && decodeURIComponent(found.slice(COOKIE.length + 1))) || null
  } catch {
    return null
  }
}

/** What was typed as an address: "boat.local" is enough, a pasted one loses its path; undefined when it can't be one. */
export function parseAddress(text: string): string | undefined {
  const typed = text.trim()
  const bare = !/^[a-z]+:\/\//i.test(typed)
  let url: URL
  try {
    url = new URL(bare ? `https://${typed}` : typed)
  } catch {
    return undefined
  }
  if (url.protocol !== 'https:' || !url.hostname) return undefined
  return `https://${url.hostname}${url.port ? `:${url.port}` : bare && !/:443(\/|$)/.test(typed) ? `:${PORT}` : ''}`
}
