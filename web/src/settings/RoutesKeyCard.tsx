import type { BoatWithStatus } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'
import { CopyField } from './CopyField.tsx'
import { UserKeyCard } from './UserKeyCard.tsx'

/** The README's guide to the Shortcut (the README is the user-facing guide). */
const GUIDE = 'https://github.com/pbonrad/tellwind-server#send-routes-from-navionics-ipad-iphone'

/** Where other apps send route files (POST, the file as the body); `destination` also sets the destination. */
export const uploadUrl = (destination: boolean) => `${window.location.origin}/api/v1/route-upload${destination ? '?destination=true' : ''}`

/** "Send routes from other apps" (release 0.15): the addresses for an iOS Shortcut or any tool, and a personal key. */
export function RoutesKeyCard({ boat }: { boat: BoatWithStatus }) {
  return (
    <UserKeyCard
      boat={boat}
      kind="routes"
      title={t('routesKey.title')}
      text={t('routesKey.text')}
      guide={{ href: GUIDE, label: t('routesKey.guide') }}
      ends={t('routesKey.endsText')}
      once={t('routesKey.newOnce')}
    >
      <CopyField label={t('routesKey.address')} value={uploadUrl(false)} labelHidden={false} />
      <CopyField label={t('routesKey.addressDestination')} value={uploadUrl(true)} labelHidden={false} />
    </UserKeyCard>
  )
}
