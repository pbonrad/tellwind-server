import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type ReactNode } from 'react'
import { api, isApiError } from '../api/client.ts'
import type { BoatWithStatus } from '../api/schema.gen.ts'
import { knownClient } from '../components/Version.tsx'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateTime, formatRelative } from '../format/time.ts'
import { i18n, t } from '../i18n/index.ts'
import { Loading } from '../pages/misc.tsx'
import { CopyField } from './CopyField.tsx'

const OPERATIONS = {
  routes: { get: 'getRoutesKey', create: 'createRoutesKey', remove: 'deleteRoutesKey' },
  widget: { get: 'getWidgetKey', create: 'createWidgetKey', remove: 'deleteWidgetKey' },
  mcp: { get: 'getMcpKey', create: 'createMcpKey', remove: 'deleteMcpKey' },
} as const

const keyOf = (kind: keyof typeof OPERATIONS, boatId: string) => ['userKey', kind, boatId] as const
const errorText = (err: unknown) => (isApiError(err) ? err.message : err instanceof Error ? err.message : String(err))

/**
 * A card with a personal key for one use (owner and crew, each their own): shown once, a new one ends the old
 * one. `children`: the addresses to copy; `withToken`: what else is there while a new key is shown.
 */
export function UserKeyCard({
  boat,
  kind,
  title,
  text,
  guide,
  ends,
  once,
  children,
  withToken,
}: {
  boat: BoatWithStatus
  kind: keyof typeof OPERATIONS
  title: string
  text: string
  guide: { href: string; label: string }
  /** What stops working when the key is replaced or removed. */
  ends: string
  /** What to do with a new key, while it is shown. */
  once: string
  children: ReactNode
  withToken?: (token: string) => ReactNode
}) {
  const client = useQueryClient()
  const headingId = useId()
  const key = useQuery({ queryKey: keyOf(kind, boat.id), queryFn: ({ signal }) => api(OPERATIONS[kind].get, { params: { boatId: boat.id }, signal }) })
  const create = useMutation({
    mutationFn: () => api(OPERATIONS[kind].create, { params: { boatId: boat.id } }),
    onSuccess: (res) => {
      setToken(res.token)
      setAsk(null)
      void client.invalidateQueries({ queryKey: keyOf(kind, boat.id) })
    },
  })
  const remove = useMutation({
    mutationFn: () => api(OPERATIONS[kind].remove, { params: { boatId: boat.id } }),
    onSuccess: () => {
      setAsk(null)
      setToken(undefined)
      void client.invalidateQueries({ queryKey: keyOf(kind, boat.id) })
    },
  })
  const [token, setToken] = useState<string>()
  const [ask, setAsk] = useState<'replace' | 'remove' | null>(null)
  const current = key.data?.key ?? null
  const failed = create.error ?? remove.error

  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{title}</h2>
      <p className="muted">
        {text}{' '}
        <a href={guide.href} target="_blank" rel="noreferrer">
          {guide.label}
        </a>
      </p>
      <div className="phone-setup-fields">{children}</div>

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
        <p>{t('userKey.none')}</p>
      )}

      {token ? (
        <div className="settings-new-key" role="status">
          <p className="settings-new-key-title">
            <Icon name="key" size={18} /> {t('userKey.newTitle')}
          </p>
          <CopyField label={t('userKey.key')} value={token} labelHidden={false} />
          {withToken?.(token)}
          <p>{once}</p>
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
              {t('userKey.remove')}
            </button>
          ) : null}
          <button
            type="button"
            className={current ? 'button-secondary' : 'button-primary'}
            disabled={create.isPending}
            onClick={() => (current ? setAsk('replace') : create.mutate())}
          >
            <Icon name="key" size={18} />
            {current ? t('userKey.replace') : t('userKey.create')}
          </button>
        </div>
      ) : null}

      {ask ? (
        <Dialog
          title={ask === 'replace' ? t('userKey.replaceTitle') : t('userKey.removeTitle')}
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
                {ask === 'replace' ? t('userKey.replace') : t('userKey.remove')}
              </button>
            </>
          }
        >
          <p>{ends}</p>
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
