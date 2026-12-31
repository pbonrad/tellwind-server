import { useUpdateWaiting } from '../app/update.ts'
import { t } from '../i18n/index.ts'
import { Icon } from './Icon.tsx'

/** A line under the top bar: the server has a new version and the page did not reload by itself, as something may be unsaved (app/update.ts). */
export function UpdateBanner() {
  if (!useUpdateWaiting()) return null
  return (
    <div className="connection-banner update-banner" role="status">
      <Icon name="info" size={18} />
      <p>{t('update.ready')}</p>
      <button type="button" className="button-quiet" onClick={() => window.location.reload()}>
        {t('update.reload')}
      </button>
    </div>
  )
}
