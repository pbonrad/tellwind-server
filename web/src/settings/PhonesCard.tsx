import { useId, useState, type FormEvent } from 'react'
import { knownClient } from '../components/Version.tsx'
import { isApiError } from '../api/client.ts'
import type { BoatWithStatus, Phone } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { QrCode } from '../components/QrCode.tsx'
import { formatDateTime, formatRelative } from '../format/time.ts'
import { i18n, t, type MessageKey } from '../i18n/index.ts'
import { Loading } from '../pages/misc.tsx'
import { CopyField } from './CopyField.tsx'
import { useAddPhone, usePhones, useRemovePhone, useSetSource } from './queries.ts'

type Source = BoatWithStatus['source']
type App = Phone['app']
const APPS: App[] = ['traccar', 'owntracks']

const errorText = (err: unknown) => (isApiError(err) ? err.message : err instanceof Error ? err.message : String(err))

/**
 * The owner's choice, as a row of the boat's facts: the current source and "Change", which opens a
 * dialog with both options (one source per boat) and what switching means.
 */
export function SourceRow({ boat }: { boat: BoatWithStatus }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <dt>{t('source.label')}</dt>
      <dd className="settings-row-action">
        <span className="source-current">
          <Icon name={boat.source === 'phone' ? 'phone' : 'boat'} size={16} /> {t(`source.${boat.source}`)}
        </span>
        <button type="button" className="button-quiet" onClick={() => setOpen(true)} aria-label={t('source.changeLabel')}>
          <Icon name="pencil" size={16} />
          {t('source.change')}
        </button>
        {open ? <SourceDialog boat={boat} onClose={() => setOpen(false)} /> : null}
      </dd>
    </>
  )
}

function SourceDialog({ boat, onClose }: { boat: BoatWithStatus; onClose: () => void }) {
  const setSource = useSetSource(boat.id)
  const [chosen, setChosen] = useState<Source>(boat.source)
  const name = useId()
  const options: Source[] = ['signalk', 'phone']
  return (
    <Dialog
      title={t('source.title')}
      onClose={onClose}
      className="dialog-wide"
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="button-primary"
            disabled={chosen === boat.source || setSource.isPending}
            onClick={() => setSource.mutate(chosen, { onSuccess: onClose })}
          >
            {t('source.confirm')}
          </button>
        </>
      }
    >
      <fieldset className="source-choice">
        <legend className="visually-hidden">{t('source.label')}</legend>
        {options.map((s) => (
          <label key={s} className="source-option">
            <input
              type="radio"
              name={name}
              value={s}
              checked={chosen === s}
              aria-labelledby={`${name}-${s}-title`}
              aria-describedby={`${name}-${s}`}
              onChange={() => {
                setSource.reset()
                setChosen(s)
              }}
            />
            <span>
              <span className="source-option-title" id={`${name}-${s}-title`}>
                <Icon name={s === 'phone' ? 'phone' : 'boat'} size={18} /> {t(`source.${s}`)}
              </span>
              <span className="muted" id={`${name}-${s}`}>
                {t(`source.${s}Hint`)}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {chosen !== boat.source ? <p>{t(`source.confirmText.${chosen}`)}</p> : null}
      {setSource.isError ? (
        <p className="form-error" role="alert">
          {t('source.failed', { message: errorText(setSource.error) })}
        </p>
      ) : null}
    </Dialog>
  )
}

/**
 * Phones of a boat that records with phones: everyone on board connects their own (a key per
 * phone, shown once with the app's setup steps); a phone's user or the owner disconnects it.
 */
export function PhonesCard({ boat }: { boat: BoatWithStatus }) {
  const phones = usePhones(boat.id)
  const [adding, setAdding] = useState(false)
  const [created, setCreated] = useState<{ token: string; phone: Phone }>()
  const [removing, setRemoving] = useState<Phone>()
  const headingId = useId()
  const owner = boat.role === 'owner'
  return (
    <section className="card settings-card" aria-labelledby={headingId}>
      <h2 id={headingId}>{owner ? t('phones.title') : `${t('phones.title')} · ${boat.name ?? ''}`}</h2>
      <p className="muted">{t('phones.text')}</p>
      {phones.isPending ? (
        <Loading />
      ) : phones.isError ? (
        <p className="form-error" role="alert">
          {errorText(phones.error)}
        </p>
      ) : phones.data.phones.length ? (
        <ul className="phone-list">
          {phones.data.phones.map((p) => (
            <li key={p.id}>
              <Icon name="phone" size={20} />
              <span className="phone-text">
                <span className="phone-name">
                  {p.name}
                  {p.mine ? null : <span className="muted"> · {t('phones.whose', { username: p.username })}</span>}
                </span>
                <span className="muted">
                  <span title={p.client ?? undefined}>{knownClient(p.client) ?? t(`phones.app.${p.app}`)}</span> ·{' '}
                  {p.lastUsedAt ? (
                    <span title={formatDateTime(p.lastUsedAt)}>
                      {t('phones.lastPosition', { when: formatRelative(p.lastUsedAt, i18n.language, new Date()) })}
                    </span>
                  ) : (
                    t('phones.noPosition')
                  )}
                </span>
              </span>
              {p.mine || owner ? (
                <button
                  type="button"
                  className="button-quiet icon-button"
                  aria-label={t('phones.removeLabel', { name: p.name })}
                  title={t('phones.remove')}
                  onClick={() => setRemoving(p)}
                >
                  <Icon name="trash" size={18} />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('phones.none')}</p>
      )}

      {created ? <PhoneSetup {...created} onDone={() => setCreated(undefined)} /> : null}

      {!created ? (
        <div className="form-actions">
          <button type="button" className="button-primary" onClick={() => setAdding(true)}>
            <Icon name="plus" size={18} />
            {t('phones.add')}
          </button>
        </div>
      ) : null}

      {adding ? (
        <AddPhoneDialog
          boatId={boat.id}
          onClose={() => setAdding(false)}
          onCreated={(c) => {
            setAdding(false)
            setCreated(c)
          }}
        />
      ) : null}
      {removing ? <RemovePhoneDialog boatId={boat.id} phone={removing} onClose={() => setRemoving(undefined)} /> : null}
    </section>
  )
}

function AddPhoneDialog({
  boatId,
  onClose,
  onCreated,
}: {
  boatId: string
  onClose: () => void
  onCreated: (c: { token: string; phone: Phone }) => void
}) {
  const add = useAddPhone(boatId)
  const [name, setName] = useState('')
  const [app, setApp] = useState<App>('traccar')
  const nameId = useId()
  const formId = useId()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return
    add.mutate({ name: name.trim(), app }, { onSuccess: onCreated })
  }
  return (
    <Dialog
      title={t('phones.add')}
      onClose={onClose}
      className="dialog-wide"
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" form={formId} className="button-primary" disabled={add.isPending || !name.trim()}>
            {t('phones.create')}
          </button>
        </>
      }
    >
      <form id={formId} onSubmit={submit}>
        <div className="field">
          <label htmlFor={nameId}>{t('phones.name')}</label>
          <input
            id={nameId}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('phones.namePlaceholder')}
            maxLength={60}
            required
            autoComplete="off"
          />
        </div>
        <fieldset className="source-choice">
          <legend>{t('phones.app')}</legend>
          {APPS.map((a) => (
            <label key={a} className="source-option">
              <input
                type="radio"
                name={`${formId}-app`}
                value={a}
                checked={app === a}
                aria-labelledby={`${formId}-${a}-title`}
                aria-describedby={`${formId}-${a}`}
                onChange={() => setApp(a)}
              />
              <span>
                <span className="source-option-title" id={`${formId}-${a}-title`}>
                  {t(`phones.app.${a}`)}
                </span>
                <span className="muted" id={`${formId}-${a}`}>
                  {t(`phones.appHint.${a}`)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        {add.isError ? (
          <p className="form-error" role="alert">
            {t('phones.addFailed', { message: errorText(add.error) })}
          </p>
        ) : null}
      </form>
    </Dialog>
  )
}

/**
 * What Traccar Client reads from a scanned code: an http(s) URL is its server URL (origin + path),
 * the query its settings (`id` = device identifier; positions with high accuracy every minute).
 */
export function traccarQr(url: string, token: string): string {
  return `${url}?${new URLSearchParams({ id: token, accuracy: 'high', interval: '60' })}`
}

/**
 * OwnTracks' setup link (Android and iOS read it): `owntracks:///config?inline=` + the settings as
 * base64 JSON, percent-encoded (Android URL-decodes the query first, where `+` would become a
 * space). HTTP mode to our URL, the key as password (the user name is not checked), monitoring Move.
 */
export function owntracksLink(url: string, token: string): string {
  const config = { _type: 'configuration', mode: 3, url, auth: true, username: 'tellwind', password: token, monitoring: 2 }
  const bytes = new TextEncoder().encode(JSON.stringify(config))
  return `owntracks:///config?inline=${encodeURIComponent(btoa(String.fromCharCode(...bytes)))}`
}

/** The new phone's key, shown this once, with the steps for its app (Traccar: a QR code first). */
function PhoneSetup({ token, phone, onDone }: { token: string; phone: Phone; onDone: () => void }) {
  const url = `${window.location.origin}/api/v1/${phone.app}`
  const steps: MessageKey[] =
    phone.app === 'traccar'
      ? ['phones.traccar.step1', 'phones.traccar.step2', 'phones.traccar.step3', 'phones.traccar.step4', 'phones.traccar.step5']
      : ['phones.owntracks.step1', 'phones.owntracks.step2', 'phones.owntracks.step3', 'phones.owntracks.step4']
  return (
    <div className="settings-new-key" role="status">
      <p className="settings-new-key-title">
        <Icon name="phone" size={18} /> {t('phones.setupTitle', { app: t(`phones.app.${phone.app}`), name: phone.name })}
      </p>
      {phone.app === 'traccar' ? (
        <div className="phone-qr">
          <QrCode value={traccarQr(url, token)} label={t('phones.qrLabel', { name: phone.name, app: t('phones.app.traccar') })} />
          <p>{t('phones.qrText')}</p>
        </div>
      ) : (
        <div className="phone-qr">
          <QrCode value={owntracksLink(url, token)} label={t('phones.qrLabel', { name: phone.name, app: t('phones.app.owntracks') })} />
          <div>
            <p>{t('phones.owntracksQr')}</p>
            <p>
              <a className="button-secondary" href={owntracksLink(url, token)}>
                <Icon name="link" size={18} />
                {t('phones.owntracksOpen')}
              </a>
            </p>
            <p className="muted">{t('phones.owntracksIos')}</p>
          </div>
        </div>
      )}
      <div className="phone-setup-fields">
        <CopyField label={t('phones.key')} value={token} labelHidden={false} />
        <CopyField label={t('phones.url')} value={url} labelHidden={false} />
      </div>
      <p>{t('phones.keyOnce')}</p>
      <p className="phone-manual">{t('phones.manual')}</p>
      <ol className="settings-steps">
        {steps.map((s) => (
          <li key={s}>{t(s)}</li>
        ))}
      </ol>
      <div className="form-actions">
        <button type="button" className="button-quiet" onClick={onDone}>
          {t('phones.done')}
        </button>
      </div>
    </div>
  )
}

function RemovePhoneDialog({ boatId, phone, onClose }: { boatId: string; phone: Phone; onClose: () => void }) {
  const remove = useRemovePhone(boatId)
  return (
    <Dialog
      title={t('phones.removeTitle')}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="button-quiet" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="button" className="button-danger" disabled={remove.isPending} onClick={() => remove.mutate(phone.id, { onSuccess: onClose })}>
            {t('phones.remove')}
          </button>
        </>
      }
    >
      <p>{t('phones.removeText', { name: phone.name })}</p>
      {remove.isError ? (
        <p className="form-error" role="alert">
          {t('phones.removeFailed', { message: errorText(remove.error) })}
        </p>
      ) : null}
    </Dialog>
  )
}
