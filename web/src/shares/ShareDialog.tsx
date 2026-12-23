import { useId, useState } from 'react'
import { Link } from 'react-router'
import type { ShareLink } from '../api/schema.gen.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateTime, fromLocalInput, toLocalInput } from '../format/time.ts'
import { t, tn } from '../i18n/index.ts'
import { useCreateShare, useDeleteShare, useUpdateShare, type ShareTarget } from './queries.ts'

const DAY = 86_400_000
type Expiry = 'never' | 'tripEnd' | 'day' | 'week' | 'month' | 'date'

/** When a link stops working; undefined = no valid date picked yet. */
export function expiresAt(choice: Expiry, date: string, tripEnd?: string, now = Date.now()): string | null | undefined {
  if (choice === 'never') return null
  if (choice === 'tripEnd') return tripEnd && Date.parse(tripEnd) > now ? tripEnd : undefined
  if (choice === 'date') {
    const iso = fromLocalInput(date)
    return iso && Date.parse(iso) > now ? iso : undefined
  }
  return new Date(now + { day: DAY, week: 7 * DAY, month: 30 * DAY }[choice]).toISOString()
}

/**
 * The public link of a trip or track: one each. Without one: choose how long it works and create
 * it. With one: copy it, change how long it works (same URL, also revives an expired link), or
 * delete it. Visitors see a read-only page, live while the trip or track is; never battery values.
 */
export function ShareDialog({
  boatId,
  target,
  shares,
  tripEnd,
  alsoIn = [],
  subject,
  onClose,
}: {
  /** What is shared, named under the title (the "Shared links" page opens this dialog too). */
  subject?: string
  /** Shared trips that already show this track. */
  alsoIn?: Array<{ title: string; to: string }>
  boatId: string
  target: ShareTarget
  /** Normally one at most; merging two shared tracks can leave two, both shown. */
  shares: ShareLink[]
  /** A trip's end: offered as expiry while it is still ahead. */
  tripEnd?: string
  onClose: () => void
}) {
  const create = useCreateShare(boatId, target)
  const [fresh, setFresh] = useState<string | null>(null) // id of the link just made
  const [details, setDetails] = useState(true)
  // tells where the boat will be: only when chosen (owner's decision)
  const [plan, setPlan] = useState(false)
  return (
    <Dialog
      title={'tripId' in target ? t('share.tripTitle') : t('share.trackTitle')}
      className="dialog-wide"
      onClose={onClose}
      actions={
        <button type="button" className="button-quiet" onClick={onClose}>
          {t('common.close')}
        </button>
      }
    >
      {subject ? (
        <p className="share-subject">
          <strong>{subject}</strong>
        </p>
      ) : null}
      {alsoIn.length ? (
        <div className="share-also" role="note">
          <Icon name="link" size={18} />
          <p>
            {tn('share.alsoInTrip', alsoIn.length)}{' '}
            {alsoIn.map((trip, i) => (
              <span key={trip.to}>
                {i ? ', ' : ''}
                <Link to={trip.to} onClick={onClose}>
                  {trip.title}
                </Link>
              </span>
            ))}
            . {t('share.alsoInTripText')}
          </p>
        </div>
      ) : null}
      <p className="muted share-intro">{'tripId' in target ? t('share.tripIntro') : t('share.trackIntro')}</p>

      {shares.length ? (
        <ul className="share-list" aria-label={t('share.links')}>
          {shares.map((share) => (
            <ShareRow key={share.id} boatId={boatId} share={share} tripEnd={tripEnd} highlight={share.id === fresh} />
          ))}
        </ul>
      ) : (
        <ExpiryForm
          legend={t('share.expiry')}
          submit={t('share.create')}
          icon="link"
          tripEnd={tripEnd}
          busy={create.isPending}
          error={create.error}
          details={{ kind: 'tripId' in target ? 'trip' : 'track', value: details, onChange: setDetails }}
          {...('tripId' in target ? { plan: { value: plan, onChange: setPlan } } : {})}
          onSubmit={(until) =>
            create.mutate({ expiresAt: until, trackDetails: details, ...('tripId' in target ? { showPlan: plan } : {}) }, { onSuccess: (link) => setFresh(link.id) })
          }
        />
      )}
    </Dialog>
  )
}

/** How long a link works: chips (until deleted, end of trip, 1 day, …, until a chosen time). */
function ExpiryForm({
  legend,
  submit,
  icon,
  tripEnd,
  initial = 'never',
  busy,
  error,
  details,
  plan,
  onSubmit,
  onCancel,
}: {
  /** The "open the tracks" setting, shown under the expiry when creating a link. */
  details?: { kind: 'trip' | 'track'; value: boolean; onChange: (v: boolean) => void }
  /** A trip's "show the planned route", under it. */
  plan?: { value: boolean; onChange: (v: boolean) => void }
  legend: string
  submit: string
  icon?: 'link'
  tripEnd?: string
  initial?: Expiry
  busy: boolean
  error: Error | null
  onSubmit: (expiresAt: string | null) => void
  onCancel?: () => void
}) {
  const [choice, setChoice] = useState<Expiry>(initial)
  const [date, setDate] = useState(() => toLocalInput(new Date(Date.now() + 7 * DAY)))
  const until = expiresAt(choice, date, tripEnd)
  const expiries: Expiry[] = [
    'never',
    ...(tripEnd && Date.parse(tripEnd) > Date.now() ? (['tripEnd'] as const) : []),
    'day',
    'week',
    'month',
    'date',
  ]
  const name = useId()
  const dateId = useId()
  return (
    <form
      className="share-new"
      onSubmit={(e) => {
        e.preventDefault()
        if (until !== undefined) onSubmit(until)
      }}
    >
      <fieldset>
        <legend>{legend}</legend>
        <div className="share-expiry">
          {expiries.map((value) => (
            <label key={value} className="share-choice">
              <input type="radio" name={name} value={value} checked={choice === value} onChange={() => setChoice(value)} />
              {value === 'tripEnd' && tripEnd ? (
                <span title={formatDateTime(tripEnd)}>{t('share.expiry.tripEnd')}</span>
              ) : (
                t(`share.expiry.${value}`)
              )}
            </label>
          ))}
        </div>
        {choice === 'date' ? (
          <label className="field share-date" htmlFor={dateId}>
            <span>{t('share.until')}</span>
            <input id={dateId} type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} aria-invalid={until === undefined} />
          </label>
        ) : null}
        {choice === 'date' && until === undefined ? <p className="form-error">{t('share.dateInPast')}</p> : null}
      </fieldset>
      {details ? <DetailsCheckbox kind={details.kind} checked={details.value} onChange={details.onChange} /> : null}
      {plan ? <PlanCheckbox checked={plan.value} onChange={plan.onChange} /> : null}
      <div className="share-form-actions">
        <button type="submit" className="button-primary" disabled={busy || until === undefined}>
          {icon ? <Icon name={icon} size={18} /> : null}
          {submit}
        </button>
        {onCancel ? (
          <button type="button" className="button-quiet" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        ) : null}
      </div>
      {error ? (
        <p className="form-error" role="alert">
          {error.message}
        </p>
      ) : null}
    </form>
  )
}

function ShareRow({
  boatId,
  share,
  tripEnd,
  highlight,
}: {
  boatId: string
  share: ShareLink
  tripEnd?: string
  highlight: boolean
}) {
  const target = share.kind
  const remove = useDeleteShare(boatId)
  const update = useUpdateShare(boatId, share.id)
  const [copied, setCopied] = useState(false)
  const [mode, setMode] = useState<'view' | 'change' | 'delete'>('view')
  const inputId = useId()
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(share.url)
      setCopied(true)
    } catch {
      // no clipboard (http, permissions): select the field for copying by hand
      ;(document.getElementById(inputId) as HTMLInputElement | null)?.select()
    }
  }
  const initial = initialExpiry(share, tripEnd)
  return (
    <li className={`share-row${highlight ? ' share-row-new' : ''}${share.expired ? ' share-row-expired' : ''}`}>
      <label className="visually-hidden" htmlFor={inputId}>
        {t('share.link')}
      </label>
      <div className="share-url">
        {/* selected on click, not on focus: the dialog focuses it on opening, which would scroll to the end */}
        <input id={inputId} value={share.url} readOnly onClick={(e) => e.currentTarget.select()} spellCheck={false} />
        <button type="button" className="button-secondary" onClick={() => void copy()} disabled={share.expired}>
          <Icon name={copied ? 'check' : 'copy'} size={18} />
          {copied ? t('settings.copied') : t('settings.copy')}
        </button>
      </div>
      <p className={share.expired ? 'share-expiry-text share-expired' : 'share-expiry-text muted'}>
        {share.expired
          ? t('share.expiredOn', { when: formatDateTime(share.expiresAt!) })
          : share.expiresAt
            ? t(initial === 'tripEnd' ? 'share.expiresTripEnd' : 'share.expires', { when: formatDateTime(share.expiresAt) })
            : t('share.noExpiry')}
      </p>
      <DetailsCheckbox
        kind={target}
        checked={share.trackDetails}
        disabled={update.isPending}
        onChange={(trackDetails) => update.mutate({ trackDetails })}
      />
      {target === 'trip' ? <PlanCheckbox checked={share.showPlan} disabled={update.isPending} onChange={(showPlan) => update.mutate({ showPlan })} /> : null}
      {mode === 'view' ? (
        <div className="share-actions">
          <button type="button" className="button-secondary" onClick={() => setMode('change')}>
            <Icon name="clock" size={18} />
            {share.expired ? t('share.renew') : t('share.change')}
          </button>
          <button type="button" className="button-danger" onClick={() => setMode('delete')}>
            <Icon name="trash" size={18} />
            {t('share.delete')}
          </button>
        </div>
      ) : null}
      {mode === 'delete' ? (
        <div className="share-confirm" role="group" aria-labelledby={`${inputId}-q`}>
          <p>
            <strong id={`${inputId}-q`}>{t('share.deleteQuestion')}</strong> {t(target === 'trip' ? 'share.deleteTextTrip' : 'share.deleteTextTrack')}
          </p>
          <div className="share-form-actions">
            <button type="button" className="button-quiet" onClick={() => setMode('view')}>
              {t('common.cancel')}
            </button>
            <button type="button" className="button-danger button-danger-solid" disabled={remove.isPending} onClick={() => remove.mutate(share.id)}>
              <Icon name="trash" size={18} />
              {t('share.delete')}
            </button>
          </div>
        </div>
      ) : null}
      {mode === 'change' ? (
        <ExpiryForm
          legend={t('share.changeLegend')}
          submit={t('share.save')}
          tripEnd={tripEnd}
          initial={initial}
          busy={update.isPending}
          error={update.error}
          onCancel={() => {
            setMode('view')
            update.reset()
          }}
          onSubmit={(until) => update.mutate({ expiresAt: until }, { onSuccess: () => setMode('view') })}
        />
      ) : null}
      {remove.error ? (
        <p className="form-error" role="alert">
          {remove.error.message}
        </p>
      ) : null}
    </li>
  )
}

/** Whether visitors may open each track (trip) or see the charts and weather (track). */
function DetailsCheckbox({
  kind,
  checked,
  disabled,
  onChange,
}: {
  kind: 'trip' | 'track'
  checked: boolean
  disabled?: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <label className="share-details">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {t(kind === 'trip' ? 'share.detailsTrip' : 'share.detailsTrack')}
        <span className="muted share-details-hint">{t(kind === 'trip' ? 'share.detailsHintTrip' : 'share.detailsHintTrack')}</span>
      </span>
    </label>
  )
}

/** Whether visitors see the trip's planned legs. */
function PlanCheckbox({ checked, disabled, onChange }: { checked: boolean; disabled?: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="share-details">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {t('share.plan')}
        <span className="muted share-details-hint">{t('share.planHint')}</span>
      </span>
    </label>
  )
}

/** The choice matching a link's expiry: "end of trip" when it is the trip's end; else "until deleted". */
export function initialExpiry(share: Pick<ShareLink, 'expiresAt'>, tripEnd?: string): Expiry {
  return share.expiresAt && tripEnd && Date.parse(share.expiresAt) === Date.parse(tripEnd) ? 'tripEnd' : 'never'
}
