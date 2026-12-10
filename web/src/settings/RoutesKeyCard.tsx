import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState } from 'react'
import { api, isApiError } from '../api/client.ts'
import type { BoatWithStatus } from '../api/schema.gen.ts'
import { knownClient } from '../components/Version.tsx'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateTime, formatRelative } from '../format/time.ts'
import { i18n, t } from '../i18n/index.ts'
import { Loading } from '../pages/misc.tsx'
import { CopyField } from './CopyField.tsx'

/** The README's guide to the Shortcut (the README is the user-facing guide). */
const GUIDE = 'https://github.com/pbonrad/tellwind-server#send-routes-from-navionics-ipad-iphone'

const keyOf = (boatId: string) => ['routesKey', boatId] as const
const errorText = (err: unknown) => (isApiError(err) ? err.message : err instanceof Error ? err.message : String(err))

/** Where other apps send route files (POST, the file as the body); `destination` also sets the destination. */
export const uploadUrl = (destination: boolean) => `${window.location.origin}/api/v1/route-upload${destination ? '?destination=true' : ''}`

/**
 * "Send routes from other apps" (release 0.15; owner and crew, each their own key): the addresses for an iOS
 * Shortcut or any tool, and a personal key, shown once. A new key ends the old one.
 */
export function RoutesKeyCard({ boat }: { boat: BoatWithStatus }) {
  const client = useQueryClient()
  const headingId = useId()
  const key = useQuery({ queryKey: keyOf(boat.id), queryFn: ({ signal }) => api('getRoutesKey', { params: { boatId: boat.id }, signal }) })
  const create = useMutation({
    mutationFn: () => api('createRoutesKey', { params: { boatId: boat.id } }),
    onSuccess: (res) => {
      setToken(res.token)
      setAsk(null)
      void client.invalidateQueries({ queryKey: keyOf(boat.id) })
    },
  })
  const remove = useMutation({
    mutationFn: () => api('deleteRoutesKey', { params: { boatId: boat.id } }),
    onSuccess: () => {
      setAsk(null)
      setToken(undefined)
      void client.invalidateQueries({ queryKey: keyOf(boat.id) })
    },
  })
  const [token, setToken] = useState<string>()
  const [ask, setAsk] = useState<'replace' | 'remove' | null>(null)
  const current = key.data?.key ?? null
  const failed = create.error ?? remove.error

  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('routesKey.title')}</h2>
      <p className="muted">
        {t('routesKey.text')}{' '}
        <a href={GUIDE} target="_blank" rel="noreferrer">
          {t('routesKey.guide')}
        </a>
      </p>
      <div className="phone-setup-fields">
        <CopyField label={t('routesKey.address')} value={uploadUrl(false)} labelHidden={false} />
        <CopyField label={t('routesKey.addressDestination')} value={uploadUrl(true)} labelHidden={false} />
      </div>

      {key.isPending ? (
        <Loading />
      ) : key.isError ? (
        <p className="form-error" role="alert">
          {errorText(key.error)}
        </p>
      ) : current ? (
        <dl className="settings-facts">
          <dt>{t('settings.keyCurrent')}</dt>
          <dd>
            <code>{current.prefix}…</code>
          </dd>
          <dt>{t('settings.keyCreated')}</dt>
          <dd>{formatDateTime(current.createdAt)}</dd>
          <dt>{t('settings.keyLastUsed')}</dt>
          <dd>{current.lastUsedAt ? formatRelative(current.lastUsedAt, i18n.language, new Date()) : t('settings.keyNeverUsed')}</dd>
          {current.client ? (
            <>
              <dt>{t('settings.keyClient')}</dt>
              <dd title={current.client}>{knownClient(current.client) ?? current.client}</dd>
            </>
          ) : null}
        </dl>
      ) : (
        <p>{t('routesKey.none')}</p>
      )}

      {token ? (
        <div className="settings-new-key" role="status">
          <p className="settings-new-key-title">
            <Icon name="key" size={18} /> {t('routesKey.newTitle')}
          </p>
          <CopyField label={t('routesKey.key')} value={token} labelHidden={false} />
          <p>{t('routesKey.newOnce')}</p>
          <div className="form-actions">
            <button type="button" className="button-quiet" onClick={() => setToken(undefined)}>
              {t('settings.newKeyDone')}
            </button>
          </div>
        </div>
      ) : null}

      {failed && !ask ? (
        <p className="form-error" role="alert">
          {t('settings.keyFailed', { message: errorText(failed) })}
        </p>
      ) : null}
      {!token && !key.isPending ? (
        <div className="form-actions">
          {current ? (
            <button type="button" className="button-quiet" onClick={() => setAsk('remove')}>
              {t('routesKey.remove')}
            </button>
          ) : null}
          <button
            type="button"
            className={current ? 'button-secondary' : 'button-primary'}
            disabled={create.isPending}
            onClick={() => (current ? setAsk('replace') : create.mutate())}
          >
            <Icon name="key" size={18} />
            {current ? t('routesKey.replace') : t('routesKey.create')}
          </button>
        </div>
      ) : null}

      {ask ? (
        <Dialog
          title={ask === 'replace' ? t('routesKey.replaceTitle') : t('routesKey.removeTitle')}
          onClose={() => setAsk(null)}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setAsk(null)}>
                {t('common.cancel')}
              </button>
              <button
                type="button"
                className="button-danger"
                disabled={create.isPending || remove.isPending}
                onClick={() => (ask === 'replace' ? create.mutate() : remove.mutate())}
              >
                {ask === 'replace' ? t('routesKey.replace') : t('routesKey.remove')}
              </button>
            </>
          }
        >
          <p>{t('routesKey.endsText')}</p>
          {failed ? (
            <p className="form-error" role="alert">
              {t('settings.keyFailed', { message: errorText(failed) })}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </section>
  )
}
