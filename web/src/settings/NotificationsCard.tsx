import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { api, isApiError } from '../api/client.ts'
import type { BoatWithStatus, NotifyKind } from '../api/schema.gen.ts'
import { toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { currentSubscription, needsHomeScreen, permission, pushErrorText, pushSupported, subscribe, subscriptionJson } from '../notify/push.ts'

/** Every kind, in the order the cards list them. */
export const NOTIFY_KINDS: NotifyKind[] = ['departed', 'passageOutlook', 'passageWorse', 'boundFor', 'noDestination', 'borderCrossed', 'arrived', 'offline', 'online', 'batteryLow', 'weather']

/** This device's choice for the boat: null = no notifications here. */
export function useDevice(boatId: string) {
  return useQuery({
    queryKey: ['push', boatId],
    queryFn: async () => {
      const sub = await currentSubscription()
      if (!sub) return null
      try {
        return (await api('getPushSubscription', { params: { boatId }, query: { endpoint: sub.endpoint } })).events
      } catch (err) {
        if (isApiError(err, 404)) return null
        throw err
      }
    },
    enabled: pushSupported(),
  })
}

/** Notifications on this device as a Settings card; the bell in the top bar shows the same (`DevicePush`). */
export function NotificationsCard({ boat }: { boat: BoatWithStatus }) {
  const headingId = useId()
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('notify.deviceTitle')}</h2>
      <p className="muted">{t('notify.deviceText')}</p>
      <DevicePush boatId={boat.id} />
    </section>
  )
}

/**
 * Notifications on this device (owner and crew, release 0.14): Web Push for the boat, the events it wants,
 * a test. Turning on asks the browser's permission; iPhones need the app on the home screen.
 */
export function DevicePush({ boatId }: { boatId: string }) {
  const client = useQueryClient()
  const device = useDevice(boatId)
  const [tested, setTested] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: async (events: NotifyKind[] | null) => {
      if (events === null) {
        const sub = await currentSubscription()
        if (sub) await api('deletePushSubscription', { params: { boatId: boatId }, query: { endpoint: sub.endpoint } })
        return null
      }
      const sub = await subscribe()
      return (await api('setPushSubscription', { params: { boatId: boatId }, body: { subscription: subscriptionJson(sub), events } })).events
    },
    onSuccess: (events) => client.setQueryData(['push', boatId], events),
  })
  const test = useMutation({
    mutationFn: async () => {
      const sub = await currentSubscription()
      if (!sub) throw new Error(t('notify.off'))
      return (await api('testPush', { params: { boatId: boatId }, body: { endpoint: sub.endpoint } })).result
    },
    onSuccess: (result) => {
      setTested(t(`notify.test.${result}`))
      if (result === 'gone') void client.invalidateQueries({ queryKey: ['push', boatId] })
    },
  })

  const events = device.data ?? null
  const on = events !== null
  const perm = permission()
  const toggle = (kind: NotifyKind, checked: boolean) => {
    if (!events) return
    save.mutate(NOTIFY_KINDS.filter((k) => (k === kind ? checked : events.includes(k))))
  }

  return (
    <>
      {!pushSupported() ? (
        <>
          <p>{needsHomeScreen() ? t('notify.homeScreen') : t('notify.unsupported')}</p>
          {needsHomeScreen() ? <KindList /> : null}
        </>
      ) : (
        <>
          {perm === 'denied' ? <p className="notify-warning">{t('notify.denied')}</p> : null}
          <div className="form-actions notify-actions">
            {on ? (
              <>
                <button type="button" className="button-secondary" disabled={save.isPending} onClick={() => save.mutate(null)}>
                  {t('notify.turnOff')}
                </button>
                <button type="button" className="button-secondary" disabled={test.isPending} onClick={() => test.mutate()}>
                  {t('notify.sendTest')}
                </button>
              </>
            ) : (
              <button type="button" className="button-primary" disabled={save.isPending || device.isPending || perm === 'denied'} onClick={() => save.mutate(NOTIFY_KINDS)}>
                {t('notify.turnOn')}
              </button>
            )}
            <p className="settings-saved" role="status">
              {tested ?? ''}
            </p>
          </div>
          {save.isError || device.isError || test.isError ? (
            <p className="form-error" role="alert">
              {pushErrorText(save.error ?? device.error ?? test.error)}
            </p>
          ) : null}
          {on ? <KindChecks kinds={NOTIFY_KINDS} chosen={events} disabled={save.isPending} onChange={toggle} legend={t('notify.which')} /> : device.isPending ? null : <KindList />}
        </>
      )}
    </>
  )
}

/** What one can be told about, before turning on (UX review U18): a plain list, as ticked boxes would look switched on already. */
function KindList() {
  const id = useId()
  return (
    <div className="notify-preview">
      <p id={id}>{t('notify.preview')}</p>
      <ul aria-labelledby={id}>
        {NOTIFY_KINDS.map((kind) => (
          <li key={kind}>{t(`notify.kind.${kind}`)}</li>
        ))}
      </ul>
      <p className="muted">{t('notify.previewChoose')}</p>
    </div>
  )
}

/** The kinds as checkboxes; each change is saved at once. */
export function KindChecks({
  kinds,
  chosen,
  disabled,
  onChange,
  legend,
}: {
  kinds: NotifyKind[]
  chosen: NotifyKind[]
  disabled?: boolean
  onChange: (kind: NotifyKind, checked: boolean) => void
  legend: string
}) {
  return (
    <fieldset className="notify-kinds">
      <legend>{legend}</legend>
      {kinds.map((kind) => (
        <label key={kind} className="notify-kind">
          <input type="checkbox" checked={chosen.includes(kind)} disabled={disabled} onChange={(e) => onChange(kind, e.target.checked)} />
          <span>
            {t(`notify.kind.${kind}`)}
            <span className="muted notify-kind-hint">{t(`notify.kindHint.${kind}`)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

/**
 * The server channels (owner): which events go to NOTIFY_URLS (ntfy, Apprise). Without any the card
 * says how to set them up.
 */
export function ServerChannelsCard({ boat }: { boat: BoatWithStatus }) {
  const client = useQueryClient()
  const settings = useQuery({ queryKey: ['notify', boat.id], queryFn: () => api('getNotifySettings', { params: { boatId: boat.id } }) })
  const save = useMutation({
    mutationFn: (events: Partial<Record<NotifyKind, boolean>>) => api('setNotifySettings', { params: { boatId: boat.id }, body: { events } }),
    onSuccess: (data) => client.setQueryData(['notify', boat.id], data),
  })
  const headingId = useId()
  const data = settings.data
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('notify.serverTitle')}</h2>
      {!data ? null : !data.serverChannels ? (
        <p className="muted">{t('notify.serverNone')}</p>
      ) : (
        <>
          <p className="muted">{t('notify.serverText')}</p>
          <KindChecks
            kinds={NOTIFY_KINDS}
            chosen={NOTIFY_KINDS.filter((k) => data.events[k])}
            disabled={save.isPending}
            onChange={(kind, checked) => save.mutate({ [kind]: checked })}
            legend={t('notify.which')}
          />
        </>
      )}
      {save.isError || settings.isError ? (
        <p className="form-error" role="alert">
          {errorText(save.error ?? settings.error)}
        </p>
      ) : null}
    </section>
  )
}

const KNOT = 1852 / 3600

/**
 * Weather warnings' thresholds: gusts from a speed (in the user's wind unit, stored in knots) and
 * thunderstorms. Crew sees them; the owner changes them (saved explicitly).
 */
export function WeatherAlertCard({ boat }: { boat: BoatWithStatus }) {
  const client = useQueryClient()
  const settings = useQuery({ queryKey: ['notify', boat.id], queryFn: () => api('getNotifySettings', { params: { boatId: boat.id } }) })
  const save = useMutation({
    mutationFn: (weather: { gustKn?: number; thunder?: boolean }) => api('setNotifySettings', { params: { boatId: boat.id }, body: { weather } }),
    onSuccess: (data) => {
      client.setQueryData(['notify', boat.id], data)
      void client.invalidateQueries({ queryKey: ['weatherNow', boat.id] })
    },
  })
  const owner = boat.role === 'owner'
  const headingId = useId()
  const gustId = useId()
  const current = settings.data?.weather
  const shown = current ? Math.round(toDisplay('windSpeed', current.gustKn * KNOT)) : null
  const [draft, setDraft] = useState<string | null>(null)
  const value = draft ?? (shown === null ? '' : String(shown))
  const kn = Number(value.replace(',', '.')) / toDisplay('windSpeed', KNOT)
  const valid = value.trim() !== '' && Number.isFinite(kn) && kn >= 10 && kn <= 80
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('warning.title')}</h2>
      <p className="muted">{t('warning.text')}</p>
      {current ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (valid) save.mutate({ gustKn: Math.round(kn * 10) / 10 }, { onSuccess: () => setDraft(null) })
          }}
        >
          <div className="settings-engine-fields">
            <div className="field">
              <label htmlFor={gustId}>{t('warning.gustLimit')}</label>
              <div className="settings-unit-input">
                <input
                  id={gustId}
                  type="number"
                  inputMode="decimal"
                  required
                  disabled={!owner}
                  value={value}
                  onChange={(e) => setDraft(e.target.value)}
                />
                <span aria-hidden="true">{unitOf('windSpeed')}</span>
              </div>
            </div>
          </div>
          <label className="notify-kind">
            <input type="checkbox" checked={current.thunder} disabled={!owner || save.isPending} onChange={(e) => save.mutate({ thunder: e.target.checked })} />
            <span>{t('warning.thunderCheck')}</span>
          </label>
          {owner ? (
            <div className="form-actions">
              <button type="submit" className="button-secondary" disabled={draft === null || !valid || save.isPending}>
                {t('settings.save')}
              </button>
            </div>
          ) : null}
        </form>
      ) : null}
      {save.isError || settings.isError ? (
        <p className="form-error" role="alert">
          {errorText(save.error ?? settings.error)}
        </p>
      ) : null}
    </section>
  )
}
