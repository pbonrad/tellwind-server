import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, isApiError } from '../api/client.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { currentSubscription, needsHomeScreen, permission, pushErrorText, pushSupported, subscribe, subscriptionJson } from '../notify/push.ts'

/**
 * The bell in a live share page's top bar (release 0.14): visitors turn on notifications about the
 * boat's passage, all of them or none (owner's decision 2027-01-01), on this device, until the trip or track is over. Each visitor decides; the owner has
 * no switch for it (owner's decision).
 */
export function ShareNotify({ token, boatName, track = false }: { token: string; boatName: string; /** A single track: it has left already. */ track?: boolean }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const key = ['sharedPush', token]
  const device = useQuery({
    queryKey: key,
    queryFn: async () => {
      const sub = await currentSubscription()
      if (!sub) return false
      try {
        await api('getSharedPush', { params: { token }, query: { endpoint: sub.endpoint } })
        return true
      } catch (err) {
        if (isApiError(err, 404)) return false
        throw err
      }
    },
    enabled: pushSupported(),
  })
  const save = useMutation({
    mutationFn: async (turnOn: boolean) => {
      if (turnOn) {
        await api('setSharedPush', { params: { token }, body: { subscription: subscriptionJson(await subscribe()) } })
        return true
      }
      const sub = await currentSubscription()
      if (sub) await api('deleteSharedPush', { params: { token }, query: { endpoint: sub.endpoint } })
      return false
    },
    onSuccess: (now) => client.setQueryData(key, now),
  })
  const on = device.data ?? false
  const close = () => setOpen(false)

  return (
    <>
      <button
        type="button"
        className={`button-quiet notify-bell${on ? ' notify-bell-on' : ''}`}
        aria-label={on ? t('notify.shareOn') : t('notify.shareButton')}
        title={on ? t('notify.shareOn') : t('notify.shareButton')}
        onClick={() => setOpen(true)}
      >
        <Icon name="bell" size={18} />
      </button>
      {open ? (
        <Dialog
          title={t('notify.shareTitle')}
          onClose={close}
          actions={
            on ? (
              <>
                <button type="button" className="button-quiet" disabled={save.isPending} onClick={() => save.mutate(false)}>
                  {t('notify.turnOff')}
                </button>
                <button type="button" className="button-primary" onClick={close}>
                  {t('common.done')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="button-quiet" onClick={close}>
                  {t('common.cancel')}
                </button>
                {pushSupported() ? (
                  <button
                    type="button"
                    className="button-primary"
                    disabled={save.isPending || permission() === 'denied'}
                    onClick={() => save.mutate(true)}
                  >
                    {t('notify.turnOn')}
                  </button>
                ) : null}
              </>
            )
          }
        >
          <p>{t(track ? 'notify.shareTextTrack' : 'notify.shareText', { boat: boatName })}</p>
          {!pushSupported() ? (
            <p>{needsHomeScreen() ? t('notify.homeScreen') : t('notify.unsupported')}</p>
          ) : permission() === 'denied' ? (
            <p className="notify-warning">{t('notify.denied')}</p>
          ) : null}
          {save.isError || device.isError ? (
            <p className="form-error" role="alert">
              {pushErrorText(save.error ?? device.error)}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  )
}
