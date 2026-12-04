import { useEffect, useId, useState, type FormEvent } from 'react'
import { usePageTitle } from '../app/title.ts'
import { isApiError } from '../api/client.ts'
import type { BoatWithStatus } from '../api/schema.gen.ts'
import { boatName, pickBoat, useBoats } from '../app/boats.ts'
import { AppShell } from '../components/AppShell.tsx'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateTime, formatRelative } from '../format/time.ts'
import { i18n, t } from '../i18n/index.ts'
import { ErrorMessage, Loading, showError } from '../pages/misc.tsx'
import { AccountCard } from './AccountCard.tsx'
import { UnitsCard } from './UnitsCard.tsx'
import { useApiKey, useCreateBoat, useGenerateApiKey, useRenameBoat } from './queries.ts'

const errorText = (err: unknown) => (isApiError(err) ? err.message : err instanceof Error ? err.message : String(err))

/**
 * `/settings`: the user's boat (name, last online, API key for the plugin) and account (password). A user without a boat
 * is sent here (routes.tsx, RequireBoat) and sets it up first; nothing else opens until then. Boats the user is crew on
 * get a short card; a crew member without a boat of their own can set one up below.
 */
export function SettingsPage() {
  const boats = useBoats()
  usePageTitle(t('settings.title'))
  if (boats.isPending) return <Loading />
  if (showError(boats) || boats.data === undefined) {
    return (
      <AppShell>
        <ErrorMessage error={boats.error} onRetry={() => void boats.refetch()} />
      </AppShell>
    )
  }
  const current = pickBoat(boats.data)
  return (
    <AppShell {...(current ? { boat: current, boats: boats.data } : {})}>
      {current ? (
        <section className="page settings">
          <h1>{t('settings.title')}</h1>
          {boats.data.map((b) => (
            <BoatSettings key={b.id} boat={b} />
          ))}
          {boats.data.some((b) => b.role === 'owner') ? null : <SetupBoat embedded />}
          <UnitsCard />
          <AccountCard />
        </section>
      ) : (
        <SetupBoat />
      )}
    </AppShell>
  )
}

/**
 * First visit: name the boat. The API key follows on the settings page that replaces this.
 * `embedded`: a card on the settings page of someone who is only crew so far.
 */
function SetupBoat({ embedded = false }: { embedded?: boolean }) {
  const create = useCreateBoat()
  const [name, setName] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (name.trim()) create.mutate(name.trim())
  }
  const Heading = embedded ? 'h2' : 'h1'
  const form = (
    <form className="card settings-card" onSubmit={submit}>
      <Heading>{embedded ? t('crew.ownBoatTitle') : t('setup.title')}</Heading>
      <p className="muted">{embedded ? t('crew.ownBoatText') : t('setup.text')}</p>
      <label className="field">
        <span>{t('settings.boatName')}</span>
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoFocus={!embedded} autoComplete="off" />
      </label>
      {create.isError ? (
        <p className="form-error" role="alert">
          {t('settings.saveFailed', { message: errorText(create.error) })}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="submit" className={embedded ? 'button-secondary' : 'button-primary'} disabled={create.isPending || !name.trim()}>
          {t('setup.submit')}
        </button>
      </div>
    </form>
  )
  return embedded ? form : <section className="page settings">{form}</section>
}

function BoatSettings({ boat }: { boat: BoatWithStatus }) {
  if (boat.role === 'crew') return <CrewBoatCard boat={boat} />
  return (
    <>
      <BoatCard boat={boat} />
      <ApiKeyCard boat={boat} />
    </>
  )
}

/** A boat the user is crew on: its name, owner and when it was last online. */
function CrewBoatCard({ boat }: { boat: BoatWithStatus }) {
  const headingId = useId()
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{boatName(boat)}</h2>
      <p className="muted">{t('crew.youAreCrew', { owner: boat.owner ?? '—' })}</p>
      <dl className="settings-facts">
        <dt>{t('settings.lastOnline')}</dt>
        <dd>
          <LastOnline boat={boat} />
        </dd>
      </dl>
    </section>
  )
}

/** Name (editable at any time), when the boat was last online, its Signal K link. */
function BoatCard({ boat }: { boat: BoatWithStatus }) {
  const rename = useRenameBoat(boat.id)
  const [name, setName] = useState(boat.name ?? '')
  const [saved, setSaved] = useState(false)
  useEffect(() => setName(boat.name ?? ''), [boat.name])
  const changed = name.trim() !== '' && name.trim() !== (boat.name ?? '')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!changed) return
    setSaved(false)
    rename.mutate(name.trim(), { onSuccess: () => setSaved(true) })
  }
  const headingId = useId()
  const nameId = useId()
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.boat')}</h2>
      <form onSubmit={submit}>
        <div className="field">
          <label htmlFor={nameId}>{t('settings.boatName')}</label>
          <div className="settings-inline">
            <input
              id={nameId}
              value={name}
              onChange={(e) => {
                setName(e.target.value)
                setSaved(false)
              }}
              required
              maxLength={100}
              autoComplete="off"
            />
            <button type="submit" className="button-secondary" disabled={!changed || rename.isPending}>
              {t('settings.save')}
            </button>
          </div>
        </div>
        {rename.isError ? (
          <p className="form-error" role="alert">
            {t('settings.saveFailed', { message: errorText(rename.error) })}
          </p>
        ) : null}
        <p className="settings-saved" role="status">
          {saved ? (
            <>
              <Icon name="check" size={16} /> {t('settings.saved')}
            </>
          ) : null}
        </p>
      </form>
      <dl className="settings-facts">
        <dt>{t('settings.lastOnline')}</dt>
        <dd>
          <LastOnline boat={boat} />
        </dd>
        <dt>{t('settings.signalk')}</dt>
        <dd>{boat.signalkId ? <code>{boat.signalkId}</code> : <span className="muted">{t('settings.signalkPending')}</span>}</dd>
      </dl>
    </section>
  )
}

function LastOnline({ boat }: { boat: BoatWithStatus }) {
  const { state, lastSeenAt } = boat.status
  if (!lastSeenAt) return <span className="muted">{t('settings.neverOnline')}</span>
  const when = formatRelative(lastSeenAt, i18n.language, new Date())
  return (
    <span title={formatDateTime(lastSeenAt)}>
      <span className={state === 'offline' ? 'settings-dot' : 'settings-dot settings-dot-online'} aria-hidden="true" />
      {state === 'offline' ? t('settings.offlineSince', { when }) : t('settings.onlineNow', { when })}
    </span>
  )
}

/** The plugin's upload key: generate only (stored hashed, shown once); a new one replaces the old. */
function ApiKeyCard({ boat }: { boat: BoatWithStatus }) {
  const key = useApiKey(boat.id)
  const generate = useGenerateApiKey(boat.id)
  const [confirming, setConfirming] = useState(false)
  const [token, setToken] = useState<string>()
  const headingId = useId()
  const run = () =>
    generate.mutate(undefined, {
      onSuccess: (res) => {
        setToken(res.token)
        setConfirming(false)
      },
    })
  const current = key.data?.apiKey ?? null
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('settings.apiKey')}</h2>
      <p className="muted">{t('settings.apiKeyText')}</p>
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
        </dl>
      ) : (
        <p>{t('settings.noKey')}</p>
      )}
      {key.data && key.data.activeKeys > 1 ? <p className="muted">{t('settings.severalKeys', { count: key.data.activeKeys })}</p> : null}

      {token ? <NewKey token={token} onDone={() => setToken(undefined)} /> : null}

      {generate.isError && !confirming ? (
        <p className="form-error" role="alert">
          {t('settings.keyFailed', { message: errorText(generate.error) })}
        </p>
      ) : null}
      {!token ? (
        <div className="form-actions">
          <button
            type="button"
            className={current ? 'button-secondary' : 'button-primary'}
            disabled={generate.isPending || key.isPending}
            onClick={() => (current ? setConfirming(true) : run())}
          >
            <Icon name="key" size={18} />
            {current ? t('settings.keyRegenerate') : t('settings.keyGenerate')}
          </button>
        </div>
      ) : null}

      {confirming ? (
        <Dialog
          title={t('settings.keyConfirmTitle')}
          onClose={() => {
            setConfirming(false)
            generate.reset()
          }}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setConfirming(false)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="button-danger" disabled={generate.isPending} onClick={run}>
                {t('settings.keyConfirm')}
              </button>
            </>
          }
        >
          <p>{t('settings.keyConfirmText')}</p>
          {generate.isError ? (
            <p className="form-error" role="alert">
              {t('settings.keyFailed', { message: errorText(generate.error) })}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </section>
  )
}

/** The new key, shown this once, with what to do with it. */
function NewKey({ token, onDone }: { token: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false)
  const inputId = useId()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(token)
      setCopied(true)
    } catch {
      // no clipboard (http, permissions): the field is selected for copying by hand
      ;(document.getElementById(inputId) as HTMLInputElement | null)?.select()
    }
  }
  return (
    <div className="settings-new-key" role="status">
      <p className="settings-new-key-title">
        <Icon name="key" size={18} /> {t('settings.newKeyTitle')}
      </p>
      <label className="visually-hidden" htmlFor={inputId}>
        {t('settings.apiKey')}
      </label>
      <div className="settings-inline">
        <input id={inputId} className="settings-token" value={token} readOnly onFocus={(e) => e.target.select()} spellCheck={false} />
        <button type="button" className="button-secondary" onClick={() => void copy()}>
          <Icon name={copied ? 'check' : 'copy'} size={18} />
          {copied ? t('settings.copied') : t('settings.copy')}
        </button>
      </div>
      <p>{t('settings.newKeyOnce')}</p>
      <ol className="settings-steps">
        <li>{t('settings.step1')}</li>
        <li>
          {t('settings.step2')} <code>{window.location.origin}</code>
        </li>
        <li>{t('settings.step3')}</li>
      </ol>
      <div className="form-actions">
        <button type="button" className="button-quiet" onClick={onDone}>
          {t('settings.newKeyDone')}
        </button>
      </div>
    </div>
  )
}
