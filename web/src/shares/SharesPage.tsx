import { useEffect, useRef, useState } from 'react'
import { usePageTitle } from '../app/title.ts'
import { Link } from 'react-router'
import type { Boat, Place, ShareListItem } from '../api/schema.gen.ts'
import { boatName } from '../app/boats.ts'
import { Dialog } from '../components/Dialog.tsx'
import { Icon } from '../components/Icon.tsx'
import { formatDateRange, formatDateTime } from '../format/time.ts'
import { t } from '../i18n/index.ts'
import { ErrorMessage, ListSkeleton, showError } from '../pages/misc.tsx'
import { initialExpiry, ShareDialog } from './ShareDialog.tsx'
import { useDeleteShare, useShares } from './queries.ts'

const placeName = (p: Place) => (p ? p.name : '…')

/** "Danish South Sea" for a trip, "Laboe, DE → Marstal, DK" for a track. */
export function subjectTitle(share: ShareListItem): string {
  return share.subject.title ?? `${placeName(share.subject.startPlace)} → ${placeName(share.subject.endPlace)}`
}

/**
 * `/shares` (account menu): every public link of the user's boats, so it is clear what is
 * shared. Each row: what (linked), when, how long it works; copy, edit and delete as icons.
 */
export function SharesPage({ boats }: { boats: Boat[] }) {
  usePageTitle(t('shares.title'))
  return (
    <section className="page shares-page">
      <h1>{t('shares.title')}</h1>
      <p className="muted shares-intro">{t('shares.intro')}</p>
      {boats.map((boat) => (
        <BoatShares key={boat.id} boat={boat} heading={boats.length > 1} />
      ))}
    </section>
  )
}

function BoatShares({ boat, heading }: { boat: Boat; heading: boolean }) {
  const shares = useShares(boat.id)
  if (shares.isPending) return <ListSkeleton rows={3} />
  if (showError(shares) || shares.data === undefined) return <ErrorMessage error={shares.error} onRetry={() => void shares.refetch()} />
  return (
    <section className="shares-boat" aria-label={boatName(boat)}>
      {heading ? <h2 className="section-label">{boatName(boat)}</h2> : null}
      {shares.data.length ? (
        <ul className="shares-list">
          {shares.data.map((share) => (
            <ShareItem key={share.id} boatId={boat.id} share={share} />
          ))}
        </ul>
      ) : (
        <div className="card empty">
          <h2>{t('shares.none')}</h2>
          <p className="muted">{t('shares.noneText')}</p>
        </div>
      )}
    </section>
  )
}

function ShareItem({ boatId, share }: { boatId: string; share: ShareListItem }) {
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null)
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const remove = useDeleteShare(boatId)
  const trip = share.kind === 'trip'
  const title = subjectTitle(share)
  const to = `/boats/${encodeURIComponent(boatId)}/${trip ? 'trips' : 'tracks'}/${encodeURIComponent((trip ? share.tripId : share.trackId) ?? '')}`
  const tripEnd = trip ? share.subject.end : undefined

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(share.url)
    } catch {
      window.prompt(t('shares.copyManually'), share.url) // no clipboard (http, permissions)
      return
    }
    setCopied(true)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(false), 2000)
  }

  const status = share.expired
    ? t('share.expiredOn', { when: formatDateTime(share.expiresAt!) })
    : share.expiresAt
      ? t(initialExpiry(share, tripEnd) === 'tripEnd' ? 'share.expiresTripEnd' : 'share.expires', { when: formatDateTime(share.expiresAt) })
      : t('share.noExpiry')

  return (
    <li className={`shares-item${share.expired ? ' shares-item-expired' : ''}`}>
      <span className="shares-kind" title={trip ? t('shares.kindTrip') : t('shares.kindTrack')}>
        <Icon name={trip ? 'trips' : 'tracks'} size={20} />
      </span>
      <div className="shares-main">
        <Link className="shares-subject" to={to}>
          <span className="visually-hidden">{trip ? t('shares.kindTrip') : t('shares.kindTrack')}: </span>
          {title}
        </Link>
        <p className="muted shares-when">{formatDateRange(share.subject.start, share.subject.end)}</p>
        <p className={share.expired ? 'shares-status shares-status-expired' : 'shares-status'}>
          {status}
          {share.trackDetails ? <span className="muted"> · {trip ? t('shares.tracksOpen') : t('shares.chartsShown')}</span> : null}
          {share.showPlan ? <span className="muted"> · {t('shares.planShown')}</span> : null}
        </p>
      </div>
      <div className="shares-actions">
        <button
          type="button"
          className="icon-button"
          onClick={() => void copy()}
          disabled={share.expired}
          aria-label={t('shares.copy', { title })}
          title={copied ? t('settings.copied') : t('shares.copyHint')}
        >
          <Icon name={copied ? 'check' : 'copy'} size={18} />
        </button>
        <button type="button" className="icon-button" onClick={() => setDialog('edit')} aria-label={t('shares.edit', { title })} title={t('shares.editHint')}>
          <Icon name="pencil" size={18} />
        </button>
        <button
          type="button"
          className="icon-button icon-button-danger"
          onClick={() => setDialog('delete')}
          aria-label={t('shares.delete', { title })}
          title={t('share.delete')}
        >
          <Icon name="trash" size={18} />
        </button>
      </div>
      <span className="visually-hidden" role="status">
        {copied ? t('shares.copied') : ''}
      </span>

      {dialog === 'edit' ? (
        // the same dialog as on the trip or track page
        <ShareDialog
          boatId={boatId}
          target={trip ? { tripId: share.tripId! } : { trackId: share.trackId! }}
          shares={[share]}
          subject={title}
          {...(tripEnd ? { tripEnd } : {})}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'delete' ? (
        <Dialog
          title={t('share.deleteQuestion')}
          onClose={() => {
            setDialog(null)
            remove.reset()
          }}
          actions={
            <>
              <button type="button" className="button-quiet" onClick={() => setDialog(null)}>
                {t('common.cancel')}
              </button>
              <button type="button" className="button-danger" disabled={remove.isPending} onClick={() => remove.mutate(share.id)}>
                <Icon name="trash" size={18} />
                {t('share.delete')}
              </button>
            </>
          }
        >
          <p>
            <strong>{title}</strong>
          </p>
          <p className="muted">{t(trip ? 'share.deleteTextTrip' : 'share.deleteTextTrack')}</p>
          {remove.error ? (
            <p className="form-error" role="alert">
              {remove.error.message}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </li>
  )
}
