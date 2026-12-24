import type { BoatWithStatus } from '../api/schema.gen.ts'
import { t } from '../i18n/index.ts'
import { CopyField } from './CopyField.tsx'
import { UserKeyCard } from './UserKeyCard.tsx'
import script from './widget-script.js?raw'

const GUIDE = 'https://github.com/pbonrad/tellwind-server#widget-and-apple-watch'

/** The status as a few sentences, for an Apple Shortcut. */
export const statusTextUrl = () => `${window.location.origin}/api/v1/boat-status?format=text`

/** The Scriptable script with this server's address and the key filled in. */
export const widgetScript = (token: string) =>
  script.replace('__TELLWIND_URL__', () => window.location.origin).replace('__TELLWIND_KEY__', () => token)

/** "Widget and Apple Watch": the script for the app Scriptable and the address for a Shortcut, with a personal key. */
export function WidgetCard({ boat }: { boat: BoatWithStatus }) {
  return (
    <UserKeyCard
      boat={boat}
      kind="widget"
      title={t('widget.title')}
      text={t('widget.text')}
      guide={{ href: GUIDE, label: t('widget.guide') }}
      ends={t('widget.endsText')}
      once={t('widget.newOnce')}
      withToken={(token) => <CopyField label={t('widget.script')} value={widgetScript(token)} labelHidden={false} multiline />}
    >
      <CopyField label={t('widget.address')} value={statusTextUrl()} labelHidden={false} />
    </UserKeyCard>
  )
}
