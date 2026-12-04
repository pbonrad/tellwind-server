import { useSession } from '../app/session.ts'
import { t } from '../i18n/index.ts'

const RELEASES = 'https://github.com/pbonrad/tellwind-server/releases'

/** "Tellwind 0.6.0", linking to that version's release notes (logged-in users only: the session carries it). */
export function VersionLink({ className }: { className?: string }) {
  const version = useSession().data?.version
  if (!version) return null
  return (
    <a className={className} href={`${RELEASES}/tag/v${encodeURIComponent(version)}`} target="_blank" rel="noopener noreferrer" title={t('version.notes')}>
      {t('version.app', { version })}
    </a>
  )
}

const KNOWN: Array<[RegExp, string]> = [
  [/signalk-tellwind\/(\d[^\s;)]*)/i, 'Tellwind Logger'],
  [/traccar(?:[ _-]?client)?\/(\d[^\s;)]*)/i, 'Traccar Client'],
  [/owntracks[\w-]*\/(\d[^\s;)]*)/i, 'OwnTracks'],
]

/** A known client's name and version from its User-Agent ("Tellwind Logger 0.2.3"); null for others. */
export function knownClient(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null
  for (const [pattern, name] of KNOWN) {
    const m = pattern.exec(userAgent)
    if (m) return `${name} ${m[1]}`
  }
  return null
}
