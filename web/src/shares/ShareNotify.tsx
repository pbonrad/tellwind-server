import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api, isApiError } from '../api/client.ts'
import type { NotifyKind } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { t } from '../i18n/index.ts'
import { currentSubscription, needsHomeScreen, permission, PermissionError, pushSupported, subscribe, subscriptionJson } from '../notify/push.ts'
import { KindChecks } from '../settings/NotificationsCard.tsx'

/** Visitors may only hear when the boat leaves and arrives (owner's decision). */
const VISITOR_KINDS: NotifyKind[] = ['departed', 'borderCrossed', 'arrived']

const errorText = (err: unknown) =>
  err instanceof PermissionError ? t('notify.denied') : isApiError(err) ? err.message : err instanceof Error ? err.message : String(err)

/**
 * The bell in a live share page's top bar (release 0.14): visitors turn on notifications when the boat
 * leaves or arrives, on this device, until the trip or track is over. Each visitor decides; the owner has
 * no switch for it (owner's decision).
 */
export function ShareNotify({ token, boatName }: { token: string; boatName: string }) {
  const client = useQueryClient()
  const [open, setOpen] = useState(false)
  const key = ['sharedPush', token]
  const device = useQuery({
    queryKey: key,
    queryFn: async () => {
      const sub = await currentSubscription()
      if (!sub) return null
      try {
        return (await api('getSharedPush', { params: { token }, query: { endpoint: sub.endpoint } })).events
      } catch (err) {
        if (isApiError(err, 404)) return null
        throw err
      }
    },
    enabled: pushSupported(),
  })
  const save = useMutation({
    mutationFn: async (events: NotifyKind[] | null) => {
      if (events === null || events.length === 0) {
        const sub = await currentSubscription()
        if (sub) await api('deleteSharedPush', { params: { token }, query: { endpoint: sub.endpoint } })
        return null
      }
      const sub = await subscribe()
      return (await api('setSharedPush', { params: { token }, body: { subscription: subscriptionJson(sub), events } })).events
    },
    onSuccess: (events) => client.setQueryData(key, events),
  })
  const events = device.data ?? null
  const on = events !== null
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
                <button type="button" className="button-quiet" disabled={save.isPending} onClick={() => save.mutate(null)}>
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
                    onClick={() => save.mutate(VISITOR_KINDS)}
                  >
                    {t('notify.turnOn')}
                  </button>
                ) : null}
              </>
            )
          }
        >
          <p>{t('notify.shareText', { boat: boatName })}</p>
          {!pushSupported() ? (
            <p>{needsHomeScreen() ? t('notify.homeScreen') : t('notify.unsupported')}</p>
          ) : permission() === 'denied' ? (
            <p className="notify-warning">{t('notify.denied')}</p>
          ) : null}
          {on ? (
            <KindChecks
              kinds={VISITOR_KINDS}
              chosen={events}
              disabled={save.isPending}
              legend={t('notify.which')}
              onChange={(kind, checked) => save.mutate(VISITOR_KINDS.filter((k) => (k === kind ? checked : events.includes(k))))}
            />
          ) : null}
          {save.isError || device.isError ? (
            <p className="form-error" role="alert">
              {errorText(save.error ?? device.error)}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  )
}
