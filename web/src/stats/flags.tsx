import type { TrackEnd } from '../api/schema.gen.ts'
import { shortEndName } from '../dashboard/values.ts'
import { t } from '../i18n/index.ts'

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

/** At most this many flags on a card; the rest as "+N". */
const MAX_FLAGS = 5

/** The flags of the countries a trip or track started or ended in, in the order reached (a track: start, then end); their names for screen readers and as tooltip. */
export function CountryFlags({ codes }: { codes: string[] }) {
  if (codes.length === 0) return null
  const names = codes.map(countryName).join(', ')
  const more = codes.length - MAX_FLAGS
  return (
    <span className="card-flags" title={names}>
      {codes.slice(0, more > 0 ? MAX_FLAGS - 1 : MAX_FLAGS).map((c) => (
        <Flag key={c} code={c} />
      ))}
      {more > 0 ? <span className="card-flags-more muted">+{more + 1}</span> : null}
      <span className="visually-hidden">{t('flags.countries', { names })}</span>
    </span>
  )
}

/** A track's start or end: its country's flag, then the name ("🇩🇰 Bagenkop"); the country is named for screen readers and as tooltip. */
export function FlaggedName({ end }: { end: TrackEnd }) {
  const code = end.place?.country
  return (
    <span className="flagged-name">
      {code ? (
        <span title={countryName(code)}>
          <Flag code={code} />
        </span>
      ) : null}
      {shortEndName(end)}
      {code ? <span className="visually-hidden">, {countryName(code)}</span> : null}
      {/* the home harbour's pin says it; the words only for screen readers (owner's decision) */}
      {end.home ? <span className="visually-hidden">, {t('track.homeHarbour')}</span> : null}
    </span>
  )
}
