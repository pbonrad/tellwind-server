import { useState } from 'react'
import { Link } from 'react-router'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { DevicePush, useDevice } from '../settings/NotificationsCard.tsx'

/**
 * The bell in the top bar for owner and crew (owner's wish: the same bell as on share pages, phone and
 * desktop): this device's notifications for the current boat, in a dialog; highlighted while they are on.
 * Weather warnings and server notifications stay in Settings → Notifications.
 */
export function NotifyBell({ boatId }: { boatId: string }) {
  const [open, setOpen] = useState(false)
  const on = (useDevice(boatId).data ?? null) !== null
  const label = on ? t('notify.shareOn') : t('notify.shareButton')
  const close = () => setOpen(false)
  return (
    <>
      <button type="button" className={`button-quiet notify-bell${on ? ' notify-bell-on' : ''}`} aria-label={label} title={label} onClick={() => setOpen(true)}>
        <Icon name="bell" size={18} />
      </button>
      {open ? (
        <Dialog
          title={t('notify.shareTitle')}
          onClose={close}
          actions={
            <button type="button" className="button-primary" onClick={close}>
              {t('common.done')}
            </button>
          }
        >
          <p>{t('notify.deviceText')}</p>
          <DevicePush boatId={boatId} />
          <p className="notify-more">
            <Link to="/settings?tab=notifications" onClick={close}>
              {t('notify.moreSettings')}
            </Link>
          </p>
        </Dialog>
      ) : null}
    </>
  )
}
