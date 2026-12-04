/**
 * Country flags from the `flag-icons` package (MIT), bundled as files of their own: the map
 * below holds only their URLs, and a page loads just the flags it shows. Served by this server
 * (no outside requests, works on board); 4:3, drawn at 20 × 15.
 */
const FILES = import.meta.glob('../../../node_modules/flag-icons/flags/4x3/*.svg', {
  eager: true,
  query: '?url&no-inline',
  import: 'default',
}) as Record<string, string>

const FLAGS = new Map(Object.entries(FILES).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1, -4).toUpperCase(), url]))

export const flagUrl = (code: string): string | undefined => FLAGS.get(code.toUpperCase())

/** The country's name in the browser's language ("Denmark"); the code when the browser has none. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(undefined, { type: 'region' }).of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

/** Decorative flag (the name stands next to it); the code in a grey box without a flag file. */
export function Flag({ code }: { code: string }) {
  const url = flagUrl(code)
  return url ? (
    <img className="flag" src={url} alt="" width={20} height={15} loading="lazy" />
  ) : (
    <span className="flag flag-missing" aria-hidden="true">
      {code.toUpperCase()}
    </span>
  )
}
