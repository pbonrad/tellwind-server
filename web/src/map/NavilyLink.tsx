import { t } from '../i18n/index.ts'

/** Close enough to see one harbour. */
const ZOOM = 16

/** Navily's map at a position. The address is not documented by Navily (the owner's example, 2027-01-01). */
export const navilyUrl = (latitude: number, longitude: number) => `https://www.navily.com/carte/place/${latitude.toFixed(6)}/${longitude.toFixed(6)}/${ZOOM}`

/**
 * Navily's map at a harbour, an anchorage or a point picked on the map, in a new tab (reviews, berths, prices). By
 * position, as Navily's own numbers are not known here, so places without a name have it too. Not on share pages.
 */
export function NavilyLink({ latitude, longitude, short = false }: { latitude: number; longitude: number; /** Only "Navily", where the line is full. */ short?: boolean }) {
  if (window.location.pathname.startsWith('/share/')) return null
  return (
    <a className="navily-link" href={navilyUrl(latitude, longitude)} target="_blank" rel="noopener noreferrer" aria-label={t('way.navily')}>
      {short ? 'Navily' : t('way.navily')}
    </a>
  )
}
