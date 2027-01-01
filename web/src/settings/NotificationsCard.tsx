import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { api, isApiError } from '../api/client.ts'
import type { BoatWithStatus, NotifySwitch } from '../api/schema.gen.ts'
import { toDisplay, unitOf } from '../format/units.ts'
import { t } from '../i18n/index.ts'
import { errorText } from '../pages/misc.tsx'
import { currentSubscription, needsHomeScreen, permission, pushErrorText, pushSupported, subscribe, subscriptionJson } from '../notify/push.ts'

/** All there is to choose (owner's decision 2027-01-01: no boxes for single messages). */
const SWITCHES: NotifySwitch[] = ['passages', 'boat']

/** This device's choice for the boat: null = no notifications here. */
export function useDevice(boatId: string) {
  return useQuery({
    queryKey: ['push', boatId],
    queryFn: async () => {
      const sub = await currentSubscription()
      if (!sub) return null
      try {
        return (await api('getPushSubscription', { params: { boatId }, query: { endpoint: sub.endpoint } })).switches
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
 * Notifications on this device (owner and crew, release 0.14): Web Push for the boat, its two switches,
 * a test. Turning on asks the browser's permission; iPhones need the app on the home screen.
 */
export function DevicePush({ boatId }: { boatId: string }) {
  const client = useQueryClient()
  const device = useDevice(boatId)
  const [tested, setTested] = useState<string | null>(null)
  const save = useMutation({
    mutationFn: async (switches: NotifySwitch[]) => {
      if (!switches.length) {
        const sub = await currentSubscription()
        if (sub) await api('deletePushSubscription', { params: { boatId: boatId }, query: { endpoint: sub.endpoint } })
        return null
      }
      const sub = await subscribe()
      return (await api('setPushSubscription', { params: { boatId: boatId }, body: { subscription: subscriptionJson(sub), switches } })).switches
    },
    onSuccess: (switches) => client.setQueryData(['push', boatId], switches),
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

  const chosen = device.data ?? null
  const on = chosen !== null
  const perm = permission()
  // the last one switched off: no notifications here any more
  const toggle = (which: NotifySwitch, checked: boolean) => save.mutate(SWITCHES.filter((k) => (k === which ? checked : chosen?.includes(k))))

  return (
    <>
      {!pushSupported() ? (
        <>
          <p>{needsHomeScreen() ? t('notify.homeScreen') : t('notify.unsupported')}</p>
          {needsHomeScreen() ? <SwitchList /> : null}
        </>
      ) : (
        <>
          {perm === 'denied' ? <p className="notify-warning">{t('notify.denied')}</p> : null}
          <div className="form-actions notify-actions">
            {on ? (
              <>
                <button type="button" className="button-secondary" disabled={save.isPending} onClick={() => save.mutate([])}>
                  {t('notify.turnOff')}
                </button>
                <button type="button" className="button-secondary" disabled={test.isPending} onClick={() => test.mutate()}>
                  {t('notify.sendTest')}
                </button>
              </>
            ) : (
              <button type="button" className="button-primary" disabled={save.isPending || device.isPending || perm === 'denied'} onClick={() => save.mutate(SWITCHES)}>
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
          {on ? <Switches chosen={chosen} disabled={save.isPending} onChange={toggle} /> : device.isPending ? null : <SwitchList />}
        </>
      )}
    </>
  )
}

/** What one can be told about, before turning on (UX review U18): a plain list, as ticked boxes would look switched on already. */
function SwitchList() {
  const id = useId()
  return (
    <div className="notify-preview">
      <p id={id}>{t('notify.preview')}</p>
      <ul aria-labelledby={id}>
        {SWITCHES.map((which) => (
          <li key={which}>
            {t(`notify.switch.${which}`)}
            <span className="muted notify-kind-hint">{t(`notify.switchHint.${which}`)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The two switches; each change is saved at once. */
function Switches({ chosen, disabled, onChange }: { chosen: NotifySwitch[]; disabled?: boolean; onChange: (which: NotifySwitch, checked: boolean) => void }) {
  return (
    <fieldset className="notify-kinds">
      <legend>{t('notify.which')}</legend>
      {SWITCHES.map((which) => (
        <label key={which} className="notify-kind">
          <input type="checkbox" role="switch" checked={chosen.includes(which)} disabled={disabled} onChange={(e) => onChange(which, e.target.checked)} />
          <span>
            {t(`notify.switch.${which}`)}
            <span className="muted notify-kind-hint">{t(`notify.switchHint.${which}`)}</span>
          </span>
        </label>
      ))}
    </fieldset>
  )
}

/**
 * The server channels (owner): what goes to NOTIFY_URLS (ntfy, Apprise), by the same two switches. Without any the card
 * says how to set them up.
 */
export function ServerChannelsCard({ boat }: { boat: BoatWithStatus }) {
  const client = useQueryClient()
  const settings = useQuery({ queryKey: ['notify', boat.id], queryFn: () => api('getNotifySettings', { params: { boatId: boat.id } }) })
  const save = useMutation({
    mutationFn: (switches: Partial<Record<NotifySwitch, boolean>>) => api('setNotifySettings', { params: { boatId: boat.id }, body: { switches } }),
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
          <Switches chosen={SWITCHES.filter((k) => data.switches[k])} disabled={save.isPending} onChange={(which, checked) => save.mutate({ [which]: checked })} />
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
